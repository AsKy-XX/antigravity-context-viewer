'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const { auditUiThemeTokens, auditUiThemeDiff } = require(
  path.join(ROOT_DIR, 'scripts', 'check-ui-theme-tokens.js')
);
const { openTestBrowser } = require('./isolated-browser');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

function makeTempDir(prefix) {
  const base = os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

function loadLexicalCommentScanner() {
  const w56Src = readRepoFile('tests/meter-w56-trace-requests-collab-collapse.test.js');
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  return new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();
}

function extractAddedDiffCode(relPaths) {
  const runDiff = (args) => {
    try {
      return execFileSync('git', args, {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true
      });
    } catch {
      return '';
    }
  };
  let diff = runDiff(['diff', '-U0', 'HEAD', '--', ...relPaths]);
  if (!diff.trim()) {
    diff = runDiff(['diff', '-U0', 'HEAD~1..HEAD', '--', ...relPaths]);
  }
  const addedLines = [];
  for (const line of String(diff || '').split(/\r?\n/)) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      addedLines.push(line.slice(1));
    }
  }
  return addedLines.join('\n');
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

test('Issue668-S1-0: Lexical zero-comment, Object.hasOwn, and check-ui-theme-tokens hygiene check', () => {
  const scanOrdinaryCommentsLexical = loadLexicalCommentScanner();
  const legacyHasOwnRe = new RegExp(['\\.', 'hasOwn', 'Property\\b'].join(''));

  const targetFiles = [
    'src/renderer/compact-right-pane.js',
    'src/renderer/media-lightbox.js',
    'src/renderer/sidebar-recent.js',
    'tests/meter-issue668-compact-footer-lightbox-edges-archive-box.test.js'
  ];

  for (const rel of targetFiles) {
    const src = readRepoFile(rel);
    const commentHits = scanOrdinaryCommentsLexical(src).filter(
      (hit) => hit && hit.kind !== 'string_css'
    );
    assert.deepEqual(
      commentHits,
      [],
      `Unexpected comments in ${rel}: ${JSON.stringify(commentHits.slice(0, 5))}`
    );
    assert.equal(legacyHasOwnRe.test(src), false, `Disallowed legacy hasOwnProperty in ${rel}`);
  }

  const diffAdded = extractAddedDiffCode([
    'src/renderer/compact-right-pane.js',
    'src/renderer/media-lightbox.js',
    'src/renderer/sidebar-recent.js'
  ]);
  if (diffAdded) {
    const diffHits = scanOrdinaryCommentsLexical(diffAdded).filter(
      (hit) => hit && hit.kind !== 'string_css'
    );
    assert.deepEqual(
      diffHits,
      [],
      `Unexpected comments in added renderer diff: ${JSON.stringify(diffHits.slice(0, 5))}`
    );
    assert.equal(
      legacyHasOwnRe.test(diffAdded),
      false,
      'Disallowed legacy hasOwnProperty in added renderer diff'
    );
  }

  const themeFull = auditUiThemeTokens({ rootDir: ROOT_DIR, checkDocs: true });
  assert.equal(
    themeFull.ok,
    true,
    `UI theme full audit failed: ${JSON.stringify(themeFull.violations)}`
  );
  assert.equal(themeFull.violations.length, 0);

  const themeDiff = auditUiThemeDiff({ rootDir: ROOT_DIR, diffBase: 'HEAD' });
  assert.equal(
    themeDiff.ok,
    true,
    `UI theme diff audit failed: ${JSON.stringify(themeDiff.violations)}`
  );
  assert.equal(themeDiff.violations.length, 0);
});

test(
  'Issue668-S1-1: Real headless Chromium E2E verifies Compact Right Pane footer refresh button deduplication across unmount/remount, stray nodes, and auto-refresh-off cycles',
  { timeout: 60000 },
  async (t) => {
    const homeDir = makeTempDir('acv-issue668-s1-1-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { cdp, evaluate } = page;
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 860,
      deviceScaleFactor: 1,
      mobile: false
    });

    await evaluate(readRepoFile('src/renderer/compact-right-pane.js'));

    const report = await evaluate(`(async () => {
      document.documentElement.setAttribute('data-theme', 'dark');
      document.documentElement.style.setProperty('--ag-host-bg', '#18181a');
      document.documentElement.style.setProperty('--ag-panel-popover-bg', '#232329');
      document.documentElement.style.setProperty('--ag-host-border', 'rgba(255, 255, 255, 0.08)');
      document.documentElement.style.setProperty('--ag-host-fg', '#f4f4f6');
      document.documentElement.style.setProperty('--ag-host-fg-secondary', '#c8cad2');
      document.documentElement.style.setProperty('--ag-host-fg-muted', '#8e8e96');
      document.documentElement.style.setProperty('--ag-panel-row-bg', 'rgba(255, 255, 255, 0.05)');

      document.body.style.margin = '0';
      document.body.style.background = '#18181a';
      document.body.innerHTML = ''
        + '<div id="native-ov-host" data-testid="overview-panel-host" style="width:320px;height:680px;display:flex;flex-direction:column;">'
        + '  <div id="native-ov" data-testid="overview-panel" style="width:320px;height:680px;display:flex;flex-direction:column;overflow:hidden;">'
        + '    <div id="native-ov-scroll" class="overflow-y-auto" style="flex:1 1 auto;min-height:0;overflow-y:auto;"></div>'
        + '  </div>'
        + '</div>';

      const cp = window.__AGCompactRightPane;
      let refreshCalls = 0;
      const paneCtrl = cp.createCompactRightPaneController({
        document,
        window,
        onRefreshQuota: () => {
          refreshCalls += 1;
        }
      });

      const makeCtx = (usedTokens) => cp.buildCompactContextModel({
        lang: 'zh-CN',
        theme: 'dark',
        rpDetail: {
          sessionId: 'sess-issue668-s1-1',
          usedTokens,
          usedSource: 'reported',
          limitTokens: 512000,
          modelKey: 'gemini 4 neon',
          recentTurns: []
        },
        dbContext: {
          usedTokens,
          maxTokens: 512000,
          groups: [{ label: 'Chat Messages', tokens: usedTokens, children: [] }]
        }
      });

      const makeQuota = (autoQuotaEnabled, offsetMs) => {
        const now = Date.now();
        return cp.buildCompactQuotaModel({
          lang: 'zh-CN',
          accountEmail: 's1@example.com',
          nowMs: now,
          autoQuotaEnabled,
          quotaView: {
            syncState: 'ok',
            fetchedAtMs: now - offsetMs,
            planTierName: 'ULTRA',
            activePool: {
              key: 'gemini',
              title: 'Gemini Models',
              buckets: [
                { windowKey: '5h', remainingFraction: 0.82, resetTime: new Date(now + 7200000).toISOString() },
                { windowKey: 'weekly', remainingFraction: 0.91, resetTime: new Date(now + 259200000).toISOString() }
              ]
            }
          }
        });
      };

      const countBtns = () => document.querySelectorAll('[data-testid="ag-compact-quota-refresh"]').length;
      const statusText = () => (document.querySelector('[data-testid="ag-compact-quota-status"]')?.textContent || '').trim();
      const injectStray = (label) => {
        const footLeft = document.querySelector('.ag-cp-foot-left');
        if (!footLeft) return;
        const stray = document.createElement('button');
        stray.type = 'button';
        stray.className = 'ag-cp-link-btn';
        stray.setAttribute('data-testid', 'ag-compact-quota-refresh');
        stray.textContent = label;
        footLeft.appendChild(stray);
      };

      const stepCounts = [];
      const stepStatuses = [];

      paneCtrl.render(makeCtx(120000), makeQuota(true, 5000), { force: true });
      stepCounts.push({ step: 'initial_normal', count: countBtns() });
      stepStatuses.push(statusText());

      const retainedRoot = document.getElementById(cp.COMPACT_ROOT_ID);
      const retainedFootLeft = retainedRoot?.querySelector('.ag-cp-foot-left') || null;
      paneCtrl.unmount();
      const countWhileUnmounted = countBtns();
      if (retainedFootLeft) {
        const zombieBtn = document.createElement('button');
        zombieBtn.type = 'button';
        zombieBtn.setAttribute('data-testid', 'ag-compact-quota-refresh');
        zombieBtn.textContent = '刷新';
        retainedFootLeft.appendChild(zombieBtn);
      }

      const cycleSpecs = [
        { step: 'cycle_1_auto_off', tokens: 122000, autoOn: false, offset: 6000, force: false, unmountBefore: false, strays: 0 },
        { step: 'cycle_2_normal_strays', tokens: 124000, autoOn: true, offset: 7000, force: false, unmountBefore: false, strays: 2 },
        { step: 'cycle_3_auto_off_unmount', tokens: 126000, autoOn: false, offset: 8000, force: false, unmountBefore: true, strays: 1 },
        { step: 'cycle_4_normal_force_strays', tokens: 128000, autoOn: true, offset: 9000, force: true, unmountBefore: false, strays: 3 }
      ];

      for (const spec of cycleSpecs) {
        if (spec.unmountBefore) {
          paneCtrl.unmount();
        }
        for (let i = 0; i < spec.strays; i += 1) {
          injectStray('刷新');
        }
        paneCtrl.render(makeCtx(spec.tokens), makeQuota(spec.autoOn, spec.offset), spec.force ? { force: true } : {});
        stepCounts.push({ step: spec.step, count: countBtns() });
        stepStatuses.push(statusText());
      }

      const finalBtns = Array.from(document.querySelectorAll('[data-testid="ag-compact-quota-refresh"]'));
      if (finalBtns.length === 1) {
        finalBtns[0].click();
      }
      await new Promise((r) => setTimeout(r, 30));

      const afterClickCount = countBtns();
      const refreshCallsAfterClick = refreshCalls;
      const finalBtnVisible = Boolean(
        finalBtns[0]
        && finalBtns[0].getBoundingClientRect().width > 10
        && finalBtns[0].getBoundingClientRect().height > 10
      );

      paneCtrl.dispose();

      return {
        countWhileUnmounted,
        stepCounts,
        stepStatuses,
        afterClickCount,
        refreshCallsAfterClick,
        finalBtnVisible
      };
    })()`);

    assert.equal(report.countWhileUnmounted, 0);
    assert.equal(report.stepCounts.length, 5);
    for (const entry of report.stepCounts) {
      assert.equal(
        entry.count,
        1,
        `Expected exactly 1 refresh button at ${entry.step}, got ${entry.count}`
      );
    }
    assert.ok(
      report.stepStatuses.includes('自动查询已关闭'),
      `Expected 自动查询已关闭 status across render cycles, got: ${JSON.stringify(report.stepStatuses)}`
    );
    assert.equal(report.afterClickCount, 1);
    assert.equal(report.refreshCallsAfterClick, 1);
    assert.equal(report.finalBtnVisible, true);
    t.diagnostic(`Issue668-S1-1 metrics: ${JSON.stringify(report)}`);
  }
);

test(
  'Issue668-S1-2: Real headless Chromium E2E verifies Media Lightbox floating edge navigation arrows across single-image, multi-image, async listSiblings, dark/light themes, and lite mode',
  { timeout: 60000 },
  async (t) => {
    const homeDir = makeTempDir('acv-issue668-s1-2-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { cdp, evaluate, waitFor, click, key } = page;
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 860,
      deviceScaleFactor: 1,
      mobile: false
    });

    await evaluate(readRepoFile('src/renderer/media-lightbox.js'));

    const png1 = buildValidPngBase64(120, 80, [45, 132, 245, 255]);
    const png2 = buildValidPngBase64(140, 90, [24, 185, 129, 255]);
    const png3 = buildValidPngBase64(160, 100, [235, 122, 52, 255]);

    await evaluate(`(() => {
      document.documentElement.setAttribute('data-theme', 'dark');
      document.documentElement.style.setProperty('--ag-host-bg', '#12151c');
      document.documentElement.style.setProperty('--ag-host-fg', '#f1f4f8');
      document.documentElement.style.setProperty('--ag-panel-popover-bg', '#1d222c');
      document.documentElement.style.setProperty('--ag-panel-card', '#1a1f28');
      document.documentElement.style.setProperty('--ag-panel-elevated', '#262d3a');
      document.documentElement.style.setProperty('--ag-host-control-border', 'rgba(255,255,255,0.22)');
      document.documentElement.style.setProperty('--ag-host-accent', '#509afa');

      const png1Url = 'data:image/png;base64,' + ${JSON.stringify(png1)};
      const png2Url = 'data:image/png;base64,' + ${JSON.stringify(png2)};
      const png3Url = 'data:image/png;base64,' + ${JSON.stringify(png3)};

      const map = {
        'file:///mock/single.png': ${JSON.stringify(png1)},
        'file:///mock/sib-1.png': ${JSON.stringify(png1)},
        'file:///mock/sib-2.png': ${JSON.stringify(png2)},
        'file:///mock/sib-3.png': ${JSON.stringify(png3)}
      };
      window.__lbTheme = 'dark';
      window.__sibDeferred = null;

      document.body.innerHTML = ''
        + '<section id="u-multi" data-testid="user-message" style="display:flex;gap:8px;padding:12px;">'
        + '  <img id="u-img-1" alt="gal-1.png" width="120" height="80" src="' + png1Url + '">'
        + '  <img id="u-img-2" alt="gal-2.png" width="140" height="90" src="' + png2Url + '">'
        + '  <img id="u-img-3" alt="gal-3.png" width="160" height="100" src="' + png3Url + '">'
        + '</section>';

      window.__viewer668 = window.AGMediaLightbox.createMediaLightbox({
        t: (k) => {
          const labels = {
            'media.gallery': '本地图片',
            'media.preview': '预览',
            'media.previous': '上一张',
            'media.next': '下一张',
            'common.close': '关闭',
            'common.loading': '加载中'
          };
          return Object.hasOwn(labels, k) ? labels[k] : k;
        },
        mode: 'expanded',
        getTheme: () => window.__lbTheme,
        readMedia: async ({ path: p, release }) => {
          if (release) return { ok: true };
          const b64 = Object.hasOwn(map, p) ? map[p] : map['file:///mock/single.png'];
          return { ok: true, kind: 'image', mime: 'image/png', base64: b64, bytes: 128 };
        },
        listSiblings: async ({ path: p }) => {
          if (p === 'file:///mock/sib-1.png') {
            return await new Promise((resolve) => {
              window.__sibDeferred = () => resolve({
                ok: true,
                index: 0,
                items: [
                  { name: 'sib-1.png', path: 'file:///mock/sib-1.png', mediaKind: 'image' },
                  { name: 'sib-2.png', path: 'file:///mock/sib-2.png', mediaKind: 'image' },
                  { name: 'sib-3.png', path: 'file:///mock/sib-3.png', mediaKind: 'image' }
                ]
              });
            });
          }
          return { ok: false };
        },
        revealFile: async () => ({ ok: true })
      });
      window.__viewer668.start();

      window.__lbHost = () => document.querySelector('[data-ag-media-lightbox]');
      window.__lbSr = () => window.__lbHost()?.shadowRoot || null;
      window.__snapEdge = () => {
        const host = window.__lbHost();
        const sr = window.__lbSr();
        if (!sr) return { open: false };
        const dialog = sr.querySelector('dialog');
        const edgePrev = sr.querySelector('[data-testid="ag-lb-edge-prev"]');
        const edgeNext = sr.querySelector('[data-testid="ag-lb-edge-next"]');
        const dRect = dialog ? dialog.getBoundingClientRect() : null;
        const pRect = edgePrev ? edgePrev.getBoundingClientRect() : null;
        const nRect = edgeNext ? edgeNext.getBoundingClientRect() : null;
        const pCs = edgePrev ? getComputedStyle(edgePrev) : null;
        const nCs = edgeNext ? getComputedStyle(edgeNext) : null;
        return {
          open: Boolean(dialog?.open),
          theme: host?.dataset?.theme || '',
          progress: sr.querySelector('[data-progress]')?.textContent || '',
          imgWidth: sr.querySelector('[data-stage] img')?.naturalWidth || 0,
          headNavAbsent: !sr.querySelector('.ag-lb-head-nav'),
          edgePrevHidden: Boolean(edgePrev?.hidden),
          edgeNextHidden: Boolean(edgeNext?.hidden),
          edgePrevDisabled: Boolean(edgePrev?.disabled),
          edgeNextDisabled: Boolean(edgeNext?.disabled),
          edgePrevAria: edgePrev?.getAttribute('aria-label') || '',
          edgeNextAria: edgeNext?.getAttribute('aria-label') || '',
          edgePrevSvgW: edgePrev?.querySelector('svg')?.getAttribute('width') || '',
          edgeNextSvgW: edgeNext?.querySelector('svg')?.getAttribute('width') || '',
          edgePrevSvgH: edgePrev?.querySelector('svg')?.getAttribute('height') || '',
          edgeNextSvgH: edgeNext?.querySelector('svg')?.getAttribute('height') || '',
          edgePrevRadius: pCs?.borderRadius || '',
          edgeNextRadius: nCs?.borderRadius || '',
          edgePrevOpacity: Number(pCs?.opacity || 0),
          edgeNextOpacity: Number(nCs?.opacity || 0),
          edgePrevDisplay: pCs?.display || '',
          edgeNextDisplay: nCs?.display || '',
          edgePrevBg: pCs?.backgroundColor || '',
          edgePrevColor: pCs?.color || '',
          edgePrevBackdrop: pCs ? (pCs.backdropFilter || pCs.webkitBackdropFilter || '') : '',
          dialogRect: dRect ? { left: dRect.left, top: dRect.top, right: dRect.right, width: dRect.width, height: dRect.height, centerY: dRect.top + dRect.height / 2 } : null,
          prevRect: pRect ? { left: pRect.left, right: pRect.right, width: pRect.width, height: pRect.height, centerY: pRect.top + pRect.height / 2 } : null,
          nextRect: nRect ? { left: nRect.left, right: nRect.right, width: nRect.width, height: nRect.height, centerY: nRect.top + nRect.height / 2 } : null
        };
      };
    })()`);

    await waitFor('document.getElementById("u-img-1")?.naturalWidth === 120');

    await evaluate('window.__viewer668.openLocalPath("file:///mock/single.png")');
    await waitFor(
      'window.__lbSr()?.querySelector("dialog[open] [data-stage] img")?.naturalWidth === 120'
    );
    const singleSnap = await evaluate('window.__snapEdge()');
    assert.equal(singleSnap.open, true);
    assert.equal(singleSnap.progress, '1 / 1');
    assert.equal(singleSnap.edgePrevHidden, true);
    assert.equal(singleSnap.edgeNextHidden, true);
    assert.equal(singleSnap.edgePrevDisplay, 'none');
    assert.equal(singleSnap.edgeNextDisplay, 'none');
    await key('Escape');
    await waitFor('!window.__lbSr()');

    await click('document.getElementById("u-img-1")');
    await waitFor(
      'window.__lbSr()?.querySelector("dialog[open] [data-stage] img")?.naturalWidth === 120 && window.__lbSr()?.querySelector("[data-progress]")?.textContent === "1 / 3" && (window.__lbSr()?.querySelector("dialog")?.getAnimations?.() || []).length === 0 && Math.round(window.__lbSr()?.querySelector("[data-testid=\\"ag-lb-edge-prev\\"]")?.getBoundingClientRect()?.height || 0) === 56'
    );
    const multi1 = await evaluate('window.__snapEdge()');
    assert.equal(multi1.open, true);
    assert.equal(multi1.theme, 'dark');
    assert.equal(multi1.progress, '1 / 3');
    assert.equal(multi1.headNavAbsent, true);
    assert.equal(multi1.edgePrevHidden, false);
    assert.equal(multi1.edgeNextHidden, false);
    assert.equal(multi1.edgePrevDisabled, true);
    assert.equal(multi1.edgeNextDisabled, false);
    assert.equal(multi1.edgePrevAria, '上一张');
    assert.equal(multi1.edgeNextAria, '下一张');
    assert.equal(multi1.edgePrevSvgW, '10');
    assert.equal(multi1.edgeNextSvgW, '10');
    assert.equal(multi1.edgePrevSvgH, '12');
    assert.equal(multi1.edgeNextSvgH, '12');
    assert.equal(multi1.edgePrevRadius, '8px');
    assert.equal(multi1.edgeNextRadius, '8px');
    assert.equal(multi1.edgePrevOpacity, 0);
    assert.ok(Math.abs(multi1.edgeNextOpacity - 0.18) <= 0.03);

    const prevLeftRel = multi1.prevRect.left - multi1.dialogRect.left;
    const nextRightRel = multi1.nextRect.right - multi1.dialogRect.left;
    const prevCenterDelta = Math.abs(multi1.prevRect.centerY - multi1.dialogRect.centerY);
    const nextCenterDelta = Math.abs(multi1.nextRect.centerY - multi1.dialogRect.centerY);
    assert.ok(
      prevLeftRel >= 0 && prevLeftRel < 80,
      `Expected edgePrev left < 80, got ${prevLeftRel}`
    );
    assert.ok(
      nextRightRel > multi1.dialogRect.width - 80,
      `Expected edgeNext right > dialogWidth - 80 (${multi1.dialogRect.width - 80}), got ${nextRightRel}`
    );
    assert.ok(
      prevCenterDelta <= 12,
      `Expected |prevCenterY - dialogCenterY| <= 12, got ${prevCenterDelta}`
    );
    assert.ok(
      nextCenterDelta <= 12,
      `Expected |nextCenterY - dialogCenterY| <= 12, got ${nextCenterDelta}`
    );
    assert.equal(Math.round(multi1.prevRect.width), 28);
    assert.equal(Math.round(multi1.prevRect.height), 56);
    assert.equal(Math.round(multi1.nextRect.width), 28);
    assert.equal(Math.round(multi1.nextRect.height), 56);

    await click('window.__lbSr().querySelector("[data-testid=\\"ag-lb-edge-prev\\"]")');
    const afterDisabledPrevClick = await evaluate('window.__snapEdge()');
    assert.equal(afterDisabledPrevClick.open, true);
    assert.equal(afterDisabledPrevClick.progress, '1 / 3');

    await click('window.__lbSr().querySelector("[data-testid=\\"ag-lb-edge-next\\"]")');
    await waitFor(
      'window.__lbSr()?.querySelector("[data-progress]")?.textContent === "2 / 3" && window.__lbSr()?.querySelector("[data-stage] img")?.naturalWidth === 140'
    );
    const multi2 = await evaluate('window.__snapEdge()');
    assert.equal(multi2.open, true);
    assert.equal(multi2.progress, '2 / 3');
    assert.equal(multi2.edgePrevDisabled, false);
    assert.equal(multi2.edgeNextDisabled, false);

    await click('window.__lbSr().querySelector("[data-testid=\\"ag-lb-edge-next\\"]")');
    await waitFor(
      'window.__lbSr()?.querySelector("[data-progress]")?.textContent === "3 / 3" && window.__lbSr()?.querySelector("[data-stage] img")?.naturalWidth === 160'
    );
    const multi3 = await evaluate('window.__snapEdge()');
    assert.equal(multi3.open, true);
    assert.equal(multi3.progress, '3 / 3');
    assert.equal(multi3.edgePrevDisabled, false);
    assert.equal(multi3.edgeNextDisabled, true);

    await click('window.__lbSr().querySelector("[data-testid=\\"ag-lb-edge-prev\\"]")');
    await waitFor('window.__lbSr()?.querySelector("[data-progress]")?.textContent === "2 / 3"');
    await click('window.__lbSr().querySelector("[data-testid=\\"ag-lb-edge-prev\\"]")');
    await waitFor(
      'window.__lbSr()?.querySelector("[data-progress]")?.textContent === "1 / 3" && window.__lbSr()?.querySelector("[data-stage] img")?.naturalWidth === 120'
    );
    const multiBack1 = await evaluate('window.__snapEdge()');
    assert.equal(multiBack1.open, true);
    assert.equal(multiBack1.progress, '1 / 3');
    assert.equal(multiBack1.edgePrevDisabled, true);
    assert.equal(multiBack1.edgeNextDisabled, false);

    const lightAndLiteSnap = await evaluate(`(async () => {
      window.__lbTheme = 'light';
      document.documentElement.setAttribute('data-theme', 'light');
      document.documentElement.style.setProperty('--ag-host-bg', '#eef2f7');
      document.documentElement.style.setProperty('--ag-host-fg', '#181d25');
      document.documentElement.style.setProperty('--ag-panel-popover-bg', '#ffffff');
      document.documentElement.style.setProperty('--ag-panel-card', '#ffffff');
      document.documentElement.style.setProperty('--ag-panel-elevated', '#e9eef5');
      document.documentElement.style.setProperty('--ag-host-control-border', 'rgba(15,23,42,0.24)');
      window.__viewer668.setTheme('light');
      await new Promise((r) => setTimeout(r, 180));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const light = window.__snapEdge();

      document.documentElement.setAttribute('data-ag-lite-mode', 'true');
      window.dispatchEvent(new CustomEvent('ag:lite-mode-changed', { detail: { enabled: true } }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const lite = window.__snapEdge();

      document.documentElement.removeAttribute('data-ag-lite-mode');
      window.dispatchEvent(new CustomEvent('ag:lite-mode-changed', { detail: { enabled: false } }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return { light, lite };
    })()`);

    assert.equal(lightAndLiteSnap.light.theme, 'light');
    assert.notEqual(lightAndLiteSnap.light.edgePrevBg, multi1.edgePrevBg);
    assert.notEqual(lightAndLiteSnap.light.edgePrevColor, multi1.edgePrevColor);
    assert.equal(lightAndLiteSnap.lite.edgePrevBackdrop, 'none');
    assert.ok(
      Math.abs(lightAndLiteSnap.lite.prevRect.centerY - lightAndLiteSnap.lite.dialogRect.centerY) <=
        12
    );

    await key('Escape');
    await waitFor('!window.__lbSr()');

    await evaluate('window.__viewer668.openLocalPath("file:///mock/sib-1.png")');
    await waitFor(
      'window.__lbSr()?.querySelector("dialog[open] [data-stage] img")?.naturalWidth === 120'
    );
    const beforeSib = await evaluate('window.__snapEdge()');
    assert.equal(beforeSib.open, true);
    assert.equal(beforeSib.theme, 'light');
    assert.equal(beforeSib.progress, '1 / 1');
    assert.equal(beforeSib.edgePrevHidden, true);
    assert.equal(beforeSib.edgeNextHidden, true);

    await evaluate('window.__sibDeferred && window.__sibDeferred()');
    await waitFor('window.__lbSr()?.querySelector("[data-progress]")?.textContent === "1 / 3"');
    const afterSib = await evaluate('window.__snapEdge()');
    assert.equal(afterSib.open, true);
    assert.equal(afterSib.progress, '1 / 3');
    assert.equal(afterSib.headNavAbsent, true);
    assert.equal(afterSib.edgePrevHidden, false);
    assert.equal(afterSib.edgeNextHidden, false);
    assert.equal(afterSib.edgePrevDisabled, true);
    assert.equal(afterSib.edgeNextDisabled, false);

    await click('window.__lbSr().querySelector("[data-testid=\\"ag-lb-edge-next\\"]")');
    await waitFor(
      'window.__lbSr()?.querySelector("[data-progress]")?.textContent === "2 / 3" && window.__lbSr()?.querySelector("[data-stage] img")?.naturalWidth === 140'
    );
    const afterSibNext = await evaluate('window.__snapEdge()');
    assert.equal(afterSibNext.open, true);
    assert.equal(afterSibNext.progress, '2 / 3');
    assert.equal(afterSibNext.edgePrevDisabled, false);
    assert.equal(afterSibNext.edgeNextDisabled, false);

    await click('window.__lbSr().querySelector("[data-testid=\\"ag-lb-edge-prev\\"]")');
    await waitFor('window.__lbSr()?.querySelector("[data-progress]")?.textContent === "1 / 3"');
    const afterSibBack = await evaluate('window.__snapEdge()');
    assert.equal(afterSibBack.open, true);
    assert.equal(afterSibBack.progress, '1 / 3');
    assert.equal(afterSibBack.edgePrevDisabled, true);
    assert.equal(afterSibBack.edgeNextDisabled, false);

    t.diagnostic(
      `Issue668-S1-2 metrics: ${JSON.stringify({
        single: {
          progress: singleSnap.progress,
          edgePrevHidden: singleSnap.edgePrevHidden,
          edgeNextHidden: singleSnap.edgeNextHidden
        },
        multi1: {
          progress: multi1.progress,
          dialogWidth: Math.round(multi1.dialogRect.width),
          prevLeftRel: Math.round(prevLeftRel),
          nextRightRel: Math.round(nextRightRel),
          prevCenterDelta: Number(prevCenterDelta.toFixed(2)),
          nextCenterDelta: Number(nextCenterDelta.toFixed(2)),
          btnSize: Math.round(multi1.prevRect.width),
          edgePrevDisabled: multi1.edgePrevDisabled,
          edgeNextDisabled: multi1.edgeNextDisabled
        },
        multi2: {
          progress: multi2.progress,
          edgePrevDisabled: multi2.edgePrevDisabled,
          edgeNextDisabled: multi2.edgeNextDisabled
        },
        multi3: {
          progress: multi3.progress,
          edgePrevDisabled: multi3.edgePrevDisabled,
          edgeNextDisabled: multi3.edgeNextDisabled
        },
        lightBg: lightAndLiteSnap.light.edgePrevBg,
        darkBg: multi1.edgePrevBg,
        liteBackdrop: lightAndLiteSnap.lite.edgePrevBackdrop,
        asyncSiblings: {
          beforeHidden: [beforeSib.edgePrevHidden, beforeSib.edgeNextHidden],
          afterHidden: [afterSib.edgePrevHidden, afterSib.edgeNextHidden],
          afterProgress: afterSib.progress,
          afterNextProgress: afterSibNext.progress,
          afterBackProgress: afterSibBack.progress
        }
      })}`
    );

    await evaluate('window.__viewer668.dispose()');
  }
);

test(
  'Issue668-S1-3: Real headless Chromium E2E verifies Sidebar Archive Box button active CJK text vertical clearance with zero top stroke clipping',
  { timeout: 60000 },
  async (t) => {
    const homeDir = makeTempDir('acv-issue668-s1-3-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { cdp, evaluate } = page;
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1200,
      height: 820,
      deviceScaleFactor: 1,
      mobile: false
    });

    await evaluate(readRepoFile('src/renderer/sidebar-recent.js'));

    const metrics = await evaluate(`(async () => {
      document.documentElement.setAttribute('data-theme', 'dark');
      document.documentElement.style.setProperty('--ag-host-bg', '#18181b');
      document.documentElement.style.setProperty('--ag-host-fg', '#f4f4f6');
      document.documentElement.style.setProperty('--ag-host-fg-secondary', '#a1a1aa');
      document.documentElement.style.setProperty('--ag-host-accent-soft-bg', 'rgba(59, 130, 246, 0.14)');
      document.documentElement.style.setProperty('--ag-host-accent-border', 'rgba(59, 130, 246, 0.38)');
      document.documentElement.style.setProperty('--ag-host-accent-on-soft', '#f4f4f6');
      document.documentElement.style.setProperty('--ag-panel-row-bg', 'rgba(255, 255, 255, 0.08)');

      document.body.style.margin = '0';
      document.body.style.background = '#18181b';
      document.body.style.fontFamily = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", system-ui, sans-serif';
      document.body.innerHTML = ''
        + '<aside id="sb-host" data-testid="left-sidebar" style="width:220px;padding:12px 0;display:flex;flex-direction:column;box-sizing:border-box;">'
        + '  <div id="ag-sidebar-account-host" style="height:36px;"></div>'
        + '</aside>';

      window.AGSidebarRecent.setNativeArchivedOnlyTrackedState(document, window, true);
      const ctrl = window.AGSidebarRecent.createSidebarRecentController({
        document,
        window,
        lang: 'zh-CN',
        theme: 'dark',
        enabled: false,
        archiveBoxEnabled: true,
        getArchivedSessionIds: () => ['arch-1', 'arch-2', 'arch-3']
      });
      ctrl.start();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 40))));

      const btn = document.getElementById('ag-sidebar-archive-box-btn');
      const left = btn?.querySelector('.ag-sb-archive-box-left') || null;
      const label = btn?.querySelector('.ag-sb-archive-box-label') || null;
      const btnCs = btn ? getComputedStyle(btn) : null;
      const leftCs = left ? getComputedStyle(left) : null;
      const labelCs = label ? getComputedStyle(label) : null;
      const btnRect = btn ? btn.getBoundingClientRect() : null;
      const labelRect = label ? label.getBoundingClientRect() : null;

      const normal = {
        ariaPressed: btn?.getAttribute('aria-pressed') || '',
        labelText: (label?.textContent || '').trim(),
        btnFontSizePx: parseFloat(btnCs?.fontSize || '0'),
        btnLineHeightPx: parseFloat(btnCs?.lineHeight || '0'),
        leftLineHeightPx: parseFloat(leftCs?.lineHeight || '0'),
        labelDisplay: labelCs?.display || '',
        labelLineHeightPx: parseFloat(labelCs?.lineHeight || '0'),
        labelOverflowX: labelCs?.overflowX || '',
        labelTextOverflow: labelCs?.textOverflow || '',
        btnHeight: btnRect ? btnRect.height : 0,
        btnTop: btnRect ? btnRect.top : 0,
        btnBottom: btnRect ? btnRect.bottom : 0,
        labelHeight: labelRect ? labelRect.height : 0,
        labelTop: labelRect ? labelRect.top : 0,
        labelBottom: labelRect ? labelRect.bottom : 0,
        labelTopClearance: btnRect && labelRect ? (labelRect.top - btnRect.top) : -1,
        labelBottomClearance: btnRect && labelRect ? (btnRect.bottom - labelRect.bottom) : -1,
        labelClientHeight: label ? label.clientHeight : 0,
        labelScrollHeight: label ? label.scrollHeight : 0
      };

      const sbHost = document.getElementById('sb-host');
      sbHost.style.width = '118px';
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const narrow = {
        labelTextOverflow: label ? getComputedStyle(label).textOverflow : '',
        labelOverflowX: label ? getComputedStyle(label).overflowX : '',
        labelClientWidth: label ? label.clientWidth : 0,
        labelScrollWidth: label ? label.scrollWidth : 0,
        labelClientHeight: label ? label.clientHeight : 0,
        labelScrollHeight: label ? label.scrollHeight : 0
      };

      ctrl.dispose();
      return { normal, narrow };
    })()`);

    assert.equal(metrics.normal.ariaPressed, 'true');
    assert.equal(metrics.normal.labelText, '已开启归档箱');
    assert.equal(metrics.normal.btnFontSizePx, 12.5);
    assert.ok(
      metrics.normal.btnLineHeightPx >= 17,
      `Expected button computed lineHeight >= 17px, got ${metrics.normal.btnLineHeightPx}`
    );
    assert.ok(
      metrics.normal.leftLineHeightPx >= 17,
      `Expected .ag-sb-archive-box-left lineHeight >= 17px, got ${metrics.normal.leftLineHeightPx}`
    );
    assert.equal(metrics.normal.labelDisplay, 'block');
    assert.ok(
      metrics.normal.labelLineHeightPx >= 17,
      `Expected label computed lineHeight >= 17px, got ${metrics.normal.labelLineHeightPx}`
    );
    assert.equal(Math.round(metrics.normal.btnHeight), 32);
    assert.ok(
      metrics.normal.labelHeight >= 18,
      `Expected label bounding height >= 18px, got ${metrics.normal.labelHeight}`
    );
    assert.ok(
      metrics.normal.labelTopClearance >= 3,
      `Expected label top >= btn.top + 3px, got clearance ${metrics.normal.labelTopClearance}`
    );
    assert.ok(
      metrics.normal.labelBottomClearance >= 3,
      `Expected label bottom <= btn.bottom - 3px, got clearance ${metrics.normal.labelBottomClearance}`
    );
    assert.ok(
      metrics.normal.labelScrollHeight <= metrics.normal.labelClientHeight + 1,
      `Expected zero vertical clipping (scrollHeight ${metrics.normal.labelScrollHeight} <= clientHeight ${metrics.normal.labelClientHeight} + 1)`
    );
    assert.equal(metrics.narrow.labelTextOverflow, 'ellipsis');
    assert.equal(metrics.narrow.labelOverflowX, 'hidden');
    assert.ok(
      metrics.narrow.labelScrollHeight <= metrics.narrow.labelClientHeight + 1,
      `Expected zero vertical clipping in narrow mode (scrollHeight ${metrics.narrow.labelScrollHeight} <= clientHeight ${metrics.narrow.labelClientHeight} + 1)`
    );
    t.diagnostic(`Issue668-S1-3 metrics: ${JSON.stringify(metrics)}`);
  }
);
