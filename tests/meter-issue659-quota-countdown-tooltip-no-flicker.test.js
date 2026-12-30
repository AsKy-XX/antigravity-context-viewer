'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const ROOT_DIR = path.resolve(__dirname, '..');
const {
  CdpClient,
  findBrowserExecutable,
  waitForPageReady
} = require('./host-settings-browser-fixture');
const { auditUiThemeTokens, auditUiThemeDiff } = require('../scripts/check-ui-theme-tokens');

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

async function withHeadlessChromium(t, routes, fn, viewport = { width: 1200, height: 860 }) {
  const browser = findBrowserExecutable().path;
  if (!browser) {
    t.skip('No local Chromium executable available');
    return null;
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-issue659-browser-'));
  const server = http.createServer((req, res) => {
    const reqUrl = String(req.url || '/').split('?')[0];
    const route = Object.hasOwn(routes, reqUrl) ? routes[reqUrl] : null;
    if (!route) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': route.contentType || 'text/html; charset=utf-8' });
    res.end(route.body);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const origin = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, TEMP: userDataDir, TMP: userDataDir, TMPDIR: userDataDir };
  const proc = spawn(
    browser,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-crash-reporter',
      '--disable-extensions',
      '--disable-sync',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      `--window-size=${viewport.width},${viewport.height}`,
      `${origin}/`
    ],
    { stdio: 'ignore', windowsHide: true, env }
  );

  let launchError = null;
  const closed = new Promise((resolve) => proc.once('close', resolve));
  proc.on('error', (err) => {
    launchError = err;
  });

  let cdp = null;
  try {
    const deadline = Date.now() + 15000;
    while (!cdp && Date.now() < deadline) {
      if (launchError) throw launchError;
      await delay(75);
      try {
        const portFile = path.join(userDataDir, 'DevToolsActivePort');
        if (!fs.existsSync(portFile)) continue;
        const port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
        if (!port) continue;
        const resp = await fetch(`http://127.0.0.1:${port}/json/list`, {
          signal: AbortSignal.timeout(1500)
        });
        const tabs = await resp.json();
        const tab = tabs.find(
          (entry) => entry.type === 'page' && String(entry.url || '').startsWith(origin)
        );
        if (tab?.webSocketDebuggerUrl) {
          cdp = new CdpClient(tab.webSocketDebuggerUrl);
        }
      } catch {}
    }
    assert.ok(cdp, 'Failed to attach to headless Chromium CDP endpoint');

    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false
    });
    await waitForPageReady(
      cdp,
      'document.body?.dataset.fixture === "ready" && document.readyState === "complete"',
      10000
    );

    const evaluate = (expr) => cdp.evaluate(expr);
    const mouseMove = async (x, y) => {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: Math.round(x),
        y: Math.round(y),
        button: 'none',
        buttons: 0
      });
    };

    return await fn({ cdp, evaluate, mouseMove, origin });
  } finally {
    if (cdp) {
      try {
        await Promise.race([closed, cdp.send('Browser.close').catch(() => {}), delay(500)]);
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
      await Promise.race([closed, delay(1000)]);
    }
    proc.unref();
    try {
      server.close();
      server.closeAllConnections();
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    } catch {}
  }
}

test('Issue659-0: lexical zero-comment gate, theme-token check, and native title removal audit', () => {
  const scanOrdinaryCommentsLexical = loadLexicalCommentScanner();
  const legacyHasOwnRe = new RegExp('\\.hasOwn' + 'Property\\b');

  const targetFiles = [
    'src/renderer/quota-board.js',
    'src/renderer/compact-right-pane.js',
    'tests/meter-issue659-quota-countdown-tooltip-no-flicker.test.js'
  ];

  for (const rel of targetFiles) {
    const src = readRepoFile(rel);
    const commentHits = scanOrdinaryCommentsLexical(src);
    assert.deepEqual(
      commentHits,
      [],
      `Unexpected comments in ${rel}: ${JSON.stringify(commentHits.slice(0, 5))}`
    );
    assert.equal(legacyHasOwnRe.test(src), false, `Disallowed legacy hasOwnProperty in ${rel}`);
  }

  const rendererDiffAdded = extractAddedDiffCode([
    'src/renderer/quota-board.js',
    'src/renderer/compact-right-pane.js'
  ]);
  if (rendererDiffAdded) {
    const diffCommentHits = scanOrdinaryCommentsLexical(rendererDiffAdded);
    assert.deepEqual(
      diffCommentHits,
      [],
      `Unexpected comments in renderer git diff: ${JSON.stringify(diffCommentHits.slice(0, 5))}`
    );
    assert.equal(
      legacyHasOwnRe.test(rendererDiffAdded),
      false,
      'Disallowed legacy hasOwnProperty in renderer git diff'
    );
  }

  const themeFull = auditUiThemeTokens({ checkDocs: true });
  assert.equal(
    themeFull.ok,
    true,
    `UI theme full audit failed: ${JSON.stringify(themeFull.violations)}`
  );
  assert.equal(themeFull.violations.length, 0);

  const themeDiff = auditUiThemeDiff({ diffBase: 'HEAD' });
  assert.equal(
    themeDiff.ok,
    true,
    `UI theme diff audit failed: ${JSON.stringify(themeDiff.violations)}`
  );
  assert.equal(themeDiff.violations.length, 0);

  const qbSrc = readRepoFile('src/renderer/quota-board.js');
  const buildDialStart = qbSrc.indexOf('function buildCircularDial(');
  const buildDialEnd = qbSrc.indexOf('function buildQuotaBoardItemsFromView(');
  assert.ok(buildDialStart > 0 && buildDialEnd > buildDialStart);
  const buildDialSrc = qbSrc.slice(buildDialStart, buildDialEnd);
  assert.ok(buildDialSrc.includes("tooltip.setAttribute('role', 'tooltip')"));
  assert.equal(/\.title\s*=/.test(buildDialSrc), false);
  assert.equal(/setAttribute\(\s*['"]title['"]/.test(buildDialSrc), false);

  const renderDialStart = qbSrc.indexOf('function renderCircularDial(');
  const renderDialEnd = qbSrc.indexOf('function syncRowAutoStartChip(');
  assert.ok(renderDialStart > 0 && renderDialEnd > renderDialStart);
  const renderDialSrc = qbSrc.slice(renderDialStart, renderDialEnd);
  assert.equal(
    /\.title\s*=/.test(renderDialSrc),
    false,
    'renderCircularDial must not assign .title'
  );
  assert.equal(
    /setAttribute\(\s*['"]title['"]/.test(renderDialSrc),
    false,
    'renderCircularDial must not setAttribute title'
  );
  assert.ok(
    renderDialSrc.includes("removeAttribute('title')") ||
      renderDialSrc.includes("removeAttribute?.('title')"),
    'renderCircularDial must strip any stray title attribute on d.wrapper'
  );
  assert.ok(renderDialSrc.includes('qbSetTextIfChanged(d.tooltip,'));
  assert.ok(renderDialSrc.includes("qbSetAttrIfChanged(d.wrapper, 'aria-label',"));

  const cpSrc = readRepoFile('src/renderer/compact-right-pane.js');
  const rowBuilderStart = cpSrc.indexOf(
    'const patchOrBuildQuotaWindowRow = (w, existingRow = null) => {'
  );
  const rowBuilderEnd = cpSrc.indexOf('const populateQuotaListContainer = (qList) => {');
  assert.ok(rowBuilderStart > 0 && rowBuilderEnd > rowBuilderStart);
  const rowBuilderSrc = cpSrc.slice(rowBuilderStart, rowBuilderEnd);
  assert.ok(rowBuilderSrc.includes('const hasCustomQuotaTip = Boolean(w.forecast?.hasDetail);'));
  assert.ok(rowBuilderSrc.includes("removeAttrIfPresent(row, 'title')"));
  assert.ok(rowBuilderSrc.includes("removeAttrIfPresent(lbl, 'title')"));
  assert.ok(rowBuilderSrc.includes("removeAttrIfPresent(subTxtSpan, 'title')"));
  assert.ok(rowBuilderSrc.includes("removeAttrIfPresent(pwEl, 'title')"));
  assert.equal(
    /\b(?:row|lbl|subTxtSpan|pwEl)\.title\s*=/.test(rowBuilderSrc),
    false,
    'patchOrBuildQuotaWindowRow must manage title via setAttrIfChanged/removeAttrIfPresent'
  );
});

test(
  'Issue659-1: headless Chromium E2E verifies circular dial custom tooltip stays visible and title-free across pending state and 1s countdown ticks',
  { timeout: 60000 },
  async (t) => {
    const quotaSrc = readRepoFile('src/renderer/quota-board.js');
    const stylesCss = readRepoFile('src/renderer/styles.css');

    const html = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8" />
<title>Issue 659 Circular Dial Tooltip No Flicker</title>
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 1200px;
    height: 860px;
    background: #141417;
    color: #e4e4e7;
    font-family: system-ui, -apple-system, sans-serif;
  }
  #ag-context-meter {
    display: block;
    width: 680px;
    margin: 80px 40px 24px 40px;
  }
</style>
</head>
<body data-fixture="ready">
  <div id="ag-context-meter" data-theme="dark"></div>
  <script src="/quota-board.js"></script>
</body>
</html>`;

    const qbBundle = `(() => {
const currentPanelLanguage = 'zh-CN';
globalThis.__AG_TR__ = (lang, zhCn, zhTw, en, vars) => {
  const base = lang === 'en' ? en : (lang === 'zh-TW' ? zhTw : zhCn);
  if (!vars || typeof vars !== 'object') return String(base || '');
  return String(base || '').replace(/\\{([a-zA-Z0-9_]+)\\}/g, (_, k) => (Object.hasOwn(vars, k) ? String(vars[k]) : ''));
};
const t = (k, vars) => {
  if (k === 'quota.dial.pending') return '倒计时等待刷新';
  if (k === 'quota.dial.aria') return '倒计时 ' + (vars?.time || '--:--');
  if (k === 'quota.state.no_permission') return '无权限';
  if (k === 'quota.state.unknown') return '未知';
  if (k === 'quota.pace.surplus') return '充裕';
  if (k === 'quota.pace.balanced') return '均衡';
  if (k === 'quota.pace.fast') return '偏快';
  if (k === 'quota.pace.overburn') return '超耗';
  if (k === 'quota.board.paceNoBaseline') return '暂无基线';
  return k;
};
const formatCountdownMsCompact = (ms) => {
  const s = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h + 'h ' + m + 'm';
};
${quotaSrc}
window.__QB_API__ = { createQuotaBoardController, buildQuotaBoardItemsFromView };
})();`;

    await withHeadlessChromium(
      t,
      {
        '/': { contentType: 'text/html; charset=utf-8', body: html },
        '/quota-board.js': { contentType: 'application/javascript; charset=utf-8', body: qbBundle }
      },
      async ({ evaluate, mouseMove }) => {
        const t0 = Date.parse('2026-12-30T12:00:00Z');
        const remainSecStart = 3 * 3600 + 45 * 60 + 20;
        const resetAtMs = t0 + remainSecStart * 1000;

        await evaluate(`(() => {
          const host = document.getElementById('ag-context-meter');
          const sr = host.attachShadow({ mode: 'open' });
          const st = document.createElement('style');
          st.textContent = ${JSON.stringify(stylesCss)};
          sr.appendChild(st);
          const panel = document.createElement('div');
          panel.id = 'panel-quota';
          panel.innerHTML = '<div class="quota-panel"><div class="quota-board" id="qb-root"></div></div>';
          sr.appendChild(panel);
          window.__qbShadow = sr;
          window.__qbEl = sr.getElementById('qb-root');
          window.__qbCtrl = window.__QB_API__.createQuotaBoardController(window.__qbEl, {
            document,
            uidPrefix: 'i659',
            isReducedMotion: () => true
          });
          window.__qbItems = [
            {
              id: 'gemini-5h',
              paletteId: 'gemini-5h',
              poolKey: 'shared_gemini_main',
              windowKey: '5h',
              title: 'Gemini 5H',
              pct: 72,
              percentText: '72%',
              benchmarkPct: 75,
              hasResetTime: true,
              resetAtMs: ${resetAtMs},
              resetAt: '15:45',
              remainSec: ${remainSecStart},
              totalSec: 18000,
              timeSummary: '3h 45m',
              resetSubtext: '15:45 重置',
              badges: [{ label: '5H', isCurrent: true }]
            },
            {
              id: 'gemini-7d',
              paletteId: 'gemini-7d',
              poolKey: 'shared_gemini_main',
              windowKey: 'weekly',
              title: 'Gemini 7D',
              pct: null,
              unknown: true,
              percentText: '--',
              benchmarkPct: null,
              hasResetTime: false,
              resetAtMs: null,
              resetAt: '',
              remainSec: null,
              totalSec: 604800,
              timeSummary: '--',
              resetSubtext: '等待同步',
              badges: [{ label: '7D', isCurrent: false }]
            }
          ];
          window.__qbCtrl.syncStatic(window.__qbItems, { force: true });
        })()`);

        const pendingRes = await evaluate(`(() => {
          const w = window.__qbShadow.querySelector('[data-row-id="gemini-7d"] .dial-wrapper');
          w.setAttribute('title', 'stray-pending-title');
          window.__qbCtrl.syncStatic(window.__qbItems, { force: true });
          const tip = w.querySelector('.dial-tooltip');
          const r = w.getBoundingClientRect();
          return {
            dialPending: w.getAttribute('data-dial-pending'),
            hasTitle: w.hasAttribute('title'),
            descendantTitleCount: w.querySelectorAll('[title]').length,
            tooltipRole: tip.getAttribute('role'),
            tooltipText: tip.textContent,
            ariaLabel: w.getAttribute('aria-label'),
            cx: r.left + r.width / 2,
            cy: r.top + r.height / 2
          };
        })()`);

        assert.equal(pendingRes.dialPending, 'true');
        assert.equal(
          pendingRes.hasTitle,
          false,
          'Pending dial wrapper must strip stray native title'
        );
        assert.equal(pendingRes.descendantTitleCount, 0);
        assert.equal(pendingRes.tooltipRole, 'tooltip');
        assert.equal(pendingRes.tooltipText, '倒计时等待刷新');
        assert.ok(pendingRes.ariaLabel && pendingRes.ariaLabel.includes('倒计时等待刷新'));

        await mouseMove(pendingRes.cx, pendingRes.cy);
        await delay(240);
        const pendingHover = await evaluate(`(() => {
          const w = window.__qbShadow.querySelector('[data-row-id="gemini-7d"] .dial-wrapper');
          const tip = w.querySelector('.dial-tooltip');
          const cs = getComputedStyle(tip);
          return {
            hovered: w.matches(':hover'),
            opacity: parseFloat(cs.opacity),
            visibility: cs.visibility,
            hasTitle: w.hasAttribute('title')
          };
        })()`);
        assert.equal(pendingHover.hovered, true);
        assert.ok(
          pendingHover.opacity > 0.9,
          `Expected pending tooltip opacity > 0.9, got ${pendingHover.opacity}`
        );
        assert.equal(pendingHover.visibility, 'visible');
        assert.equal(pendingHover.hasTitle, false);

        const activeCenter = await evaluate(`(() => {
          const w = window.__qbShadow.querySelector('[data-row-id="gemini-5h"] .dial-wrapper');
          w.setAttribute('title', 'stray-active-title');
          window.__qbCtrl.tickLiveCountdowns(${t0});
          const r = w.getBoundingClientRect();
          return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
        })()`);

        await mouseMove(activeCenter.cx, activeCenter.cy);
        await delay(240);

        const ticks = [];
        for (let step = 0; step <= 3; step += 1) {
          const nowTick = t0 + step * 1000;
          const snap = await evaluate(`(() => {
            window.__qbCtrl.tickLiveCountdowns(${nowTick});
            const w = window.__qbShadow.querySelector('[data-row-id="gemini-5h"] .dial-wrapper');
            const tip = w.querySelector('.dial-tooltip');
            const cs = getComputedStyle(tip);
            return {
              step: ${step},
              hovered: w.matches(':hover'),
              hasTitle: w.hasAttribute('title'),
              titleAttr: w.getAttribute('title'),
              descendantTitleCount: w.querySelectorAll('[title]').length,
              tooltipRole: tip.getAttribute('role'),
              tooltipText: tip.textContent,
              ariaLabel: w.getAttribute('aria-label'),
              opacity: parseFloat(cs.opacity),
              visibility: cs.visibility
            };
          })()`);
          ticks.push(snap);
          await delay(40);
        }

        const expectedSeconds = ['20秒', '19秒', '18秒', '17秒'];
        for (let i = 0; i < ticks.length; i += 1) {
          const tk = ticks[i];
          assert.equal(tk.hovered, true, `Tick ${i}: dial wrapper should remain hovered`);
          assert.equal(tk.hasTitle, false, `Tick ${i}: dial wrapper must not have native title`);
          assert.equal(tk.titleAttr, null, `Tick ${i}: dial wrapper title attribute must be null`);
          assert.equal(tk.descendantTitleCount, 0, `Tick ${i}: zero descendants may carry title`);
          assert.equal(tk.tooltipRole, 'tooltip');
          assert.ok(
            tk.opacity > 0.9,
            `Tick ${i}: custom tooltip opacity must stay visible, got ${tk.opacity}`
          );
          assert.equal(
            tk.visibility,
            'visible',
            `Tick ${i}: custom tooltip visibility must stay visible`
          );
          assert.ok(
            tk.tooltipText.includes('03小时45分') && tk.tooltipText.includes(expectedSeconds[i]),
            `Tick ${i}: expected live seconds ${expectedSeconds[i]} in "${tk.tooltipText}"`
          );
          assert.ok(
            tk.ariaLabel && tk.ariaLabel.includes(expectedSeconds[i]),
            `Tick ${i}: expected aria-label updated with ${expectedSeconds[i]}, got "${tk.ariaLabel}"`
          );
        }

        assert.equal(new Set(ticks.map((x) => x.tooltipText)).size, 4);
        assert.equal(new Set(ticks.map((x) => x.ariaLabel)).size, 4);

        await mouseMove(2, 2);
        await delay(240);
        const afterLeave = await evaluate(`(() => {
          const tip = window.__qbShadow.querySelector('[data-row-id="gemini-5h"] .dial-tooltip');
          return { opacity: parseFloat(getComputedStyle(tip).opacity) };
        })()`);
        assert.ok(
          afterLeave.opacity < 0.05,
          `Expected tooltip hidden on leave, got opacity=${afterLeave.opacity}`
        );
        t.diagnostic(
          JSON.stringify({
            pending: {
              hasTitleAfterStrip: pendingRes.hasTitle,
              descendantTitleCount: pendingRes.descendantTitleCount,
              hoverOpacity: pendingHover.opacity,
              tooltipText: pendingRes.tooltipText
            },
            activeTicks: ticks.map((tk) => ({
              step: tk.step,
              hasTitle: tk.hasTitle,
              descendantTitleCount: tk.descendantTitleCount,
              opacity: tk.opacity,
              visibility: tk.visibility,
              tooltipText: tk.tooltipText
            })),
            leaveOpacity: afterLeave.opacity
          })
        );
      }
    );
  }
);

test(
  'Issue659-2: headless Chromium E2E verifies compact right-pane quota row suppresses native title when custom ag-cp-q-tip is active and restores cleanly when toggled',
  { timeout: 60000 },
  async (t) => {
    const compactSrc = readRepoFile('src/renderer/compact-right-pane.js');

    const html = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8" />
<title>Issue 659 Compact Quota Tooltip</title>
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 1000px;
    height: 820px;
    background: #141417;
    color: #e4e4e7;
    font-family: system-ui, -apple-system, sans-serif;
  }
  [data-testid="overview-panel"] {
    width: 340px;
    height: 680px;
    margin: 60px 24px;
    padding: 12px;
    background: #1b1b20;
    border: 1px solid #2e2e36;
  }
</style>
</head>
<body data-fixture="ready">
  <div data-testid="overview-panel">
    <div class="flex flex-col overflow-y-auto divide-y divide-border"></div>
  </div>
  <script src="/compact-right-pane.js"></script>
</body>
</html>`;

    await withHeadlessChromium(
      t,
      {
        '/': { contentType: 'text/html; charset=utf-8', body: html },
        '/compact-right-pane.js': {
          contentType: 'application/javascript; charset=utf-8',
          body: compactSrc
        }
      },
      async ({ evaluate, mouseMove }) => {
        const phase1 = await evaluate(`(() => {
          const api = globalThis.__AGCompactRightPane;
          const ctrl = api.createCompactRightPaneController({ document, window });
          window.__cpCtrl = ctrl;
          window.__cpCtx = api.buildCompactContextModel({
            lang: 'zh-CN',
            theme: 'dark',
            sessionId: 'sess_issue659',
            latest: { actual: 96000, budget: 512000, model: 'Claude Sonnet 4.5' }
          });

          window.__makeQuotaModel = (withDetail, opts = {}) => ({
            lang: 'zh-CN',
            theme: 'dark',
            poolTheme: 'claude',
            isClaudePool: true,
            isUnauth: false,
            isError: false,
            isStale: false,
            accountDisplay: 'elvis@example.com',
            statusTone: 'normal',
            statusText: '已同步',
            windows: [
              {
                windowKey: 'weekly',
                label: 'Claude 周限额',
                poolTheme: 'claude',
                isClaudePool: true,
                hasData: true,
                remainingPct: 42,
                pctText: '42%',
                tone: 'warn',
                toneText: '',
                usageTier: 'used_50_60',
                resetText: Object.hasOwn(opts, 'resetText') ? opts.resetText : '周四 17:00 重置',
                weeklyPacingText: Object.hasOwn(opts, 'weeklyPacingText') ? opts.weeklyPacingText : '按当前速率将提前 1 天耗尽',
                forecast: withDetail
                  ? {
                      hasDetail: true,
                      kind: 'over_pace',
                      inlineText: '按本周期速度，约 2 天后用完',
                      tooltipText: '预计耗尽时间：周三 17:00',
                      detailTitle: '消耗预测',
                      detailSummary: '预计比重置早 24 小时耗尽',
                      detailRows: [
                        { label: '预计耗尽', value: '周三 17:00' },
                        { label: '周期重置', value: '周四 17:00' }
                      ]
                    }
                  : {
                      hasDetail: false,
                      kind: 'none',
                      inlineText: '',
                      tooltipText: Object.hasOwn(opts, 'fallbackTooltip') ? opts.fallbackTooltip : ''
                    }
              }
            ]
          });

          ctrl.render(window.__cpCtx, window.__makeQuotaModel(true), { force: true });
          const row = document.querySelector('[data-testid="ag-compact-quota-weekly"]');
          window.__weeklyRowRef = row;
          const tip = row.querySelector('[data-testid="ag-compact-quota-tip-weekly"]');
          const r = row.getBoundingClientRect();
          return {
            hasTip: Boolean(tip),
            tipRole: tip ? tip.getAttribute('role') : null,
            rowHasTitle: row.hasAttribute('title'),
            descendantTitleCount: row.querySelectorAll('[title]').length,
            ariaLabel: row.getAttribute('aria-label'),
            cx: r.left + r.width / 2,
            cy: r.top + r.height / 2
          };
        })()`);

        assert.equal(phase1.hasTip, true);
        assert.equal(phase1.tipRole, 'tooltip');
        assert.equal(
          phase1.rowHasTitle,
          false,
          'Row must not have native title when custom tip is active'
        );
        assert.equal(
          phase1.descendantTitleCount,
          0,
          'No descendant may have native title when custom tip is active'
        );
        assert.ok(phase1.ariaLabel && phase1.ariaLabel.includes('Claude 周限额'));

        await mouseMove(phase1.cx, phase1.cy);
        await delay(220);
        const hover1 = await evaluate(`(() => {
          const row = document.querySelector('[data-testid="ag-compact-quota-weekly"]');
          const tip = row.querySelector('[data-testid="ag-compact-quota-tip-weekly"]');
          const cs = getComputedStyle(tip);
          return {
            hovered: row.matches(':hover'),
            opacity: parseFloat(cs.opacity),
            visibility: cs.visibility,
            rowHasTitle: row.hasAttribute('title'),
            descendantTitleCount: row.querySelectorAll('[title]').length
          };
        })()`);
        assert.equal(hover1.hovered, true);
        assert.ok(
          hover1.opacity > 0.9,
          `Expected custom quota tip visible on hover, got opacity=${hover1.opacity}`
        );
        assert.equal(hover1.visibility, 'visible');
        assert.equal(hover1.rowHasTitle, false);
        assert.equal(hover1.descendantTitleCount, 0);

        const phase2 = await evaluate(`(() => {
          window.__cpCtrl.render(window.__cpCtx, window.__makeQuotaModel(false), { force: true });
          const row = document.querySelector('[data-testid="ag-compact-quota-weekly"]');
          const lbl = row.querySelector('.ag-cp-q-lbl');
          const sub = row.querySelector('.ag-cp-q-sub-text');
          const pw = row.querySelector('[data-testid="ag-compact-quota-pacing-weekly"]');
          const tip = row.querySelector('[data-testid="ag-compact-quota-tip-weekly"]');
          return {
            sameRowNode: row === window.__weeklyRowRef,
            tipExists: Boolean(tip),
            rowTitle: row.getAttribute('title'),
            lblTitle: lbl.getAttribute('title'),
            subTitle: sub.getAttribute('title'),
            pwTitle: pw.getAttribute('title')
          };
        })()`);

        assert.equal(phase2.sameRowNode, true, 'Quota row should be patched in-place');
        assert.equal(
          phase2.tipExists,
          false,
          'Custom tip must unmount when forecast.hasDetail is false'
        );
        assert.ok(
          phase2.rowTitle &&
            phase2.rowTitle.includes('Claude 周限额') &&
            phase2.rowTitle.includes('周四 17:00 重置'),
          `Expected restored row title, got "${phase2.rowTitle}"`
        );
        assert.equal(phase2.lblTitle, 'Claude 周限额');
        assert.equal(phase2.subTitle, '周四 17:00 重置');
        assert.equal(phase2.pwTitle, '按当前速率将提前 1 天耗尽');

        const phase3 = await evaluate(`(() => {
          window.__cpCtrl.render(window.__cpCtx, window.__makeQuotaModel(true), { force: true });
          const row = document.querySelector('[data-testid="ag-compact-quota-weekly"]');
          const tip = row.querySelector('[data-testid="ag-compact-quota-tip-weekly"]');
          return {
            sameRowNode: row === window.__weeklyRowRef,
            tipExists: Boolean(tip),
            tipRole: tip ? tip.getAttribute('role') : null,
            rowHasTitle: row.hasAttribute('title'),
            descendantTitleCount: row.querySelectorAll('[title]').length
          };
        })()`);

        assert.equal(phase3.sameRowNode, true);
        assert.equal(phase3.tipExists, true);
        assert.equal(phase3.tipRole, 'tooltip');
        assert.equal(
          phase3.rowHasTitle,
          false,
          'Row title must be stripped again when custom tip returns'
        );
        assert.equal(
          phase3.descendantTitleCount,
          0,
          'All descendant titles (lbl, subTxtSpan, pwEl) must be stripped again when custom tip returns'
        );

        const phase4 = await evaluate(`(() => {
          window.__cpCtrl.render(
            window.__cpCtx,
            window.__makeQuotaModel(false, { resetText: '', weeklyPacingText: '', fallbackTooltip: '' }),
            { force: true }
          );
          const row = document.querySelector('[data-testid="ag-compact-quota-weekly"]');
          const sub = row.querySelector('.ag-cp-q-sub-text');
          window.__cpCtrl.dispose();
          return {
            rowHasTitle: row.hasAttribute('title'),
            subHasTitle: sub.hasAttribute('title')
          };
        })()`);

        assert.equal(
          phase4.rowHasTitle,
          false,
          'Empty fallback title must remove attribute instead of title=""'
        );
        assert.equal(
          phase4.subHasTitle,
          false,
          'Empty subText must remove title attribute instead of title=""'
        );
        t.diagnostic(
          JSON.stringify({
            hasDetailTrue: {
              rowHasTitle: phase1.rowHasTitle,
              descendantTitleCount: phase1.descendantTitleCount,
              hoverOpacity: hover1.opacity,
              tipRole: phase1.tipRole
            },
            hasDetailFalse: {
              sameRowNode: phase2.sameRowNode,
              tipExists: phase2.tipExists,
              rowTitleRestored: Boolean(phase2.rowTitle),
              lblTitleRestored: Boolean(phase2.lblTitle),
              subTitleRestored: Boolean(phase2.subTitle),
              pwTitleRestored: Boolean(phase2.pwTitle)
            },
            hasDetailRestoredTrue: {
              sameRowNode: phase3.sameRowNode,
              tipExists: phase3.tipExists,
              rowHasTitle: phase3.rowHasTitle,
              descendantTitleCount: phase3.descendantTitleCount
            },
            emptyFallback: phase4
          })
        );
      }
    );
  }
);
