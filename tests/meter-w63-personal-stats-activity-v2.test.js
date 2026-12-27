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
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const activityMod = require(path.join(ROOT, 'src', 'renderer', 'activity-dashboard.js'));
const { findBrowserExecutable, CdpClient } = require(
  path.join(ROOT, 'tests', 'host-settings-browser-fixture.js')
);

const readRepoFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function buildFixtureLedger() {
  const mkTs = (ymd, hour, min) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d, hour, min, 0).getTime();
  };

  const dailyMap = {};
  const dailyModelMap = {};
  const dates = [
    '2026-12-02', '2026-12-03', '2026-12-04',
    '2026-12-08', '2026-12-09', '2026-12-10',
    '2026-12-15', '2026-12-16', '2026-12-17',
    '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'
  ];
  for (let i = 0; i < dates.length; i += 1) {
    const dk = dates[i];
    const mult = i + 1;
    const input = 40000 * mult;
    const cache = 260000 * mult;
    const cacheWrite = 10000 * mult;
    const output = 18000 * mult;
    const total = input + cache + cacheWrite + output;
    dailyMap[dk] = {
      total,
      tokens: total,
      input,
      cacheWrite,
      cache,
      output,
      calls: 4 + (i % 5),
      steps: 4 + (i % 5),
      sessions: i >= 9 ? 2 : 1,
      costUSD: Number((0.45 * mult).toFixed(4))
    };
    dailyModelMap[dk] = {
      'gemini-4-neon-s': {
        input: Math.round(input * 0.65),
        cacheWrite: Math.round(cacheWrite * 0.65),
        cache: Math.round(cache * 0.7),
        output: Math.round(output * 0.65),
        total: Math.round(total * 0.68),
        calls: 3
      },
      'gemini-4-hydrogen': {
        input: Math.round(input * 0.35),
        cacheWrite: Math.round(cacheWrite * 0.35),
        cache: Math.round(cache * 0.3),
        output: Math.round(output * 0.35),
        total: Math.round(total * 0.32),
        calls: 2
      }
    };
  }

  const sessions = [
    {
      cascadeId: 'sess-alpha-1',
      sessionId: 'sess-alpha-1',
      title: 'Activity 2.0 Architecture',
      date: '2026-12-27',
      dayKeys: ['2026-12-26', '2026-12-27'],
      createdAt: mkTs('2026-12-27', 22, 0),
      updatedAt: mkTs('2026-12-27', 22, 42),
      durationMs: 42 * 60 * 1000,
      workspaceTag: 'antigravity-context-viewer',
      project: 'antigravity-context-viewer',
      modelLabel: 'gemini-4-neon-s',
      source: 'desktop',
      surface: 'desktop',
      agentRole: 'main',
      subagentCount: 3,
      subagentCalls: 3,
      accountScopeKey: 'alice@team.dev',
      accountScopeKeys: ['alice@team.dev'],
      totalTokens: 2800000,
      inputTokens: 320000,
      cacheWriteTokens: 80000,
      cacheReadTokens: 2200000,
      outputTokens: 200000,
      costUSD: 4.82,
      callCount: 12,
      toolNames: ['invoke_subagent', 'run_workflow', 'browser_navigate', 'mcp_agy_search'],
      skillNames: ['design-taste-frontend'],
      commandPrograms: ['node', 'git']
    },
    {
      cascadeId: 'sess-alpha-2',
      sessionId: 'sess-alpha-2',
      title: 'Swarm Verification',
      date: '2026-12-25',
      dayKeys: ['2026-12-25'],
      createdAt: mkTs('2026-12-25', 23, 5),
      updatedAt: mkTs('2026-12-25', 23, 35),
      durationMs: 30 * 60 * 1000,
      workspaceTag: 'antigravity-context-viewer',
      project: 'antigravity-context-viewer',
      modelLabel: 'gemini-4-hydrogen',
      source: 'cli',
      surface: 'cli',
      agentRole: 'main',
      subagentCount: 2,
      subagentCalls: 2,
      accountScopeKey: 'alice@team.dev',
      accountScopeKeys: ['alice@team.dev'],
      totalTokens: 1600000,
      inputTokens: 200000,
      cacheWriteTokens: 50000,
      cacheReadTokens: 1250000,
      outputTokens: 100000,
      costUSD: 1.95,
      callCount: 8,
      toolNames: ['swarm', 'rehydrate_after_compact', 'mcp_t3_delegate'],
      skillNames: [],
      commandPrograms: ['npm']
    },
    {
      cascadeId: 'sess-beta-1',
      sessionId: 'sess-beta-1',
      title: 'IDE Extension Refactor',
      date: '2026-12-23',
      dayKeys: ['2026-12-22', '2026-12-23'],
      createdAt: mkTs('2026-12-23', 0, 10),
      updatedAt: mkTs('2026-12-23', 0, 28),
      durationMs: 18 * 60 * 1000,
      workspaceTag: 'vscode-bridge',
      project: 'vscode-bridge',
      modelLabel: 'gemini-4-neon-s',
      source: 'ide',
      surface: 'ide',
      agentRole: 'main',
      subagentCount: 1,
      subagentCalls: 1,
      accountScopeKey: 'bob@team.dev',
      accountScopeKeys: ['bob@team.dev'],
      totalTokens: 1200000,
      inputTokens: 180000,
      cacheWriteTokens: 40000,
      cacheReadTokens: 900000,
      outputTokens: 80000,
      costUSD: 2.1,
      callCount: 6,
      toolNames: ['playwright_screenshot'],
      skillNames: [],
      commandPrograms: ['code']
    },
    {
      cascadeId: 'sess-beta-proxy',
      sessionId: 'sess-beta-proxy',
      title: 'Custom Proxy Bench',
      date: '2026-12-16',
      dayKeys: ['2026-12-16'],
      createdAt: mkTs('2026-12-16', 14, 0),
      updatedAt: mkTs('2026-12-16', 14, 15),
      durationMs: 15 * 60 * 1000,
      workspaceTag: 'proxy-lab',
      project: 'proxy-lab',
      modelLabel: 'gpt-5.4',
      source: 'desktop',
      surface: 'proxy',
      externalModel: true,
      agentRole: 'main',
      subagentCount: 0,
      subagentCalls: 0,
      accountScopeKey: 'external',
      accountScopeKeys: ['external'],
      totalTokens: 700000,
      inputTokens: 150000,
      cacheWriteTokens: 20000,
      cacheReadTokens: 470000,
      outputTokens: 60000,
      costUSD: 1.4,
      callCount: 4,
      toolNames: [],
      skillNames: [],
      commandPrograms: []
    },
    {
      cascadeId: 'sess-sub-1',
      sessionId: 'sess-sub-1',
      parentCascadeId: 'sess-alpha-1',
      title: 'Child Audit Worker',
      date: '2026-12-27',
      dayKeys: ['2026-12-27'],
      createdAt: mkTs('2026-12-27', 22, 18),
      updatedAt: mkTs('2026-12-27', 22, 24),
      durationMs: 6 * 60 * 1000,
      workspaceTag: 'antigravity-context-viewer',
      project: 'antigravity-context-viewer',
      modelLabel: 'gemini-4-neon-s',
      source: 'desktop',
      surface: 'desktop',
      agentRole: 'subagent',
      accountScopeKey: 'alice@team.dev',
      accountScopeKeys: ['alice@team.dev'],
      totalTokens: 420000,
      inputTokens: 60000,
      cacheWriteTokens: 10000,
      cacheReadTokens: 310000,
      outputTokens: 40000,
      costUSD: 0.72,
      callCount: 3,
      toolNames: ['invoke_subagent'],
      skillNames: [],
      commandPrograms: []
    }
  ];

  const recentRequestLogs = [
    {
      cascadeId: 'sess-alpha-1',
      date: '2026-12-27',
      timestamp: mkTs('2026-12-27', 22, 10),
      source: 'desktop',
      agentRole: 'main',
      modelLabel: 'gemini-4-neon-s',
      accountScopeKey: 'alice@team.dev',
      inputTokens: 80000,
      cacheCreationInputTokens: 20000,
      cacheReadTokens: 500000,
      outputTokens: 45000,
      totalTokens: 645000,
      costUSD: 1.05,
      tps: 96.4
    },
    {
      cascadeId: 'sess-alpha-1',
      date: '2026-12-27',
      timestamp: mkTs('2026-12-27', 22, 12),
      source: 'desktop',
      agentRole: 'main',
      modelLabel: 'gemini-4-neon-s',
      accountScopeKey: 'alice@team.dev',
      inputTokens: 30000,
      cacheCreationInputTokens: 5000,
      cacheReadTokens: 620000,
      outputTokens: 50000,
      totalTokens: 705000,
      costUSD: 0.98,
      tps: 102.2
    },
    {
      cascadeId: 'sess-alpha-1',
      date: '2026-12-27',
      timestamp: mkTs('2026-12-27', 22, 26),
      source: 'desktop',
      agentRole: 'subagent',
      subagentType: 'research',
      modelLabel: 'gemini-4-neon-s',
      accountScopeKey: 'alice@team.dev',
      inputTokens: 210000,
      cacheCreationInputTokens: 55000,
      cacheReadTokens: 120000,
      outputTokens: 40000,
      totalTokens: 425000,
      costUSD: 1.45,
      tps: 88.0
    },
    {
      cascadeId: 'sess-alpha-2',
      date: '2026-12-25',
      timestamp: mkTs('2026-12-25', 23, 15),
      source: 'cli',
      agentRole: 'main',
      modelLabel: 'gemini-4-hydrogen',
      accountScopeKey: 'alice@team.dev',
      inputTokens: 90000,
      cacheCreationInputTokens: 20000,
      cacheReadTokens: 480000,
      outputTokens: 42000,
      totalTokens: 632000,
      costUSD: 0.72,
      tps: 112.5
    },
    {
      cascadeId: 'sess-alpha-2',
      date: '2026-12-25',
      timestamp: mkTs('2026-12-25', 23, 17),
      source: 'cli',
      agentRole: 'main',
      modelLabel: 'gemini-4-hydrogen',
      accountScopeKey: 'alice@team.dev',
      inputTokens: 25000,
      cacheCreationInputTokens: 10000,
      cacheReadTokens: 520000,
      outputTokens: 38000,
      totalTokens: 593000,
      costUSD: 0.65,
      tps: 118.0
    },
    {
      cascadeId: 'sess-beta-1',
      date: '2026-12-23',
      timestamp: mkTs('2026-12-23', 0, 15),
      source: 'ide',
      agentRole: 'main',
      modelLabel: 'gemini-4-neon-s',
      accountScopeKey: 'bob@team.dev',
      inputTokens: 120000,
      cacheCreationInputTokens: 25000,
      cacheReadTokens: 640000,
      outputTokens: 60000,
      totalTokens: 845000,
      costUSD: 1.32,
      tps: 94.0
    },
    {
      cascadeId: 'sess-beta-proxy',
      date: '2026-12-16',
      timestamp: mkTs('2026-12-16', 14, 10),
      source: 'desktop',
      externalModel: true,
      agentRole: 'main',
      modelLabel: 'gpt-5.4',
      accountScopeKey: 'external',
      inputTokens: 150000,
      cacheCreationInputTokens: 20000,
      cacheReadTokens: 470000,
      outputTokens: 60000,
      totalTokens: 700000,
      costUSD: 1.4,
      tps: 76.0
    }
  ];

  return {
    todayStr: '2026-12-27',
    firstUseDate: '2026-12-02',
    allDailyMap: dailyMap,
    dailyModelMap,
    modelMetaByKey: {
      'gemini-4-neon-s': { displayName: 'Gemini 4 Neon S' },
      'gemini-4-hydrogen': { displayName: 'Gemini 4 Hydrogen' }
    },
    account: { name: 'Alice', email: 'alice@team.dev', accountScopeKey: 'alice@team.dev', isActive: true },
    accounts: [
      { name: 'Alice', email: 'alice@team.dev', accountScopeKey: 'alice@team.dev', isActive: true },
      { name: 'Bob', email: 'bob@team.dev', accountScopeKey: 'bob@team.dev', isActive: false }
    ],
    accountScopeKeys: ['alice@team.dev', 'bob@team.dev', 'external'],
    sessions,
    recentRequestLogs,
    speedRecords: [],
    topProjects: [{ name: 'antigravity-context-viewer', count: 3, tokens: 4820000 }],
    summary: {
      totalTokens: Object.values(dailyMap).reduce((s, x) => s + x.total, 0),
      sessionCount: sessions.length,
      avgTps: 98.2,
      maxLatencyMs: 42 * 60 * 1000
    }
  };
}

function buildW63Routes() {
  const colorsSrc = readRepoFile('src/renderer/colors.js');
  const anchorIdx = colorsSrc.indexOf('\nconst HOST_PRIMARY_ACCENT_VARS =');
  assert.ok(anchorIdx > 0, 'Expected HOST_PRIMARY_ACCENT_VARS anchor in colors.js');
  const colorsPrefix = colorsSrc.slice(0, anchorIdx);

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Activity 2.0 Verification</title>
<style>
  html, body {
    margin: 0;
    padding: 0;
    min-height: 100vh;
    background: var(--ag-host-bg, #121318);
    color: var(--ag-host-fg, #f4f4f6);
    font-family: system-ui, -apple-system, sans-serif;
  }
  #w63-stage {
    max-width: 1020px;
    margin: 24px auto;
    padding: 0 20px;
  }
</style>
</head>
<body>
<div id="ag-context-meter"></div>
<div id="w63-stage"></div>
<script src="/colors-subset.js"></script>
<script src="/activity-dashboard.js"></script>
<script>
  const meterHost = document.getElementById('ag-context-meter');
  const colorsApi = window.__W63_COLORS_FACTORY__(
    meterHost,
    () => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark')
  );
  window.__W63_APPLY_THEME = (presetName) => {
    const map = {
      RESET_DARK: { hostBg: '#121318', hostFg: '#f4f4f6', isLight: false, panelBg: '', accent: '#7c5ce6' },
      LIGHT: { hostBg: '#ffffff', hostFg: '#18181b', isLight: true, panelBg: '', accent: '#2563eb' },
      A: { hostBg: '#0f1117', hostFg: '#f4f4f6', isLight: false, panelBg: '#f5f6f8', accent: '#6d28d9' },
      B: { hostBg: '#f8fafc', hostFg: '#0f172a', isLight: true, panelBg: '#14161f', accent: '#38bdf8' }
    };
    const cfg = map[presetName] || map.RESET_DARK;
    document.documentElement.setAttribute('data-theme', cfg.isLight ? 'light' : 'dark');
    document.documentElement.classList.toggle('dark', !cfg.isLight);
    document.body.style.backgroundColor = cfg.hostBg;
    document.body.style.color = cfg.hostFg;
    colorsApi.customColors.panelBg = cfg.panelBg || '';
    const tokens = colorsApi._computeHostThemeSurfaceTokensUncached({
      rawHostBg: cfg.hostBg,
      customPanelBg: cfg.panelBg || '',
      effectiveBg: cfg.panelBg || cfg.hostBg,
      fgInput: cfg.hostFg,
      cardInput: '',
      borderInput: '',
      seedBgMatchesRaw: true,
      hasSeedPanelSurface: false
    });
    const tone = cfg.panelBg ? (cfg.panelBg === '#f5f6f8' ? 'light' : 'dark') : (cfg.isLight ? 'light' : 'dark');
    const accentTokens = colorsApi.computeAccentContrastTokens(cfg.accent, tone, {
      bg: cfg.panelBg || tokens.rawHostBg,
      fg: tokens.fg,
      card: tokens.card,
      surface: tokens.surface,
      elevated: tokens.elevated,
      popoverBg: tokens.popoverBg,
      rowBg: tokens.rowBg
    });
    const vars = {
      '--ag-host-bg': tokens.rawHostBg,
      '--ag-host-theme-bg': tokens.themedBg,
      '--ag-host-fg': tokens.fg,
      '--ag-host-fg-secondary': tokens.secondary,
      '--ag-host-fg-muted': tokens.muted,
      '--ag-host-placeholder': tokens.placeholder,
      '--ag-host-card': tokens.card,
      '--ag-panel-card': tokens.panelCard,
      '--ag-host-surface': tokens.surface,
      '--ag-panel-surface': tokens.panelSurface,
      '--ag-host-surface-inset': tokens.inset,
      '--ag-panel-inset': tokens.panelInset,
      '--ag-host-surface-elevated': tokens.elevated,
      '--ag-panel-elevated': tokens.panelElevated,
      '--ag-panel-popover-bg': tokens.popoverBg,
      '--ag-panel-popover-fg': cfg.panelBg ? tokens.fg : '',
      '--ag-panel-popover-fg-secondary': cfg.panelBg ? tokens.secondary : '',
      '--ag-panel-popover-fg-muted': cfg.panelBg ? tokens.muted : '',
      '--ag-panel-row-bg': tokens.rowBg,
      '--ag-host-border': tokens.border,
      '--ag-host-control-border': tokens.controlBorder,
      '--ag-host-accent': accentTokens.accent,
      '--ag-host-accent-fg': accentTokens.fg,
      '--ag-host-accent-border': accentTokens.border,
      '--ag-host-accent-text': accentTokens.text,
      '--ag-host-accent-soft-bg': accentTokens.softBg,
      '--ag-host-accent-on-soft': accentTokens.onSoft
    };
    for (const [k, v] of Object.entries(vars)) {
      if (v) {
        document.documentElement.style.setProperty(k, v);
        meterHost.style.setProperty(k, v);
      } else {
        document.documentElement.style.removeProperty(k);
        meterHost.style.removeProperty(k);
      }
    }
    window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change', { detail: { presetName } }));
  };
  window.__W63_READY = true;
</script>
</body>
</html>`;

  const subsetScript = `
    window.__W63_COLORS_FACTORY__ = function(host, resolveTheme) {
      ${colorsPrefix}
      return {
        customColors,
        _computeHostThemeSurfaceTokensUncached,
        computeAccentContrastTokens
      };
    };
  `;

  return {
    '/': { contentType: 'text/html; charset=utf-8', body: html },
    '/colors-subset.js': { contentType: 'application/javascript; charset=utf-8', body: subsetScript },
    '/activity-dashboard.js': {
      contentType: 'application/javascript; charset=utf-8',
      body: readRepoFile('src/renderer/activity-dashboard.js')
    }
  };
}

const KEY_DEFS = {
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }
};

async function pressKey(cdp, keyName) {
  const def = KEY_DEFS[keyName];
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 0, ...def });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 0, ...def });
}

test('W63-0: Activity 2.0 files maintain zero ordinary comments and Object.hasOwn hygiene', () => {
  const w56Src = readRepoFile('tests/meter-w56-trace-requests-collab-collapse.test.js');
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();
  for (const rel of [
    'src/renderer/activity-dashboard.js',
    'tests/meter-w63-personal-stats-activity-v2.test.js'
  ]) {
    const code = readRepoFile(rel);
    const hits = scanFn(code);
    assert.deepEqual(hits, [], `Unexpected ordinary comments in ${rel}: ${JSON.stringify(hits.slice(0, 5))}`);
    assert.equal(/\bObject\.prototype\.hasOwnProperty\.call\b/.test(code), false, `Legacy hasOwnProperty in ${rel}`);
  }
});

test('W63-1: Activity 2.0 aggregation verifies streaks, subagents, warm cache vs cold resend, surfaces, Gemini 4 Neon S, 6 workflows, and midnight peak 24h rhythm', () => {
  const ledger = buildFixtureLedger();
  const snapAll = activityMod.computeActivityV2Snapshot(ledger, {
    lang: 'en',
    windowKey: '30D',
    metric: 'tokens',
    accountScope: 'all',
    todayStr: '2026-12-27'
  });

  assert.equal(snapAll.kpis.activeDays, 15);
  assert.equal(snapAll.kpis.currentStreakDays, 6);
  assert.equal(snapAll.kpis.bestStreakDays, 6);
  assert.ok(snapAll.kpis.tolerantWeeks >= 4, `Expected >=4 tolerant weeks (3+d/wk), got ${snapAll.kpis.tolerantWeeks}`);
  assert.equal(snapAll.kpis.mainSessions, 4);
  assert.equal(snapAll.kpis.subagents, 7);
  assert.ok(snapAll.kpis.apiValueUSD > 0);
  assert.ok(snapAll.kpis.cacheSavedUSD > 0);
  assert.equal(snapAll.kpis.warmCacheMeasured, true);
  assert.equal(snapAll.kpis.warmCacheHits, 2);
  assert.equal(snapAll.kpis.coldStartCalls, 1);
  assert.ok(snapAll.kpis.warmCacheRatePct > 50);
  assert.ok(snapAll.kpis.coldResendLossPct > 0);

  const surfaceKeys = snapAll.breakdowns.surfaces.map((x) => x.key).sort();
  assert.deepEqual(surfaceKeys, ['cli', 'desktop', 'ide', 'proxy']);
  assert.equal(snapAll.breakdowns.models[0].label, 'Gemini 4 Neon S');
  const wfMap = Object.fromEntries(snapAll.breakdowns.workflows.map((x) => [x.key, x.sessions]));
  assert.ok(wfMap.subagents >= 3);
  assert.ok(wfMap.workflows >= 1);
  assert.ok(wfMap.browser >= 2);
  assert.ok(wfMap.mcp >= 2);
  assert.ok(wfMap.swarm >= 1);
  assert.ok(wfMap.rehydrate >= 1);

  assert.equal(snapAll.rhythm.peak3h.hasPeak, true);
  assert.equal(snapAll.rhythm.peak3h.startHour, 22);
  assert.equal(snapAll.rhythm.peak3h.endHour, 1);
  assert.equal(snapAll.rhythm.topWorkspace, 'antigravity-context-viewer');
  assert.equal(snapAll.rhythm.longestRunLabel, '42m');
  assert.ok(snapAll.rhythm.avgTps > 80);

  const snapAlice = activityMod.computeActivityV2Snapshot(ledger, {
    lang: 'en',
    windowKey: '30D',
    metric: 'tokens',
    accountScope: 'alice@team.dev',
    todayStr: '2026-12-27'
  });
  assert.equal(snapAlice.kpis.mainSessions, 2);
  assert.equal(snapAlice.breakdowns.surfaces.some((x) => x.key === 'ide'), false);

  const plainPublic = activityMod.buildSharePlainText(snapAll, { hideHandleProject: false });
  const plainPrivate = activityMod.buildSharePlainText(snapAll, { hideHandleProject: true });
  assert.ok(plainPublic.includes('alice@team.dev'));
  assert.ok(plainPublic.includes('antigravity-context-viewer'));
  assert.equal(plainPrivate.includes('alice@team.dev'), false);
  assert.equal(plainPrivate.includes('antigravity-context-viewer'), false);

  const zhCopy = activityMod.ACTIVITY_V2_I18N['zh-CN'];
  const twCopy = activityMod.ACTIVITY_V2_I18N['zh-TW'];
  const enCopy = activityMod.ACTIVITY_V2_I18N.en;
  assert.equal(zhCopy.shareBtn, '分享');
  assert.equal(twCopy.shareBtn, '分享');
  assert.equal(enCopy.shareBtn, 'Share');
  assert.equal(zhCopy.shareTitle, '分享');
  assert.equal(twCopy.shareTitle, '分享');
  assert.equal(enCopy.shareTitle, 'Share');

  const bannedCopyRe = /战报|戰報|battle\s*report|连胜|連勝|沉浸|主打|最高产|最高產|律动|律動|总账|總帳/i;
  for (const [langCode, dict] of Object.entries(activityMod.ACTIVITY_V2_I18N)) {
    for (const [k, v] of Object.entries(dict)) {
      assert.equal(bannedCopyRe.test(String(v)), false, `Unrestrained marketing copy in ${langCode}.${k}: ${v}`);
    }
  }
  const localesDir = path.join(ROOT, 'src', 'renderer', 'locales');
  const localeFiles = fs.readdirSync(localesDir).filter((f) => f.endsWith('.json')).sort();
  assert.equal(localeFiles.length, 29);
  for (const lf of localeFiles) {
    const bundle = JSON.parse(fs.readFileSync(path.join(localesDir, lf), 'utf8'));
    assert.ok(typeof bundle['activityV2.shareBtn'] === 'string' && bundle['activityV2.shareBtn'].trim().length > 0, `Missing shareBtn in ${lf}`);
    assert.ok(typeof bundle['activityV2.shareTitle'] === 'string' && bundle['activityV2.shareTitle'].trim().length > 0, `Missing shareTitle in ${lf}`);
    assert.equal(bundle['activityV2.shareTitle'], bundle['activityV2.shareBtn'], `Expected concise shareTitle matching shareBtn in ${lf}`);
    for (const [k, v] of Object.entries(bundle)) {
      if (!k.startsWith('activityV2.')) continue;
      assert.equal(bannedCopyRe.test(String(v)), false, `Banned copy in ${lf}:${k}=${v}`);
    }
  }
});

test(
  'W63-2: Headless Chromium E2E verifies window/metric switch, brush range filter, cross-row reverse filtering, Build Rhythm, multi-account toggle, 4 finishes PNG pixel output & privacy toggle, 4-polarity >= 4.5:1 contrast, lite mode, and keyboard Esc focus return',
  { timeout: 90000 },
  async (t) => {
    const browserInfo = findBrowserExecutable();
    const browserExe = typeof browserInfo === 'string' ? browserInfo : browserInfo?.path;
    if (!browserExe) {
      t.skip('No local Chromium/Edge binary found');
      return;
    }

    const routes = buildW63Routes();
    const server = http.createServer((req, res) => {
      const reqUrl = String(req.url || '/').split('?')[0];
      const item = routes[reqUrl];
      if (item) {
        res.writeHead(200, { 'Content-Type': item.contentType, Connection: 'close' });
        res.end(item.body);
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain', Connection: 'close' });
      res.end('not found');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w63-activity-v2-'));

    let proc = null;
    let cdp = null;
    try {
      proc = spawn(
        browserExe,
        [
          '--headless=new',
          '--remote-debugging-port=0',
          '--window-size=1600,1100',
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
        const timer = setTimeout(() => reject(new Error(`DevTools timeout: ${buf.slice(-300)}`)), 18000);
        timer.unref?.();
        proc.stderr.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
          if (m) {
            clearTimeout(timer);
            resolve(Number(m[1]));
          }
        });
        proc.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`Browser exited ${code}: ${buf.slice(-300)}`));
        });
      });

      let wsUrl = '';
      for (let i = 0; i < 40; i += 1) {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const target = list.find((x) => x.type === 'page' && String(x.url || '').includes(`127.0.0.1:${port}`));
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
        width: 1600,
        height: 1100,
        deviceScaleFactor: 2,
        mobile: false
      });

      for (let i = 0; i < 80; i += 1) {
        if (await cdp.evaluate('Boolean(window.__W63_READY)')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(await cdp.evaluate('Boolean(window.__W63_READY)'), true);

      const fixtureJson = JSON.stringify(buildFixtureLedger());
      const bootRes = await cdp.evaluate(`(() => {
        window.__W63_APPLY_THEME('RESET_DARK');
        const ledger = ${fixtureJson};
        const stage = document.getElementById('w63-stage');
        window.__W63_CTRL = window.AGActivityDashboard.createActivityDashboardController(stage, {
          document,
          window,
          ledger,
          lang: 'en',
          todayStr: '2026-12-27'
        });
        const root = document.getElementById('ag-activity-v2-root');
        return {
          wsOwned: root.getAttribute('data-ag-ws-owned'),
          meterUi: root.getAttribute('data-ag-meter-ui'),
          chartType: root.querySelector('[data-ag-act-chart]').getAttribute('data-ag-act-chart'),
          hmCols: root.querySelectorAll('.ag-act-hm-col').length,
          peakText: root.querySelector('[data-ag-act-peak]').textContent,
          hourBars: root.querySelectorAll('.ag-act-hour-bar').length,
          peakHours: Array.from(root.querySelectorAll('.ag-act-hour-bar[data-peak="true"]')).map((n) => Number(n.getAttribute('data-hour'))),
          wdCount: root.querySelectorAll('.ag-act-wd-pill').length,
          rawSelects: document.querySelectorAll('select').length
        };
      })()`);

      assert.equal(bootRes.wsOwned, 'true');
      assert.equal(bootRes.meterUi, 'true');
      assert.equal(bootRes.chartType, 'heatmap');
      assert.ok(bootRes.hmCols >= 52);
      assert.match(bootRes.peakText, /22:00–01:00/);
      assert.equal(bootRes.hourBars, 24);
      assert.deepEqual(bootRes.peakHours, [0, 22, 23]);
      assert.equal(bootRes.wdCount, 7);
      assert.equal(bootRes.rawSelects, 0);

      const interactRes = await cdp.evaluate(`(() => {
        const root = document.getElementById('ag-activity-v2-root');
        root.querySelector('[data-act-window="30D"]').click();
        const barChartType = root.querySelector('[data-ag-act-chart]').getAttribute('data-ag-act-chart');
        const barCount = root.querySelectorAll('[data-act-bar="true"]').length;
        const fullDays = Number(root.querySelector('[data-act-kpi="activeDays"] .ag-act-kpi-val').textContent);

        const startBar = root.querySelector('[data-act-date="2026-12-22"]');
        const endBar = root.querySelector('[data-act-date="2026-12-27"]');
        startBar.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        endBar.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
        endBar.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        const brushedDays = Number(root.querySelector('[data-act-kpi="activeDays"] .ag-act-kpi-val').textContent);
        const rangeChip = root.querySelector('[data-ag-act-range-chip]')?.textContent || '';
        const dimmedBars = root.querySelectorAll('[data-act-bar="true"][data-dimmed="true"]').length;

        root.querySelector('[data-ag-act-clear-filters]').click();
        const clearedDays = Number(root.querySelector('[data-act-kpi="activeDays"] .ag-act-kpi-val').textContent);

        root.querySelector('[data-act-metric="value"]').click();
        const valueLabel = root.querySelector('[data-act-kpi="tokensValue"] .ag-act-kpi-lbl').textContent;
        const valueVal = root.querySelector('[data-act-kpi="tokensValue"] .ag-act-kpi-val').textContent;

        root.querySelector('[data-act-tab="models"]').click();
        const firstModelRow = root.querySelector('[data-act-row-dim="model"]');
        const firstModelKey = firstModelRow.getAttribute('data-act-row-key');
        firstModelRow.click();
        const modelCrossChip = root.querySelector('[data-ag-act-cross-chip]')?.textContent || '';
        const modelFilteredTokens = window.__W63_CTRL.getSnapshot().kpis.tokens;

        root.querySelector('[data-act-tab="workflows"]').click();
        const wfRows = Array.from(root.querySelectorAll('[data-act-row-dim="workflow"]')).map((n) => n.getAttribute('data-act-row-key'));
        root.querySelector('[data-act-row-dim="workflow"][data-act-row-key="subagents"]').click();
        const wfCrossChip = root.querySelector('[data-ag-act-cross-chip]')?.textContent || '';
        const wfSessions = window.__W63_CTRL.getSnapshot().kpis.mainSessions;

        root.querySelector('[data-ag-act-clear-filters]').click();
        root.querySelector('[data-ag-act-account-trigger]').click();
        const menuOwned = document.querySelector('[data-ag-act-account-menu]')?.getAttribute('data-ag-ws-owned');
        document.querySelector('[data-act-scope-val="alice@team.dev"]').click();
        const aliceSessions = window.__W63_CTRL.getSnapshot().kpis.mainSessions;
        root.querySelector('[data-ag-act-account-trigger]').click();
        document.querySelector('[data-act-scope-val="all"]').click();
        const allSessionsBack = window.__W63_CTRL.getSnapshot().kpis.mainSessions;

        return {
          barChartType,
          barCount,
          fullDays,
          brushedDays,
          rangeChip,
          dimmedBars,
          clearedDays,
          valueLabel,
          valueVal,
          firstModelKey,
          modelCrossChip,
          modelFilteredTokens,
          wfRows,
          wfCrossChip,
          wfSessions,
          menuOwned,
          aliceSessions,
          allSessionsBack
        };
      })()`);

      assert.equal(interactRes.barChartType, 'bars');
      assert.equal(interactRes.barCount, 30);
      assert.equal(interactRes.fullDays, 15);
      assert.equal(interactRes.brushedDays, 6);
      assert.match(interactRes.rangeChip, /2026-12-22.*2026-12-27/);
      assert.ok(interactRes.dimmedBars >= 20);
      assert.equal(interactRes.clearedDays, 15);
      assert.equal(interactRes.valueLabel, 'Est. API Value');
      assert.match(interactRes.valueVal, /^\$/);
      assert.equal(interactRes.firstModelKey, 'Gemini 4 Neon S');
      assert.match(interactRes.modelCrossChip, /Gemini 4 Neon S/);
      assert.ok(interactRes.modelFilteredTokens > 0);
      assert.deepEqual(interactRes.wfRows, ['subagents', 'workflows', 'browser', 'mcp', 'swarm', 'rehydrate']);
      assert.match(interactRes.wfCrossChip, /Subagents/);
      assert.ok(interactRes.wfSessions >= 1);
      assert.equal(interactRes.menuOwned, 'true');
      assert.equal(interactRes.aliceSessions, 2);
      assert.equal(interactRes.allSessionsBack, 4);

      const shareRes = await cdp.evaluate(`(() => {
        const shareBtn = document.querySelector('[data-ag-act-share="true"]');
        const shareBtnTextEn = shareBtn.textContent.trim();
        shareBtn.focus();
        shareBtn.click();
        const modal = document.getElementById('ag-activity-share-modal');
        const shareTitleTextEn = modal.querySelector('.ag-act-share-title').textContent.trim();
        const canvas = modal.querySelector('[data-ag-share-canvas="true"]');
        const sampleCanvas = () => {
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          const colors = new Set();
          let nonZero = 0;
          for (let i = 0; i < d.length; i += 64) {
            if (d[i + 3] > 0) nonZero += 1;
            colors.add(((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4));
          }
          const corner = [d[40 * 4], d[40 * 4 + 1], d[40 * 4 + 2]];
          const url = canvas.toDataURL('image/png');
          return {
            w: canvas.width,
            h: canvas.height,
            nonZero,
            uniqueBuckets: colors.size,
            corner,
            pngPrefix: url.slice(0, 22),
            pngLen: url.length
          };
        };

        const finishes = {};
        for (const fin of ['onyx', 'paper', 'phosphor', 'amber']) {
          modal.querySelector('[data-share-finish-opt="' + fin + '"]').click();
          finishes[fin] = sampleCanvas();
        }
        modal.querySelector('[data-share-format-opt="portrait"]').click();
        const portraitInfo = sampleCanvas();
        modal.querySelector('[data-share-format-opt="landscape"]').click();
        modal.querySelector('[data-share-headline-opt="saved"]').click();
        const savedInfo = sampleCanvas();

        const beforePrivacyUrl = canvas.toDataURL('image/png');
        modal.querySelector('[data-share-toggle="hideHandleProject"]').click();
        const afterPrivacyUrl = canvas.toDataURL('image/png');
        const privacyAttr = modal.querySelector('.ag-act-share-dialog').getAttribute('data-share-privacy');

        return {
          shareBtnTextEn,
          shareTitleTextEn,
          modalWsOwned: modal.getAttribute('data-ag-ws-owned'),
          modalMeterUi: modal.getAttribute('data-ag-meter-ui'),
          finishes,
          portraitInfo,
          savedInfo,
          privacyChangedPixels: beforePrivacyUrl !== afterPrivacyUrl,
          privacyAttr
        };
      })()`);

      assert.equal(shareRes.shareBtnTextEn, 'Share');
      assert.equal(shareRes.shareTitleTextEn, 'Share');
      assert.equal(shareRes.modalWsOwned, 'true');
      assert.equal(shareRes.modalMeterUi, 'true');
      for (const fin of ['onyx', 'paper', 'phosphor', 'amber']) {
        assert.equal(shareRes.finishes[fin].w, 1600);
        assert.equal(shareRes.finishes[fin].h, 900);
        assert.equal(shareRes.finishes[fin].pngPrefix, 'data:image/png;base64,');
        assert.ok(shareRes.finishes[fin].pngLen > 8000, `${fin} PNG should be richly rendered`);
        assert.ok(shareRes.finishes[fin].uniqueBuckets >= 12, `${fin} PNG must not be blank`);
      }
      assert.ok(shareRes.finishes.paper.corner[0] > 210 && shareRes.finishes.paper.corner[1] > 210, 'Paper finish must have bright paper surface');
      assert.ok(shareRes.finishes.onyx.corner[0] < 60, 'Onyx finish must have dark surface');
      assert.ok(shareRes.finishes.phosphor.corner[1] > shareRes.finishes.phosphor.corner[0], 'Phosphor finish must carry green tint');
      assert.ok(shareRes.finishes.amber.corner[0] > shareRes.finishes.amber.corner[2], 'Amber finish must carry warm tint');
      assert.equal(shareRes.portraitInfo.w, 1080);
      assert.equal(shareRes.portraitInfo.h, 1350);
      assert.equal(shareRes.privacyChangedPixels, true);
      assert.equal(shareRes.privacyAttr, 'true');

      for (const preset of ['RESET_DARK', 'LIGHT', 'A', 'B']) {
        const contrastAudit = await cdp.evaluate(`(() => {
          window.__W63_APPLY_THEME(${JSON.stringify(preset)});
          const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
          const rgb = (s) => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = s;
            ctx.fillRect(0, 0, 1, 1);
            return [...ctx.getImageData(0, 0, 1, 1).data];
          };
          const blend = (a, b) => b.map((v, i) => Math.round((a[i] * a[3]) / 255 + v * (1 - a[3] / 255)));
          const lum = (c) => c.slice(0, 3).map((x) => x / 255).reduce(
            (n, k, i) => n + [0.2126, 0.7152, 0.0722][i] * (k <= 0.04045 ? k / 12.92 : ((k + 0.055) / 1.055) ** 2.4),
            0.05
          );
          const selectors = [
            '.ag-act-title',
            '.ag-act-share-btn',
            '.ag-act-seg-btn',
            '.ag-act-seg-btn[aria-pressed="true"]',
            '.ag-act-scope-trigger',
            '.ag-act-kpi-lbl',
            '.ag-act-kpi-val',
            '.ag-act-kpi-sub',
            '.ag-act-delta',
            '.ag-act-moat-pill',
            '.ag-act-subcard-title',
            '.ag-act-subcard-meta',
            '.ag-act-rank-name',
            '.ag-act-rank-val',
            '.ag-act-wd-pill',
            '.ag-act-share-title',
            '.ag-act-share-close',
            '.ag-act-share-lbl',
            '.ag-act-share-opt-btn',
            '.ag-act-share-opt-btn[aria-pressed="true"]',
            '.ag-act-toggle-row',
            '.ag-act-share-primary',
            '.ag-act-share-secondary',
            '.ag-act-share-preview-meta'
          ];
          const ratios = {};
          for (const sel of selectors) {
            const e = document.querySelector(sel);
            if (!e || !e.getClientRects().length) continue;
            const chain = [];
            let el = e;
            while (el) {
              chain.push(el);
              el = el.parentElement;
            }
            let bg = [255, 255, 255];
            for (const anc of chain.reverse()) {
              bg = blend(rgb(getComputedStyle(anc).backgroundColor), bg);
            }
            const cs = getComputedStyle(e);
            const c = rgb(cs.color);
            c[3] *= Number(cs.opacity);
            const fg = blend(c, bg);
            const q = lum(fg) / lum(bg);
            ratios[sel] = Number(Math.max(q, 1 / q).toFixed(2));
          }
          return ratios;
        })()`);

        assert.ok(Object.keys(contrastAudit).length >= 20, `Expected >=20 sampled elements in ${preset}`);
        const failures = Object.entries(contrastAudit).filter(([, r]) => r < 4.5);
        assert.deepEqual(failures, [], `Contrast failures in ${preset}: ${JSON.stringify(failures)}`);
      }

      await cdp.evaluate(`document.documentElement.setAttribute('data-ag-lite-mode', 'true')`);
      await new Promise((r) => setTimeout(r, 160));
      const liteRes = await cdp.evaluate(`(() => {
        const backdrop = document.querySelector('.ag-act-share-backdrop');
        const btn = document.querySelector('.ag-act-share-btn');
        const primary = document.querySelector('.ag-act-share-primary');
        const toggle = document.querySelector('.ag-act-toggle-btn');
        const res = {
          backdropFilter: getComputedStyle(backdrop).backdropFilter,
          btnTransition: getComputedStyle(btn).transitionDuration,
          primaryTransition: getComputedStyle(primary).transitionDuration,
          toggleKnobTransition: getComputedStyle(toggle, '::after').transitionDuration,
          animations: document.getAnimations().length
        };
        document.documentElement.removeAttribute('data-ag-lite-mode');
        return res;
      })()`);
      assert.equal(liteRes.backdropFilter, 'none');
      assert.equal(liteRes.btnTransition, '0s');
      assert.equal(liteRes.primaryTransition, '0s');
      assert.equal(liteRes.toggleKnobTransition, '0s');
      assert.equal(liteRes.animations, 0);

      await pressKey(cdp, 'Tab');
      const tabFocus = await cdp.evaluate(`(() => {
        const el = document.activeElement;
        const cs = el ? getComputedStyle(el) : null;
        return {
          inDialog: Boolean(el?.closest?.('#ag-activity-share-modal')),
          outlineStyle: cs?.outlineStyle || 'none'
        };
      })()`);
      assert.equal(tabFocus.inDialog, true);
      assert.notEqual(tabFocus.outlineStyle, 'none');

      await pressKey(cdp, 'Escape');
      const afterEsc = await cdp.evaluate(`(() => ({
        modalGone: !document.getElementById('ag-activity-share-modal'),
        focusedIsShareBtn: document.activeElement?.getAttribute?.('data-ag-act-share') === 'true'
      }))()`);
      assert.equal(afterEsc.modalGone, true);
      assert.equal(afterEsc.focusedIsShareBtn, true);
    } finally {
      try { cdp?.close(); } catch { }
      try { proc?.kill(); } catch { }
      try { server.closeAllConnections?.(); } catch { }
      await new Promise((r) => server.close(r));
      try {
        fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch { }
    }
  }
);
