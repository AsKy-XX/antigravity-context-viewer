'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const usageReport = require(path.join(ROOT, 'lib', 'meter-usage-report.js'));
const meterMain = require(path.join(ROOT, 'lib', 'meter-main.js'));
const sessionExport = require(path.join(ROOT, 'lib', 'meter-session-export.js'));
const liveHost = require(path.join(ROOT, 'lib', 'live-host.js'));
const studioMod = require(path.join(ROOT, 'src', 'renderer', 'usage-report-studio.js'));

function makeTmpDir(prefix = 'acv-exp-v2-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSolidPng(width, height, rgba, filterType = 0) {
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c ^= buf[i];
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const mkChunk = (typeStr, dataBuf) => {
    const typeBuf = Buffer.from(typeStr, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(dataBuf.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, dataBuf])), 0);
    return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
  };
  const bpp = 4;
  const rowBytes = width * bpp;
  const rawPixels = Buffer.alloc(height * rowBytes);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = y * rowBytes + x * bpp;
      rawPixels[o] = (rgba[0] + x * 7 + y * 3) & 0xff;
      rawPixels[o + 1] = (rgba[1] + x * 5) & 0xff;
      rawPixels[o + 2] = (rgba[2] + y * 11) & 0xff;
      rawPixels[o + 3] = rgba[3];
    }
  }
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  const scanlines = Buffer.alloc(height * (rowBytes + 1));
  for (let y = 0; y < height; y += 1) {
    const outOff = y * (rowBytes + 1);
    scanlines[outOff] = filterType;
    const rowOff = y * rowBytes;
    const prevOff = (y - 1) * rowBytes;
    for (let x = 0; x < rowBytes; x += 1) {
      const cur = rawPixels[rowOff + x];
      const left = x >= bpp ? rawPixels[rowOff + x - bpp] : 0;
      const up = y > 0 ? rawPixels[prevOff + x] : 0;
      const upLeft = y > 0 && x >= bpp ? rawPixels[prevOff + x - bpp] : 0;
      let encoded = cur;
      if (filterType === 1) encoded = (cur - left) & 0xff;
      else if (filterType === 2) encoded = (cur - up) & 0xff;
      else if (filterType === 3) encoded = (cur - ((left + up) >>> 1)) & 0xff;
      else if (filterType === 4) encoded = (cur - paeth(left, up, upLeft)) & 0xff;
      scanlines[outOff + 1 + x] = encoded;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return {
    png: Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      mkChunk('IHDR', ihdr),
      mkChunk('IDAT', zlib.deflateSync(scanlines)),
      mkChunk('IEND', Buffer.alloc(0))
    ]),
    rawPixels
  };
}

function makeSyntheticSampleDto() {
  const dto = {
    schemaVersion: 1,
    generatedAtIso: '2026-12-29T00:00:00.000Z',
    emptyReason: null,
    scope: {
      period: '30d',
      startDate: '2026-11-30',
      endDate: '2026-12-29',
      accountDisplayEmail: usageReport.sanitizeReportLabel('alice.secret@corp.example', {
        kind: 'email'
      }),
      timeZone: 'Asia/Shanghai'
    },
    milestones: {
      totalTokens: 16_200_000_000,
      inputTokens: 780_000_000,
      cacheReadTokens: 15_200_000_000,
      cacheWriteTokens: 80_000_000,
      outputTokens: 140_000_000,
      activeDays: 30,
      bestStreakDays: 22,
      currentStreakDays: 14,
      tolerantWeeks: 4,
      totalFocusMs: 1_260_000_000,
      avgDailyFocusMs: 42_000_000,
      totalCalls: 62_400,
      cacheHitPct: 95.1,
      estimatedCodeLines: 380_000,
      totalCostUSD: 492.4,
      cacheSavedUSD: 4120.5,
      originalCostUSD: 4612.9
    },
    records: {
      longestActiveDay: {
        date: '2026-12-18',
        activeFocusMs: 56_000_000,
        firstWindowLabel: '07:10',
        lastWindowLabel: '23:55',
        segmentCount: 5,
        sharePct: 68,
        tokens: 1_240_000_000
      },
      longestDurationSession: {
        title: 'Session #01',
        sessionRef: 'Session #01',
        focusMs: 38_000_000,
        tokens: 920_000_000,
        primaryModel: 'Gemini 4 Neon'
      },
      heaviestTokenSession: {
        title: 'Session #02',
        sessionRef: 'Session #02',
        tokens: 1_650_000_000,
        calls: 940,
        primaryModel: 'Gemini 4 Neon'
      },
      peakTokenDay: { date: '2026-12-18', tokens: 1_240_000_000, calls: 4120 },
      peakCostDay: { date: '2026-12-18', costUSD: 46.8, tokens: 1_240_000_000 },
      latestNightCall: { timeLabel: '03:42', date: '2026-12-14', lateNightDaysCount: 9 },
      earliestMorningCall: { timeLabel: '06:08', date: '2026-12-15' },
      speed: { peakTps: 2441, avgTps: 218 }
    },
    charts: {
      hourlyCalls: [
        180, 140, 90, 60, 25, 15, 45, 120, 260, 410, 520, 490, 380, 460, 540, 590, 510, 440, 390,
        520, 680, 740, 620, 340
      ],
      peak3h: { startHour: 20, endHour: 23, hasPeak: true },
      weekdayPct: 74,
      topModels: [
        {
          model: 'Gemini 4 Neon',
          tokens: 11_800_000_000,
          sharePct: 72.8,
          cacheHitPct: 95.4,
          costUSD: 320.2
        },
        {
          model: 'Gemini 4 Carbon',
          tokens: 2_900_000_000,
          sharePct: 17.9,
          cacheHitPct: 94.1,
          costUSD: 112.6
        },
        {
          model: 'Gemini 4 Hydrogen',
          tokens: 1_500_000_000,
          sharePct: 9.3,
          cacheHitPct: 93.2,
          costUSD: 59.6
        }
      ],
      heatmapDays: Array.from({ length: 30 }, (_, i) => ({
        date: `2026-12-${String(i + 1).padStart(2, '0')}`,
        tokens: (i + 1) * 35_000_000 + (i % 5 === 0 ? 420_000_000 : 0),
        calls: 900 + i * 45,
        level: (i % 4) + 1
      }))
    },
    workspace: {
      mainSessions: 312,
      subagentSessions: 1480,
      topProjects: [
        { label: 'Project Alpha', tokens: 9_800_000_000, sessions: 180 },
        { label: 'Project Beta', tokens: 4_100_000_000, sessions: 92 }
      ]
    },
    persona: { primaryId: 'co_builder', factionCode: 'FT' }
  };
  dto.mbti = usageReport.computeDeveloperMbti(dto);
  dto.achievements = usageReport.computeReportAchievements(dto);
  return dto;
}

function findHeadlessBrowserExecutable() {
  const candidates = [
    process.env.AG_TEST_BROWSER,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome'
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return null;
}

async function getFreeTcpPort() {
  const net = require('node:net');
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function launchMutedHeadlessBrowserOnce(exePath, userDataDir) {
  const port = await getFreeTcpPort();
  const proc = spawn(
    exePath,
    [
      '--headless=new',
      '--mute-audio',
      '--disable-gpu',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      'about:blank'
    ],
    { stdio: 'ignore', windowsHide: true }
  );

  let pageTarget = null;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && !pageTarget) {
    try {
      const targets = await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/json/list`, (res) => {
          let body = '';
          res.on('data', (c) => {
            body += c;
          });
          res.on('end', () => {
            try {
              resolve(JSON.parse(body));
            } catch (e) {
              reject(e);
            }
          });
        });
        req.on('error', reject);
        req.setTimeout(1500, () => {
          req.destroy(new Error('timeout'));
        });
      });
      if (Array.isArray(targets)) {
        pageTarget = targets.find((t) => t && t.type === 'page' && t.webSocketDebuggerUrl) || null;
      }
    } catch {}
    if (!pageTarget) {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  if (!pageTarget) {
    await killBrowserTree({ proc });
    throw new Error(`Timed out waiting for headless browser DevTools on port ${port}`);
  }

  const WebSocketCtor = globalThis.WebSocket;
  const ws = new WebSocketCtor(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', (e) => reject(e), { once: true });
  });
  let seq = 0;
  const inflight = new Map();
  ws.addEventListener('message', (ev) => {
    try {
      const msg = JSON.parse(String(ev.data || ''));
      if (msg && msg.id && inflight.has(msg.id)) {
        const entry = inflight.get(msg.id);
        inflight.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else entry.resolve(msg.result || {});
      }
    } catch {}
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        if (inflight.has(id)) {
          inflight.delete(id);
          reject(new Error(`CDP timeout on ${method}`));
        }
      }, 20000);
      inflight.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        }
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { proc, ws, send };
}

async function launchMutedHeadlessBrowser(exePath, userDataDir) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const attemptDir = `${userDataDir}-a${attempt}`;
    fs.mkdirSync(attemptDir, { recursive: true });
    try {
      return await launchMutedHeadlessBrowserOnce(exePath, attemptDir);
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw lastErr || new Error('Failed to launch headless browser');
}

async function killBrowserTree(browser) {
  try {
    browser?.ws?.close?.();
  } catch {}
  if (!browser?.proc?.pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(browser.proc.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      });
    } else {
      browser.proc.kill('SIGKILL');
    }
  } catch {}
}

test('Export V2-1: pure-Node vertical PNG stitcher handles all 5 PNG filters losslessly', () => {
  const tiles = [
    makeSolidPng(12, 4, [20, 40, 80, 255], 0),
    makeSolidPng(12, 5, [120, 60, 200, 255], 1),
    makeSolidPng(12, 3, [40, 180, 90, 255], 2),
    makeSolidPng(12, 6, [220, 140, 30, 255], 3),
    makeSolidPng(12, 4, [90, 30, 190, 255], 4)
  ];
  const singlePass = meterMain.stitchPngBuffersVertically([tiles[0].png], { forcePureNode: true });
  assert.equal(singlePass, tiles[0].png, 'Single tile must pass through untouched');

  const stitched = meterMain.stitchPngBuffersVertically(
    tiles.map((t) => t.png),
    { forcePureNode: true }
  );
  assert.equal(stitched.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(stitched.readUInt32BE(16), 12);
  assert.equal(stitched.readUInt32BE(20), 4 + 5 + 3 + 6 + 4);

  // Verify decoded IDAT bytes equal exact concatenation of unfiltered input pixels
  let offset = 8;
  const idats = [];
  while (offset + 12 <= stitched.length) {
    const len = stitched.readUInt32BE(offset);
    const type = stitched.toString('ascii', offset + 4, offset + 8);
    if (type === 'IDAT') idats.push(stitched.subarray(offset + 8, offset + 8 + len));
    offset += 12 + len;
  }
  const inflated = zlib.inflateSync(Buffer.concat(idats));
  const rowBytes = 12 * 4;
  const expectedRaw = Buffer.concat(tiles.map((t) => t.rawPixels));
  assert.equal(inflated.length, 22 * (rowBytes + 1));
  for (let y = 0; y < 22; y += 1) {
    assert.equal(inflated[y * (rowBytes + 1)], 0);
    const actualRow = inflated.subarray(y * (rowBytes + 1) + 1, (y + 1) * (rowBytes + 1));
    const expectedRow = expectedRaw.subarray(y * rowBytes, (y + 1) * rowBytes);
    assert.ok(actualRow.equals(expectedRow), `Row ${y} pixel mismatch after stitching`);
  }

  const wrongWidth = makeSolidPng(8, 2, [0, 0, 0, 255], 0);
  assert.throws(
    () =>
      meterMain.stitchPngBuffersVertically([tiles[0].png, wrongWidth.png], { forcePureNode: true }),
    /width mismatch/i
  );
});

test('Export V2-2: pure-Node /DCTDecode PDF writer sets exact per-page MediaBox with zero Transparency/SMask/Pattern', () => {
  const fakeJpegRgb = Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x84, 0x04, 0x60, 0x03, 1, 0x11, 0, 2, 0x11, 1,
    3, 0x11, 1, 0xff, 0xd9
  ]);
  const pdfBuf = meterMain.buildPdfFromJpegPages([
    { jpegBuffer: fakeJpegRgb, cssWidth: 1120, cssHeight: 840 },
    { jpegBuffer: fakeJpegRgb, cssWidth: 1120, cssHeight: 560 },
    { jpegBuffer: fakeJpegRgb, cssWidth: 1600, cssHeight: 900 }
  ]);
  const txt = pdfBuf.toString('latin1');
  assert.ok(txt.startsWith('%PDF-1.4\n'));
  assert.ok(txt.endsWith('%%EOF\n'));
  assert.ok(txt.includes('/Count 3'));
  assert.ok(txt.includes('/MediaBox [0 0 840 630]'));
  assert.ok(txt.includes('/MediaBox [0 0 840 420]'));
  assert.ok(txt.includes('/MediaBox [0 0 1200 675]'));
  assert.equal((txt.match(/\/Filter \/DCTDecode/g) || []).length, 3);
  assert.equal((txt.match(/\/Transparency/g) || []).length, 0);
  assert.equal((txt.match(/\/SMask/g) || []).length, 0);
  assert.equal((txt.match(/\/Pattern/g) || []).length, 0);
});

test('Export V2-3: static-png / static-pdf rendering preserves full visual fidelity, masks emails & emits exact PDF slices', () => {
  assert.equal(
    usageReport.sanitizeReportLabel('developer.name@acme.io', { kind: 'email' }),
    'de***@acme.io'
  );
  assert.equal(usageReport.sanitizeReportLabel('a@b.io', { kind: 'email' }), 'a***@b.io');
  assert.equal(
    usageReport.sanitizeReportLabel('de***@gmail.com', { kind: 'email' }),
    'de***@gmail.com'
  );

  const dto = makeSyntheticSampleDto();
  const hInteractive = usageReport.renderUsageReportDocument(dto, {
    layout: 'scroll',
    theme: 'persona',
    lang: 'zh-CN',
    exportMode: 'interactive'
  });
  const hPng = usageReport.renderUsageReportDocument(dto, {
    layout: 'scroll',
    theme: 'persona',
    lang: 'zh-CN',
    exportMode: 'static-png'
  });
  const hPdf = usageReport.renderUsageReportDocument(dto, {
    layout: 'scroll',
    theme: 'persona',
    lang: 'zh-CN',
    exportMode: 'static-pdf'
  });
  const h16 = usageReport.renderUsageReportDocument(dto, {
    layout: 'card-16x9',
    theme: 'persona',
    lang: 'zh-CN',
    exportMode: 'static-pdf'
  });

  // Security & payload pruning
  assert.ok(!hPdf.includes('alice.secret@corp.example'), 'Raw email must never appear');
  assert.ok(hPdf.includes('al***@corp.example'), 'Masked email should appear');
  assert.ok(!/<script\b/i.test(hPng));
  assert.ok(!/<script\b/i.test(hPdf));
  assert.ok(
    hInteractive.includes(
      'if(!ev.source||ev.source!==window.parent||window.parent===window)return;'
    ),
    'postMessage must validate parent source'
  );
  assert.ok(
    hPdf.length < hInteractive.length * 0.45,
    'Static PDF HTML must prune unused interactive-only assets'
  );

  // Full visual fidelity preserved (no stripped gradients/backdrop/glass/3D embossing!)
  assert.ok(hPdf.includes('class="ag-static-export ag-export-pdf"'));
  assert.ok(hPng.includes('class="ag-static-export ag-export-png"'));
  assert.ok(
    hPdf.includes('vault-frame-depth'),
    '3D frame depth must remain intact for full-fidelity PDF'
  );
  assert.ok(hPdf.includes('cinema-grid-veil'), 'Ambient grid veil must remain intact');

  // Exact slice count
  const bodyPdf = hPdf.slice(hPdf.indexOf('<body>'));
  assert.ok(!/<dialog\b/i.test(bodyPdf), 'Static export body must omit hidden interactive dialogs');
  assert.ok(
    !bodyPdf.includes('popmart-sealed-face'),
    'Static export body must omit sealed blind-box front'
  );
  assert.ok(!bodyPdf.includes('gacha-sealed'), 'Static export body must omit sealed card backs');
  const sliceCount = (bodyPdf.match(/data-pdf-page="true"/g) || []).length;
  assert.ok(
    sliceCount >= 12 && sliceCount <= 16,
    `Expected 12-16 self-contained PDF slices, got ${sliceCount}`
  );
  assert.equal((h16.match(/data-pdf-page="true"/g) || []).length, 1);
  assert.deepEqual(usageReport.LAYOUT_HEIGHTS, { scroll: 900, 'card-16x9': 900, 'card-4x5': 1350 });
});

test('Export V2-4: writeExportFileAtomically rejects directories & maps locked Windows target to ERR_TARGET_FILE_LOCKED', async () => {
  const tmpDir = makeTmpDir('acv-atomic-');
  try {
    const dirTarget = path.join(tmpDir, 'subdir');
    fs.mkdirSync(dirTarget);
    await assert.rejects(
      () => sessionExport.writeExportFileAtomically(dirTarget, 'x', 'utf8'),
      (err) => err && err.code === 'EISDIR'
    );

    const lockedTarget = path.join(tmpDir, 'locked.pdf');
    fs.writeFileSync(lockedTarget, 'OLD', 'utf8');
    let renameCalls = 0;
    const lockedFsp = {
      mkdir: (...a) => fs.promises.mkdir(...a),
      open: (...a) => fs.promises.open(...a),
      unlink: (...a) => fs.promises.unlink(...a),
      rename: async () => {
        renameCalls += 1;
        const e = new Error('EBUSY');
        e.code = 'EBUSY';
        throw e;
      }
    };
    await assert.rejects(
      () =>
        sessionExport.writeExportFileAtomically(lockedTarget, 'NEW', 'utf8', { fsp: lockedFsp }),
      (err) => err && err.code === 'ERR_TARGET_FILE_LOCKED'
    );
    assert.equal(
      renameCalls,
      6,
      'Should retry rename 6 times before failing with ERR_TARGET_FILE_LOCKED'
    );
    assert.deepEqual(
      fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp')),
      [],
      'Temp file must be cleaned up after failed rename'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Export V2-5: async export-start / export-status / export-cancel / reveal-export lifecycle & scroll copy-png 4:5 summary card', async () => {
  const tmpDir = makeTmpDir('acv-job-');
  try {
    const outFile = path.join(tmpDir, 'report.pdf');
    let dialogReceivedParentWin = false;
    let revealedPath = '';
    const fakePdf = Buffer.from('%PDF-1.4\n%%EOF\n');

    const startRes = await meterMain.dispatchUsageReportAction(
      {
        action: 'export-start',
        jobId: 'job-test-pdf-1',
        format: 'pdf',
        query: { period: '30d', layout: 'scroll', theme: 'persona', lang: 'zh-CN' }
      },
      {
        stateDir: tmpDir,
        disableSqlite: true,
        ledgerPath: path.join(tmpDir, 'empty-ledger.json'),
        showSaveDialog: async (arg0) => {
          if (arg0 && arg0.isFakeParentWindow) dialogReceivedParentWin = true;
          return { canceled: false, filePath: outFile };
        },
        renderPdfBuffer: async () => {
          await new Promise((r) => setTimeout(r, 30));
          return fakePdf;
        }
      }
    );
    assert.equal(startRes.ok, true);
    assert.equal(startRes.started, true);
    assert.equal(dialogReceivedParentWin, false);

    // Concurrent second export must be rejected with ERR_EXPORT_IN_PROGRESS
    const dupRes = await meterMain.dispatchUsageReportAction(
      {
        action: 'export-start',
        jobId: 'job-test-pdf-2',
        format: 'html',
        query: { period: '30d' }
      },
      { stateDir: tmpDir, disableSqlite: true, ledgerPath: path.join(tmpDir, 'empty-ledger.json') }
    );
    assert.equal(dupRes.ok, false);
    assert.equal(dupRes.code, 'ERR_EXPORT_IN_PROGRESS');

    let finalStatus = null;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      const st = await meterMain.dispatchUsageReportAction({
        action: 'export-status',
        jobId: 'job-test-pdf-1'
      });
      if (st.status === 'done' || st.status === 'error') {
        finalStatus = st;
        break;
      }
    }
    assert.ok(
      finalStatus && finalStatus.status === 'done',
      `Unexpected final status: ${JSON.stringify(finalStatus)}`
    );
    assert.equal(finalStatus.savedFilename, 'report.pdf');
    assert.ok(
      finalStatus.revealToken && !('filePath' in finalStatus),
      'Renderer must receive opaque revealToken, never raw filePath'
    );
    assert.ok(fs.existsSync(outFile));

    const revRes = await meterMain.dispatchUsageReportAction(
      { action: 'reveal-export', revealToken: finalStatus.revealToken },
      {
        revealExportFile: async (fp) => {
          revealedPath = fp;
        }
      }
    );
    assert.equal(revRes.ok, true);
    assert.equal(revealedPath, outFile);

    // Cancel path
    let abortedSeen = false;
    const cancelStart = await meterMain.dispatchUsageReportAction(
      {
        action: 'export-start',
        jobId: 'job-test-cancel',
        format: 'png',
        query: { period: '30d', layout: 'scroll' }
      },
      {
        stateDir: tmpDir,
        disableSqlite: true,
        ledgerPath: path.join(tmpDir, 'empty-ledger.json'),
        showSaveDialog: async () => ({
          canceled: false,
          filePath: path.join(tmpDir, 'cancel.png')
        }),
        renderPngBuffer: ({ signal }) =>
          new Promise((resolve, reject) => {
            signal?.addEventListener('abort', () => {
              abortedSeen = true;
              const e = new Error('aborted');
              e.code = 'ERR_EXPORT_ABORTED';
              reject(e);
            });
          })
      }
    );
    assert.equal(cancelStart.started, true);
    await new Promise((r) => setTimeout(r, 20));
    const cancelRes = await meterMain.dispatchUsageReportAction({
      action: 'export-cancel',
      jobId: 'job-test-cancel'
    });
    assert.equal(cancelRes.ok, true);
    assert.equal(cancelRes.canceled, true);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(abortedSeen, true, 'AbortSignal must fire immediately on export-cancel');

    // copy-png on scroll layout must automatically render 4:5 HD summary card (widthPx=1080, fixedHeightPx=1350)
    let capturedCopyOpts = null;
    const copyRes = await meterMain.dispatchUsageReportAction(
      {
        action: 'copy-png',
        query: { period: '30d', layout: 'scroll', theme: 'persona' }
      },
      {
        stateDir: tmpDir,
        disableSqlite: true,
        ledgerPath: path.join(tmpDir, 'empty-ledger.json'),
        renderPngBuffer: async (opts) => {
          capturedCopyOpts = opts;
          return Buffer.from('PNG_SUMMARY');
        },
        clipboard: { writeImage: () => {} },
        nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) }
      }
    );
    assert.equal(copyRes.ok, true);
    assert.equal(copyRes.copied, true);
    assert.equal(copyRes.copiedSummaryCard, true);
    assert.equal(capturedCopyOpts.widthPx, 1080);
    assert.equal(capturedCopyOpts.fixedHeightPx, 1350);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Export V2-6: live-host CDP bridge chunks >256KB responses cleanly and reports delivery failure instead of hanging', async () => {
  const vm = require('node:vm');
  const scriptSrc = liveHost.buildCdpTransportBootstrapScript({
    bridgeId: 'b1',
    token: 'sec-123',
    origin: 'http://127.0.0.1:8000',
    backendSource: 'live-host',
    version: '1.2.21'
  });
  const sandboxWindow = {
    location: { origin: 'http://127.0.0.1:8000' },
    __agMeterCdpSend: null
  };
  let capturedReq = null;
  sandboxWindow.__agMeterCdpSend = (raw) => {
    capturedReq = JSON.parse(raw);
  };
  const ctx = vm.createContext({
    window: sandboxWindow,
    globalThis: sandboxWindow,
    setTimeout,
    clearTimeout,
    Map,
    Promise,
    JSON,
    Number,
    String,
    Error,
    Array
  });
  vm.runInContext(scriptSrc, ctx);

  // Deliver a 1.2 MB response in 256 KB chunks via __agMeterCdpRecvChunk
  const hugeContent = 'A'.repeat(1_200_000);
  const invokePromise = sandboxWindow.__AGContextMeterHostTransport.invoke('/usage-report-action', {
    action: 'export',
    format: 'html'
  });
  assert.ok(capturedReq && capturedReq.reqId);
  const serialized = JSON.stringify({
    reqId: capturedReq.reqId,
    ok: true,
    data: { ok: true, content: hugeContent }
  });
  const chunkSize = 262144;
  const total = Math.ceil(serialized.length / chunkSize);
  assert.ok(total >= 4);
  for (let i = 0; i < total; i += 1) {
    sandboxWindow.__agMeterCdpRecvChunk(
      capturedReq.reqId,
      i,
      total,
      serialized.slice(i * chunkSize, (i + 1) * chunkSize)
    );
  }
  const resolved = await invokePromise;
  assert.equal(resolved.ok, true);
  assert.equal(resolved.content.length, 1_200_000);
  assert.equal(
    sandboxWindow.__agMeterCdpChunks.size,
    0,
    'Chunk buffer must be cleared after assembly'
  );

  // Verify explicit transportError delivery rejects immediately instead of hanging
  const failPromise = sandboxWindow.__AGContextMeterHostTransport.invoke('/usage-report-action', {
    action: 'build'
  });
  sandboxWindow.__agMeterCdpRecv({
    reqId: capturedReq.reqId,
    transportError: 'CDP_BRIDGE_DELIVERY_FAILED'
  });
  await assert.rejects(() => failPromise, /CDP_BRIDGE_DELIVERY_FAILED/);
});

test('Export V2-7: Studio titlebar passthrough measurement & non-blocking background export dock', () => {
  const fakeTitlebar = {
    hidden: false,
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 1200, height: 36, bottom: 36 })
  };
  const fakeDoc = {
    querySelectorAll: () => [fakeTitlebar]
  };
  const fakeWin = {
    getComputedStyle: () => ({ display: 'flex', visibility: 'visible' })
  };
  assert.equal(studioMod.measureHostTitlebarInset(fakeDoc, fakeWin), 36);
  assert.equal(studioMod.measureHostTitlebarInset({ querySelectorAll: () => [] }, fakeWin), 0);
});

test('Export V2-8: Real muted headless Chromium E2E — full-fidelity PNG tiling & per-act JPEG-in-PDF', async (t) => {
  const exe = findHeadlessBrowserExecutable();
  if (!exe) {
    t.skip('No local Chromium/Edge binary available for headless E2E');
    return;
  }
  const tmpDir = makeTmpDir('acv-e2e-');
  const userDataDir = path.join(tmpDir, 'profile');
  let browser = null;
  try {
    browser = await launchMutedHeadlessBrowser(exe, userDataDir);
    const dto = makeSyntheticSampleDto();

    // 1. Static PNG scroll test: verify 0 vh inflation (identical height at 700px vs 1200px viewport) + full tiled stitching
    const pngHtml = usageReport.renderUsageReportDocument(dto, {
      layout: 'scroll',
      theme: 'persona',
      lang: 'zh-CN',
      exportMode: 'static-png'
    });
    const pngHtmlPath = path.join(tmpDir, 'scroll-png.html');
    fs.writeFileSync(pngHtmlPath, pngHtml, 'utf8');
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1120,
      height: 700,
      deviceScaleFactor: 1,
      mobile: false
    });
    await browser.send('Page.navigate', { url: pathToFileURL(pngHtmlPath).href });
    await new Promise((r) => setTimeout(r, 350));
    const m700 = await browser.send('Page.getLayoutMetrics');
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1120,
      height: 1200,
      deviceScaleFactor: 1,
      mobile: false
    });
    await new Promise((r) => setTimeout(r, 120));
    const m1200 = await browser.send('Page.getLayoutMetrics');
    const h700 = Math.ceil(m700.cssContentSize.height);
    const h1200 = Math.ceil(m1200.cssContentSize.height);
    assert.ok(
      Math.abs(h700 - h1200) <= 4,
      `Static PNG must be viewport-height invariant (got ${h700} vs ${h1200})`
    );
    assert.ok(
      h1200 > 5000 && h1200 < 16000,
      `Expected full 11-act static height between 5000-16000px, got ${h1200}`
    );

    // 2. Static PDF scroll test: capture every [data-pdf-page="true"] slice as 90q JPEG and build PDF
    const pdfHtml = usageReport.renderUsageReportDocument(dto, {
      layout: 'scroll',
      theme: 'persona',
      lang: 'zh-CN',
      exportMode: 'static-pdf'
    });
    const pdfHtmlPath = path.join(tmpDir, 'scroll-pdf.html');
    fs.writeFileSync(pdfHtmlPath, pdfHtml, 'utf8');
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1120,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false
    });
    await browser.send('Page.navigate', { url: pathToFileURL(pdfHtmlPath).href });
    await new Promise((r) => setTimeout(r, 350));
    await browser.send('DOM.enable');
    const docNode = await browser.send('DOM.getDocument', { depth: 0 });
    // Regression guard: Act 01 persona portrait (.popmart-art-bg) must have full non-collapsed height in static export!
    const artNodeRes = await browser.send('DOM.querySelector', {
      nodeId: docNode.root.nodeId,
      selector: '#act-prelude .popmart-art-bg'
    });
    assert.ok(artNodeRes && artNodeRes.nodeId, 'Act 01 .popmart-art-bg must exist');
    const artBox = await browser.send('DOM.getBoxModel', { nodeId: artNodeRes.nodeId });
    assert.ok(
      artBox && artBox.model && artBox.model.height >= 360 && artBox.model.width >= 260,
      `Act 01 persona portrait must not collapse (got ${artBox?.model?.width}x${artBox?.model?.height})`
    );
    const qRes = await browser.send('DOM.querySelectorAll', {
      nodeId: docNode.root.nodeId,
      selector: '[data-pdf-page="true"]'
    });
    assert.ok(Array.isArray(qRes.nodeIds) && qRes.nodeIds.length >= 12);
    const pages = [];
    for (const nid of qRes.nodeIds) {
      const bm = await browser.send('DOM.getBoxModel', { nodeId: nid });
      const b = bm.model.border;
      const minX = Math.max(0, Math.floor(Math.min(b[0], b[2], b[4], b[6])));
      const minY = Math.max(0, Math.floor(Math.min(b[1], b[3], b[5], b[7])));
      const maxX = Math.ceil(Math.max(b[0], b[2], b[4], b[6]));
      const maxY = Math.ceil(Math.max(b[1], b[3], b[5], b[7]));
      const w = Math.min(1120 - minX, maxX - minX);
      const h = maxY - minY;
      if (w < 24 || h < 24) continue;
      const shot = await browser.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 90,
        captureBeyondViewport: true,
        fromSurface: true,
        clip: { x: minX, y: minY, width: w, height: h, scale: 1 }
      });
      pages.push({ jpegBuffer: Buffer.from(shot.data, 'base64'), cssWidth: w, cssHeight: h });
    }
    const builtPdf = meterMain.buildPdfFromJpegPages(pages);
    const pdfStr = builtPdf.toString('latin1');
    assert.ok(
      builtPdf.length <= 4.0 * 1024 * 1024,
      `Full-fidelity 2x PDF must be <= 4.0 MB (got ${(builtPdf.length / 1024 / 1024).toFixed(2)} MB)`
    );
    assert.equal((pdfStr.match(/\/Transparency/g) || []).length, 0);
    assert.equal((pdfStr.match(/\/SMask/g) || []).length, 0);
    assert.equal((pdfStr.match(/\/Pattern/g) || []).length, 0);
    assert.equal((pdfStr.match(/\/Filter \/DCTDecode/g) || []).length, pages.length);

    // 3. 16:9 poster exact dimensions (3200x1800 @ 2x, zero 300px blank band!)
    const h16 = usageReport.renderUsageReportDocument(dto, {
      layout: 'card-16x9',
      theme: 'persona',
      lang: 'zh-CN',
      exportMode: 'static-png'
    });
    const h16Path = path.join(tmpDir, 'card-16x9.html');
    fs.writeFileSync(h16Path, h16, 'utf8');
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1600,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false
    });
    await browser.send('Page.navigate', { url: pathToFileURL(h16Path).href });
    await new Promise((r) => setTimeout(r, 250));
    const shot16 = await browser.send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      fromSurface: true,
      clip: { x: 0, y: 0, width: 1600, height: 900, scale: 1 }
    });
    const buf16 = Buffer.from(shot16.data, 'base64');
    assert.equal(buf16.readUInt32BE(16), 3200);
    assert.equal(buf16.readUInt32BE(20), 1800);
  } finally {
    await killBrowserTree(browser);
    await new Promise((r) => setTimeout(r, 250));
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});

test('Export V2-9: Electron OSR offscreen capture flags (anti-42%-timeout) & granular progress', async () => {
  const tmpDir = makeTmpDir('acv-osr-flags-');
  const seenWinOpts = [];
  const paintHooks = { start: 0, invalidate: 0, stop: 0, frameRate: 0 };
  const samplePngB64 = makeSolidPng(4, 2, [30, 60, 120, 255], 0).png.toString('base64');
  // Minimal valid JPEG SOI + SOF0 (1120x840) + EOI
  const sampleJpgBuf = Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x48, 0x04, 0x60, 0x03, 0x01, 0x11, 0x00, 0x02,
    0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9
  ]);
  const sampleJpgB64 = sampleJpgBuf.toString('base64');

  class OsrProbeWindow {
    constructor(opts) {
      seenWinOpts.push(opts);
      this._destroyed = false;
      this.webContents = {
        setFrameRate: (fps) => {
          paintHooks.frameRate = fps;
        },
        startPainting: () => {
          paintHooks.start += 1;
        },
        invalidate: () => {
          paintHooks.invalidate += 1;
        },
        stopPainting: () => {
          paintHooks.stop += 1;
        },
        setWindowOpenHandler: () => {},
        on: () => {},
        printToPDF: async () => Buffer.from('%PDF-1.7-VECTOR'),
        debugger: {
          attach: () => {},
          detach: () => {},
          on: () => {},
          removeListener: () => {},
          sendCommand: async (method, params) => {
            if (method === 'Page.getLayoutMetrics') {
              return { cssContentSize: { width: 1120, height: 2200 } };
            }
            if (method === 'DOM.getDocument') {
              return { root: { nodeId: 1 } };
            }
            if (method === 'DOM.querySelectorAll') {
              return { nodeIds: [11, 12] };
            }
            if (method === 'DOM.getBoxModel') {
              const y = params.nodeId === 11 ? 0 : 900;
              return { model: { border: [0, y, 1120, y, 1120, y + 840, 0, y + 840] } };
            }
            if (method === 'Page.captureScreenshot') {
              return { data: params.format === 'jpeg' ? sampleJpgB64 : samplePngB64 };
            }
            return {};
          }
        }
      };
    }
    async loadFile() {}
    on() {}
    isDestroyed() {
      return this._destroyed;
    }
    destroy() {
      this._destroyed = true;
    }
  }

  try {
    // 1. Vector session PDF (export-session) must NOT enable OSR offscreen, but keeps paintWhenInitiallyHidden + backgroundThrottling:false
    const vecPdf = await meterMain.renderPdfBufferWithTimeout({
      html: '<html><body>session</body></html>',
      BrowserWindowCtor: OsrProbeWindow,
      stateDir: tmpDir,
      settleDelayMs: 0
    });
    assert.equal(vecPdf.toString('utf8'), '%PDF-1.7-VECTOR');
    assert.equal(seenWinOpts[0].show, false);
    assert.equal(seenWinOpts[0].paintWhenInitiallyHidden, true);
    assert.equal(seenWinOpts[0].webPreferences.backgroundThrottling, false);
    assert.notEqual(seenWinOpts[0].webPreferences.offscreen, true);

    // 2. Report image PDF must enable OSR offscreen:true + emit granular progress beyond 42%
    const pdfProgress = [];
    const imgPdf = await meterMain.renderReportImagePdfWithTimeout({
      html: '<html><body><section data-pdf-page="true">1</section><section data-pdf-page="true">2</section></body></html>',
      BrowserWindowCtor: OsrProbeWindow,
      stateDir: tmpDir,
      settleDelayMs: 0,
      onProgress: (p) => pdfProgress.push(p.percent)
    });
    assert.ok(imgPdf.subarray(0, 8).toString('latin1').startsWith('%PDF-1.4'));
    assert.equal(seenWinOpts[1].paintWhenInitiallyHidden, true);
    assert.equal(seenWinOpts[1].webPreferences.offscreen, true);
    assert.equal(seenWinOpts[1].webPreferences.backgroundThrottling, false);
    assert.equal(seenWinOpts[1].webPreferences.javascript, false);
    assert.equal(seenWinOpts[1].webPreferences.sandbox, true);
    assert.ok(pdfProgress.includes(44) && pdfProgress.includes(47) && pdfProgress.includes(90));

    // 3. Report PNG must enable OSR offscreen:true + emit granular progress beyond 42%
    const pngProgress = [];
    const pngBuf = await meterMain.renderPngBufferWithTimeout({
      html: '<html><body>png</body></html>',
      BrowserWindowCtor: OsrProbeWindow,
      stateDir: tmpDir,
      settleDelayMs: 0,
      onProgress: (p) => pngProgress.push(p.percent)
    });
    assert.equal(pngBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(seenWinOpts[2].webPreferences.offscreen, true);
    assert.equal(seenWinOpts[2].webPreferences.backgroundThrottling, false);
    assert.ok(pngProgress.includes(44) && pngProgress.includes(47) && pngProgress.includes(90));
    assert.equal(paintHooks.frameRate, 60);
    assert.equal(paintHooks.start, 2);
    assert.equal(paintHooks.invalidate, 2);
    assert.equal(paintHooks.stop, 2);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});

test('Export V2-10: Desktop titlebar floor, inert exemption, wheel lock, background handoff & warm HTML export cache', async () => {
  // 1. measureHostTitlebarInset measures visibility:hidden @container/titlebar & applies 42px Windows desktop floor
  const hiddenBar = {
    hidden: false,
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 1200, height: 38, bottom: 38 })
  };
  const fakeDocHiddenBar = {
    querySelectorAll: (sel) => (sel.includes('@container/titlebar') ? [hiddenBar] : []),
    getElementById: () => null
  };
  const fakeWinHiddenBar = {
    getComputedStyle: () => ({ display: 'flex', visibility: 'hidden' }),
    innerWidth: 1440,
    navigator: { platform: 'Win32' },
    contextMeterAPI: {}
  };
  assert.equal(
    studioMod.measureHostTitlebarInset(fakeDocHiddenBar, fakeWinHiddenBar),
    42,
    'Windows desktop host must reserve >= 42px top titlebar band so custom Minimize/Close stay clickable'
  );
  // Without desktop API, still measures layout-box height of visibility:hidden @container/titlebar
  assert.equal(
    studioMod.measureHostTitlebarInset(fakeDocHiddenBar, {
      getComputedStyle: () => ({ display: 'flex', visibility: 'hidden' })
    }),
    38
  );

  // 2. insights-and-views applyFullPageBackgroundInert must exempt Studio, Confirm, Dock & Toast from inert=true
  const insightsSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'insights-and-views.js'),
    'utf8'
  );
  assert.ok(insightsSrc.includes("'ag-usage-report-studio-host'"));
  assert.ok(insightsSrc.includes("'ag-usage-report-public-confirm-host'"));
  assert.ok(insightsSrc.includes("'ag-usage-report-export-dock'"));
  assert.ok(insightsSrc.includes("'ag-usage-report-toast'"));

  // 3. Studio warm reopen clears stale inert, locks profile scroll, blocks backdrop wheel, and supports 1-click Run in Background
  const listeners = new Map();
  const makeNode = (tag) => {
    const attrs = new Map();
    const node = {
      tagName: String(tag || 'DIV').toUpperCase(),
      id: '',
      className: '',
      hidden: false,
      inert: false,
      disabled: false,
      textContent: '',
      style: {
        _props: new Map(),
        setProperty(k, v) {
          this._props.set(k, v);
        }
      },
      children: [],
      get firstChild() {
        return this.children[0] || null;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') this.id = String(v);
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
        if (k === 'inert') this.inert = false;
      },
      appendChild(ch) {
        ch.parentElement = this;
        this.children.push(ch);
        return ch;
      },
      removeChild(ch) {
        const idx = this.children.indexOf(ch);
        if (idx >= 0) this.children.splice(idx, 1);
      },
      remove() {
        if (this.parentElement) this.parentElement.removeChild(this);
      },
      contains(target) {
        if (target === this) return true;
        return this.children.some((c) => c.contains?.(target));
      },
      addEventListener(type, fn) {
        if (!listeners.has(this)) listeners.set(this, new Map());
        const m = listeners.get(this);
        if (!m.has(type)) m.set(type, []);
        m.get(type).push(fn);
      },
      removeEventListener() {},
      dispatch(type, ev = {}) {
        const list = listeners.get(this)?.get(type) || [];
        for (const fn of list) fn(ev);
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const out = [];
        const match = (n) => {
          if (sel.startsWith('#')) return n.id === sel.slice(1);
          if (sel.startsWith('.'))
            return String(n.className || '')
              .split(/\s+/)
              .includes(sel.slice(1));
          const attrM = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
          if (attrM) {
            const val = n.getAttribute(attrM[1]);
            return attrM[2] !== undefined ? val === attrM[2] : val !== null;
          }
          return false;
        };
        const walk = (n) => {
          for (const c of n.children) {
            if (match(c)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      focus() {}
    };
    return node;
  };
  const body = makeNode('body');
  const head = makeNode('head');
  const profilePage = makeNode('section');
  profilePage.id = 'ag-profile-home-page';
  profilePage.style.overflow = 'auto';
  body.appendChild(profilePage);
  const fakeDoc = {
    body,
    head,
    documentElement: makeNode('html'),
    createElement: (t) => makeNode(t),
    createElementNS: (_ns, t) => makeNode(t),
    getElementById: (id) => {
      if (id === 'ag-profile-home-page') return profilePage;
      const hit = body.children.find((c) => c.id === id) || head.children.find((c) => c.id === id);
      return hit || null;
    },
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  const fakeWin = {
    document: fakeDoc,
    innerWidth: 1440,
    navigator: { platform: 'Win32' },
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: () => ({ display: 'flex', visibility: 'visible' })
  };

  let statusChecks = 0;
  const ctrl = studioMod.createUsageReportStudioController({
    document: fakeDoc,
    window: fakeWin,
    invokeAction: async (payload) => {
      if (payload.action === 'build') {
        return { ok: true, previewHtml: '<!doctype html><html><body>ok</body></html>', report: {} };
      }
      if (payload.action === 'export-start') {
        return {
          ok: true,
          started: true,
          jobId: payload.jobId,
          format: payload.format,
          status: 'running',
          stage: 'rendering',
          percent: 47,
          savedFilename: 'report.pdf'
        };
      }
      if (payload.action === 'export-status') {
        statusChecks += 1;
        return {
          ok: true,
          jobId: payload.jobId,
          status: statusChecks >= 2 ? 'done' : 'running',
          stage: statusChecks >= 2 ? 'done' : 'rendering',
          percent: statusChecks >= 2 ? 100 : 68,
          savedFilename: 'report.pdf',
          revealToken: 'tok-bg-1'
        };
      }
      if (payload.action === 'export-cancel') {
        return { ok: true, canceled: true };
      }
      return { ok: true };
    }
  });

  ctrl.open({ lang: 'zh-CN' });
  const studioHost = fakeDoc.getElementById('ag-usage-report-studio-host');
  assert.ok(studioHost);
  assert.equal(
    profilePage.style.overflow,
    'hidden',
    'Opening Studio must lock underlying profile scroll'
  );

  // Wheel on dark backdrop must preventDefault to stop scroll bleeding into profile page
  let wheelPrevented = false;
  studioHost.dispatch('wheel', {
    target: studioHost,
    deltaY: 120,
    preventDefault: () => {
      wheelPrevented = true;
    },
    stopPropagation: () => {}
  });
  assert.equal(wheelPrevented, true, 'Backdrop wheel must be contained');

  // Simulate stale inert set on hidden studioHost during keep-alive warm reopen
  ctrl.close({ silent: true });
  assert.equal(profilePage.style.overflow, 'auto', 'Closing Studio must restore profile scroll');
  studioHost.inert = true;
  ctrl.open({ lang: 'zh-CN' });
  assert.equal(studioHost.inert, false, 'Warm reopen must clear any stale inert flag');

  // Start PDF export -> click "后台继续" -> Studio hides while floating dock takes over and stays interactive!
  const pdfBtn = studioHost.querySelector('[data-ag-urs-export="pdf"]');
  assert.ok(pdfBtn);
  pdfBtn.dispatch('click', {});
  await new Promise((r) => setTimeout(r, 30));
  const bgBtn = studioHost.querySelector('[data-ag-urs-export-background="true"]');
  assert.ok(bgBtn, 'Running export banner must offer a "Run in Background" button');
  bgBtn.dispatch('click', {});
  assert.equal(ctrl.getState().open, false, 'Clicking Run in Background hides Studio');
  assert.equal(
    profilePage.style.overflow,
    'auto',
    'Backgrounding restores profile scroll immediately'
  );
  const dock = fakeDoc.getElementById('ag-usage-report-export-dock');
  assert.ok(
    dock && dock.hidden === false && dock.inert === false,
    'Floating dock must be visible & interactive'
  );
  assert.ok(
    dock.querySelector('[data-ag-urs-export-reopen="true"]'),
    'Floating dock must offer Open Studio'
  );

  // Wait for background export poll to finish & verify completion notification/reveal button
  await new Promise((r) => setTimeout(r, 550));
  assert.equal(ctrl.getState().exportJob?.status, 'done');
  assert.ok(
    dock.querySelector('[data-ag-urs-export-reveal="true"]'),
    'Completed dock must expose reveal button'
  );
  ctrl.close({ silent: true, destroy: true });

  // 4. Warm interactive HTML export cache in meter-main completes asynchronously in < 100ms
  const tmpDir = makeTmpDir('acv-html-warm-');
  try {
    const ledgerPath = path.join(tmpDir, 'ledger.json');
    fs.writeFileSync(ledgerPath, JSON.stringify({ calls: [] }), 'utf8');
    const buildRes = await meterMain.dispatchUsageReportAction(
      {
        action: 'build',
        query: { period: '30d', layout: 'scroll', theme: 'persona', lang: 'zh-CN' }
      },
      { ledgerPath, stateDir: tmpDir, disableSqlite: true }
    );
    assert.equal(buildRes.ok, true);
    const outHtml = path.join(tmpDir, 'warm-report.html');
    const t0 = Date.now();
    const startRes = await meterMain.dispatchUsageReportAction(
      {
        action: 'export-start',
        format: 'html',
        query: { period: '30d', layout: 'scroll', theme: 'persona', lang: 'zh-CN' }
      },
      {
        ledgerPath,
        stateDir: tmpDir,
        disableSqlite: true,
        showSaveDialog: async () => ({ canceled: false, filePath: outHtml })
      }
    );
    assert.equal(startRes.ok, true);
    assert.equal(startRes.started, true);
    let finalStatus = null;
    for (let i = 0; i < 40; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
      const st = await meterMain.dispatchUsageReportAction(
        { action: 'export-status', jobId: startRes.jobId },
        {}
      );
      if (st.status === 'done' || st.status === 'error') {
        finalStatus = st;
        break;
      }
    }
    assert.equal(finalStatus?.status, 'done');
    assert.ok(Date.now() - t0 < 2000, 'Warm HTML export must finish quickly without hanging');
    assert.ok(
      fs.existsSync(outHtml) && fs.readFileSync(outHtml, 'utf8').includes('<!DOCTYPE html>')
    );
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }

  // 5. Crisp 2x Retina PNG & 3D-flattening sharpness guards for Act 01 plaques & Act 11 achievement gallery
  const pngStaticHtml = usageReport.renderUsageReportDocument(makeSyntheticSampleDto(), {
    layout: 'scroll',
    theme: 'persona',
    lang: 'zh-CN',
    exportMode: 'static-png'
  });
  assert.ok(
    pngStaticHtml.includes('html.ag-static-export .honor-plaque-enamel') &&
      pngStaticHtml.includes('html.ag-static-export .honor-emblem-crest') &&
      pngStaticHtml.includes('html.ag-static-export .ach-crest-extrude'),
    'Static export CSS must flatten all nested translateZ/preserve-3d layers on plaques and achievement cards'
  );
  const seenDprOverrides = [];
  class TallRetinaProbeWindow {
    constructor() {
      this._destroyed = false;
      this.webContents = {
        setFrameRate: () => {},
        startPainting: () => {},
        invalidate: () => {},
        stopPainting: () => {},
        setWindowOpenHandler: () => {},
        on: () => {},
        debugger: {
          attach: () => {},
          detach: () => {},
          on: () => {},
          removeListener: () => {},
          sendCommand: async (method, params) => {
            if (method === 'Emulation.setDeviceMetricsOverride') {
              seenDprOverrides.push(params.deviceScaleFactor);
            }
            if (method === 'Page.getLayoutMetrics') {
              return { cssContentSize: { width: 1120, height: 11200 } };
            }
            if (method === 'Page.captureScreenshot') {
              return { data: makeSolidPng(4, 2, [20, 40, 80, 255], 0).png.toString('base64') };
            }
            return {};
          }
        }
      };
    }
    async loadFile() {}
    on() {}
    isDestroyed() {
      return this._destroyed;
    }
    destroy() {
      this._destroyed = true;
    }
  }
  const tmpRetina = makeTmpDir('acv-retina-');
  try {
    await meterMain.renderPngBufferWithTimeout({
      html: '<html><body>tall-11-act</body></html>',
      widthPx: 1120,
      heightPx: 900,
      BrowserWindowCtor: TallRetinaProbeWindow,
      stateDir: tmpRetina,
      settleDelayMs: 0
    });
    assert.deepEqual(
      seenDprOverrides,
      [2],
      `11-act 11200px scroll PNG must stay at integer 2x Retina DPR (got ${JSON.stringify(seenDprOverrides)})`
    );
  } finally {
    try {
      fs.rmSync(tmpRetina, { recursive: true, force: true });
    } catch {}
  }
});

test('Export V2-11: GitHub Pages handoff exports sanitized single-file HTML bundle & instructs as-is deployment returning live URL', async () => {
  const crypto = require('crypto');
  const tmpDir = makeTmpDir('acv-gh-pages-stage-');
  try {
    const stateDir = path.join(tmpDir, 'state');
    const ledgerPath = path.join(tmpDir, 'pricing_ledger_v1.json');
    fs.writeFileSync(
      ledgerPath,
      JSON.stringify({
        calls: [
          {
            callId: 'ghp-1',
            source: 'desktop',
            date: '2026-03-24',
            timestamp: new Date(2026, 2, 24, 14, 30, 0).getTime(),
            modelExactId: 'gemini-2.5-pro',
            inputTokens: 12000,
            outputTokens: 4500,
            costUsd: 0.42
          }
        ]
      }),
      'utf8'
    );

    const res = await meterMain.dispatchUsageReportAction(
      {
        action: 'stage-ai-handoff',
        publicConfirmed: true,
        ghLogin: 'octodev',
        query: { period: '30d', layout: 'scroll', theme: 'persona', lang: 'zh-CN' }
      },
      {
        ledgerPath,
        stateDir,
        disableSqlite: true,
        accountDisplayEmail: 'secret-owner@example.com'
      }
    );

    assert.equal(res.ok, true);
    assert.deepEqual(res.exposedCategories, []);
    assert.equal(res.repoName, 'antigravity-usage-report-30d');
    assert.equal(res.expectedPagesUrl, 'https://octodev.github.io/antigravity-usage-report-30d/');
    assert.ok(res.stagedDir && res.stagedDir.startsWith(path.join(stateDir, 'gh-pages-staging')));
    assert.equal(res.stagedHtmlPath, path.join(res.stagedDir, 'index.html'));
    assert.ok(fs.existsSync(res.stagedHtmlPath), 'staged index.html must exist on disk');
    assert.ok(fs.existsSync(path.join(res.stagedDir, '.nojekyll')), 'staged .nojekyll must exist');
    assert.ok(
      fs.existsSync(path.join(res.stagedDir, '.acv-usage-report-site')),
      'staged .acv-usage-report-site sentinel must exist'
    );

    const stagedHtml = fs.readFileSync(res.stagedHtmlPath, 'utf8');
    assert.ok(stagedHtml.startsWith('<!DOCTYPE html>'), 'staged index.html must be full HTML doc');
    assert.equal(
      stagedHtml.includes('secret-owner@example.com'),
      false,
      'staged public HTML must honor default email redaction'
    );
    assert.equal(
      stagedHtml.includes(tmpDir),
      false,
      'staged public HTML must never leak local filesystem paths'
    );

    const actualSha = crypto.createHash('sha256').update(stagedHtml, 'utf8').digest('hex');
    assert.equal(res.stagedHtmlSha256, actualSha);
    assert.equal(res.stagedHtmlBytes, Buffer.byteLength(stagedHtml, 'utf8'));

    assert.ok(res.handoffPrompt.includes('prebuilt-single-file-html'));
    assert.ok(res.handoffPrompt.includes(res.stagedDir));
    const closeTag = res.nonceTag.replace('<<<ACV_GH_PAGES_DEPLOY_', '<<<END_ACV_GH_PAGES_DEPLOY_');
    const manifestJsonStr = res.handoffPrompt
      .slice(
        res.handoffPrompt.indexOf(res.nonceTag) + res.nonceTag.length,
        res.handoffPrompt.indexOf(closeTag)
      )
      .trim();
    const manifest = JSON.parse(manifestJsonStr);
    assert.equal(manifest.deployMode, 'prebuilt-single-file-html');
    assert.equal(manifest.stagedDir, res.stagedDir);
    assert.equal(manifest.stagedHtmlPath, res.stagedHtmlPath);
    assert.equal(manifest.stagedHtmlSha256, actualSha);
    assert.equal(manifest.expectedPagesUrl, res.expectedPagesUrl);
    assert.ok(res.handoffPrompt.includes(res.stagedHtmlSha256));
    assert.ok(res.handoffPrompt.includes(res.expectedPagesUrl));
    assert.ok(res.handoffPrompt.includes('.acv-usage-report-site'));
    assert.ok(res.handoffPrompt.includes('.nojekyll'));
    assert.ok(res.handoffPrompt.includes('--source=.'));
    assert.equal(
      res.handoffPrompt.includes('heatmapSummary'),
      false,
      'handoff prompt must deploy prebuilt HTML instead of dumping raw chart JSON to rebuild'
    );

    let revealedPath = '';
    const revealRes = await meterMain.dispatchUsageReportAction(
      { action: 'reveal-export', revealToken: res.revealToken },
      {
        revealExportFile: async (p) => {
          revealedPath = p;
        }
      }
    );
    assert.equal(revealRes.ok, true);
    assert.equal(revealedPath, res.stagedHtmlPath);

    // Stale staging dir pruning (>24h)
    const oldDir = path.join(stateDir, 'gh-pages-staging', 'acv-report-30d-old00001');
    fs.mkdirSync(oldDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'index.html'), '<html>old</html>', 'utf8');
    const staleDate = new Date(Date.now() - 36 * 60 * 60 * 1000);
    fs.utimesSync(oldDir, staleDate, staleDate);
    const cleaned = meterMain.cleanupStaleGhPagesStagingDirs(stateDir);
    assert.ok(cleaned.removed.includes(oldDir), 'stale >24h staging dir should be pruned');
    assert.equal(fs.existsSync(oldDir), false);
    assert.equal(fs.existsSync(res.stagedDir), true, 'fresh staging dir must remain intact');
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});

test('Export V2-12: Delayed React route remount + Lexical async paste prefill & persistent Ctrl+V handoff banner', async () => {
  const studioMod = require('../src/renderer/usage-report-studio');
  let enterOrSubmitCount = 0;
  const clipboardWrites = [];
  const docListeners = new Map();

  class MockDataTransfer {
    constructor() {
      this._map = new Map();
    }
    setData(type, val) {
      this._map.set(type, String(val));
    }
    getData(type) {
      return this._map.get(type) || '';
    }
  }
  class MockClipboardEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.clipboardData = init.clipboardData || new MockDataTransfer();
      this.defaultPrevented = false;
      this.target = init.target || null;
    }
    preventDefault() {
      this.defaultPrevented = true;
    }
  }

  function makeEl(tagName) {
    const el = {
      tagName: String(tagName || 'div').toUpperCase(),
      id: '',
      className: '',
      attrs: {},
      style: {
        setProperty(k, v) {
          this[k] = v;
        }
      },
      children: [],
      parentElement: null,
      isConnected: true,
      hidden: false,
      inert: false,
      value: '',
      textContent: '',
      innerText: '',
      focusCount: 0,
      listeners: new Map(),
      setAttribute(k, v) {
        this.attrs[k] = String(v);
        if (k === 'id') this.id = String(v);
        if (k === 'class') this.className = String(v);
      },
      getAttribute(k) {
        return this.attrs[k] ?? null;
      },
      removeAttribute(k) {
        delete this.attrs[k];
      },
      appendChild(c) {
        c.parentElement = this;
        c.isConnected = this.isConnected;
        this.children.push(c);
        return c;
      },
      removeChild(c) {
        const i = this.children.indexOf(c);
        if (i >= 0) this.children.splice(i, 1);
        c.parentElement = null;
        c.isConnected = false;
      },
      remove() {
        this.parentElement?.removeChild(this);
        this.isConnected = false;
      },
      get firstChild() {
        return this.children[0] || null;
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      addEventListener(t, fn) {
        if (!this.listeners.has(t)) this.listeners.set(t, []);
        this.listeners.get(t).push(fn);
      },
      removeEventListener(t, fn) {
        const arr = this.listeners.get(t);
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      },
      dispatchEvent(ev) {
        if (ev && !ev.target) ev.target = this;
        for (const fn of this.listeners.get(ev.type) || []) fn(ev);
        return !ev.defaultPrevented;
      },
      click() {
        this.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
      },
      focus() {
        this.focusCount += 1;
        mockDoc.activeElement = this;
      },
      getBoundingClientRect: () => ({
        top: 100,
        bottom: 140,
        left: 0,
        right: 400,
        width: 400,
        height: 40
      }),
      matches(sel) {
        const parts = String(sel)
          .split(',')
          .map((s) => s.trim());
        return parts.some((p) => {
          if (p === '[inert]') return this.inert === true || this.attrs.inert !== undefined;
          if (p.startsWith('#')) return this.id === p.slice(1);
          if (p.startsWith('.')) return this.className.split(/\s+/).includes(p.slice(1));
          const attrMatches = [...p.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
          const tagPart = p
            .replace(/\[[^\]]+\]/g, '')
            .replace(/\.[^\s.[]+/g, '')
            .trim();
          if (tagPart && tagPart.toUpperCase() !== this.tagName) return false;
          for (const cls of p.match(/\.([a-zA-Z0-9_-]+)/g) || []) {
            if (!this.className.split(/\s+/).includes(cls.slice(1))) return false;
          }
          if (attrMatches.length > 0) {
            return attrMatches.every((m) =>
              m[2] !== undefined ? this.attrs[m[1]] === m[2] : this.attrs[m[1]] !== undefined
            );
          }
          return Boolean(tagPart);
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.matches(sel)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      }
    };
    return el;
  }

  const mockDoc = {
    head: makeEl('head'),
    body: makeEl('body'),
    documentElement: makeEl('html'),
    activeElement: null,
    createElement: (t) => makeEl(t),
    getElementById(id) {
      const find = (n) => {
        if (n.id === id) return n;
        for (const c of n.children || []) {
          const hit = find(c);
          if (hit) return hit;
        }
        return null;
      };
      return find(this.body) || find(this.head);
    },
    querySelectorAll(sel) {
      const selectors = String(sel)
        .split(',')
        .map((s) => s.trim());
      const seen = new Set();
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          const matched = selectors.some((single) => {
            const parts = single.split(/\s+/).filter(Boolean);
            if (parts.length === 1) return c.matches(parts[0]);
            if (parts.length === 2)
              return c.matches(parts[1]) && Boolean(c.parentElement?.closest(parts[0]));
            return false;
          });
          if (matched && !seen.has(c)) {
            seen.add(c);
            out.push(c);
          }
          walk(c);
        }
      };
      walk(this.body);
      return out;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    addEventListener(t, fn) {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t).push(fn);
    },
    removeEventListener(t, fn) {
      const arr = docListeners.get(t);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent(ev) {
      for (const fn of docListeners.get(ev.type) || []) fn(ev);
    }
  };
  const mockWin = {
    location: { href: 'http://127.0.0.1:9999/c/old-session-123' },
    navigator: {
      platform: 'Win32',
      clipboard: {
        writeText: async (t) => {
          clipboardWrites.push(String(t));
        }
      }
    },
    ClipboardEvent: MockClipboardEvent,
    DataTransfer: MockDataTransfer,
    Event: class {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
      }
    },
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
  };

  // Subcase A: Delayed React route remount + async Lexical synthetic paste
  const composerWrap = makeEl('div');
  composerWrap.className = 'surface-composer';
  const oldEditor = makeEl('div');
  oldEditor.setAttribute('data-lexical-editor', 'true');
  oldEditor.setAttribute('contenteditable', 'true');
  oldEditor.innerText = 'old session residual';
  composerWrap.appendChild(oldEditor);
  mockDoc.body.appendChild(composerWrap);

  let newEditor = null;
  const newChatBtn = makeEl('button');
  newChatBtn.setAttribute('data-testid', 'new-conversation-button');
  newChatBtn.addEventListener('click', () => {
    setTimeout(() => {
      oldEditor.remove();
      mockWin.location.href = 'http://127.0.0.1:9999/';
      newEditor = makeEl('div');
      newEditor.setAttribute('data-lexical-editor', 'true');
      newEditor.setAttribute('contenteditable', 'true');
      newEditor.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') enterOrSubmitCount += 1;
      });
      newEditor.addEventListener('paste', (ev) => {
        ev.preventDefault();
        const pasted = ev.clipboardData.getData('text/plain');
        setTimeout(() => {
          newEditor.innerText = pasted;
          newEditor.textContent = pasted;
        }, 55);
      });
      composerWrap.appendChild(newEditor);
    }, 120);
  });
  mockDoc.body.appendChild(newChatBtn);

  const prefillRes = await studioMod.prefillPromptIntoBlankChat({
    prompt: 'DEPLOY_HTML_PROMPT <<<ACV_GH_PAGES_DEPLOY_test123>>>',
    nonceTag: '<<<ACV_GH_PAGES_DEPLOY_test123>>>',
    doc: mockDoc,
    win: mockWin,
    waitTimeoutMs: 1800
  });
  assert.equal(prefillRes.mode, 'prefilled');
  assert.equal(prefillRes.autoSent, false);
  assert.ok(newEditor && newEditor.innerText.includes('<<<ACV_GH_PAGES_DEPLOY_test123>>>'));
  assert.equal(
    oldEditor.innerText,
    'old session residual',
    'outgoing old editor must not be clobbered'
  );
  assert.equal(enterOrSubmitCount, 0);

  // Subcase B: Persistent Ctrl+V guidance banner on clipboard fallback + Retry Auto-Fill + Show Exported HTML
  newEditor.remove();
  newChatBtn.remove();
  const revealedTokens = [];
  const ctrl = studioMod.createUsageReportStudioController({
    document: mockDoc,
    window: mockWin,
    handoffWaitTimeoutMs: 120,
    invokeAction: async (payload) => {
      if (payload.action === 'build') {
        return {
          ok: true,
          previewHtml: '<!DOCTYPE html><html><body>ok</body></html>',
          widthPx: 1120
        };
      }
      if (payload.action === 'stage-ai-handoff') {
        return {
          ok: true,
          handoffPrompt: 'DEPLOY_HTML_PROMPT <<<ACV_GH_PAGES_DEPLOY_banner999>>>',
          nonceTag: '<<<ACV_GH_PAGES_DEPLOY_banner999>>>',
          expectedPagesUrl: 'https://octodev.github.io/antigravity-usage-report-30d/',
          revealToken: 'tok-gh-html-dir'
        };
      }
      if (payload.action === 'reveal-export') {
        revealedTokens.push(payload.revealToken);
        return { ok: true, revealed: true };
      }
      return { ok: true };
    },
    getCommunityStatus: async () => ({
      ghAvailable: true,
      ghAuthenticated: true,
      ghLogin: 'octodev'
    })
  });

  ctrl.open({ lang: 'zh-CN' });
  ctrl.openPublicConfirmModal(null);
  const proceedBtn = mockDoc
    .getElementById('ag-usage-report-public-confirm-host')
    .querySelector('[data-ag-urs-confirm-action="proceed"]');
  proceedBtn.click();
  await new Promise((r) => setTimeout(r, 260));

  const banner = mockDoc.getElementById('ag-usage-report-handoff-banner');
  assert.ok(banner, 'clipboard fallback must mount persistent handoff guidance banner');
  assert.equal(banner.getAttribute('data-ag-handoff-mode'), 'clipboard_fallback');
  assert.equal(banner.getAttribute('data-ag-handoff-tone'), 'warn');
  assert.ok(banner.querySelector('.ag-urs-handoff-title').textContent.includes('Ctrl+V'));
  assert.ok(
    banner
      .querySelector('.ag-urs-handoff-meta')
      .textContent.includes('octodev.github.io/antigravity-usage-report-30d/')
  );

  const openDirBtn = banner.querySelector('[data-ag-urs-handoff-action="open-html-dir"]');
  assert.ok(openDirBtn, 'banner must expose Show Exported HTML button');
  openDirBtn.click();
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(revealedTokens, ['tok-gh-html-dir']);

  // Mount a blank editor and click Retry Auto-Fill
  const retryEditor = makeEl('textarea');
  composerWrap.appendChild(retryEditor);
  const retryBtn = banner.querySelector('[data-ag-urs-handoff-action="retry-prefill"]');
  assert.ok(retryBtn, 'warn banner must expose Retry Auto-Fill button');
  retryBtn.click();
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(retryEditor.value.includes('<<<ACV_GH_PAGES_DEPLOY_banner999>>>'));
  assert.equal(banner.getAttribute('data-ag-handoff-mode'), 'prefilled');
  assert.equal(banner.getAttribute('data-ag-handoff-tone'), 'ok');

  // Subcase C: Manual paste detection transitions warn banner to pasted state
  retryEditor.remove();
  ctrl.open({ lang: 'zh-CN' });
  ctrl.openPublicConfirmModal(null);
  mockDoc
    .getElementById('ag-usage-report-public-confirm-host')
    .querySelector('[data-ag-urs-confirm-action="proceed"]')
    .click();
  await new Promise((r) => setTimeout(r, 260));
  const banner2 = mockDoc.getElementById('ag-usage-report-handoff-banner');
  assert.equal(banner2.getAttribute('data-ag-handoff-mode'), 'clipboard_fallback');
  const pasteDt = new MockDataTransfer();
  pasteDt.setData('text/plain', 'DEPLOY_HTML_PROMPT <<<ACV_GH_PAGES_DEPLOY_banner999>>>');
  mockDoc.dispatchEvent(new MockClipboardEvent('paste', { clipboardData: pasteDt }));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(banner2.getAttribute('data-ag-handoff-mode'), 'pasted');
  assert.equal(banner2.getAttribute('data-ag-handoff-tone'), 'ok');

  ctrl.close({ silent: true, destroy: true });
  assert.equal(mockDoc.getElementById('ag-usage-report-handoff-banner'), null);
});
