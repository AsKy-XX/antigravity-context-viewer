'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const activityMod = require(path.join(ROOT, 'src', 'renderer', 'activity-dashboard.js'));
const { pruneUnreferencedBackupSnapshots } = require(path.join(ROOT, 'lib', 'install.js'));

function extractFunctionSource(code, fnName) {
  const sig = `function ${fnName}(`;
  const start = code.indexOf(sig);
  assert.ok(start >= 0, `Missing function ${fnName}`);
  const parenStart = code.indexOf('(', start);
  let parenDepth = 0;
  let parenEnd = -1;
  for (let i = parenStart; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        parenEnd = i;
        break;
      }
    }
  }
  assert.ok(parenEnd >= 0, `Missing closing paren for ${fnName}`);
  const braceStart = code.indexOf('{', parenEnd);
  assert.ok(braceStart >= 0, `Missing body for ${fnName}`);
  let depth = 0;
  for (let i = braceStart; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return code.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function body for ${fnName}`);
}

function loadHoverQuotaHelpers(relPath) {
  const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const snippet = [
    extractFunctionSource(src, 'formatTurnHoverPp'),
    extractFunctionSource(src, 'formatTurnHoverDeltaPp'),
    extractFunctionSource(src, 'extractTurnQuotaWindowView'),
    'globalThis.__exported = { formatTurnHoverPp, formatTurnHoverDeltaPp, extractTurnQuotaWindowView };'
  ].join('\n\n');

  const dict = {
    'turnHover.missingSample': '缺样本',
    'turnHover.noLocalSnap': '无本地快照',
    'turnHover.stUnobserved': '未观测',
    'turnHover.stObserved': '观测',
    'turnHover.stConcurrent': '并发估算',
    'turnHover.stPendingSync': '等待同步',
    'turnHover.stResetCrossed': '已重置',
    'turnHover.stRebounded': '已回升',
    'turnHover.stAccountSwitched': '已切号',
    'turnHover.stMissingStart': '缺起点',
    'turnHover.stMissingEnd': '缺终点',
    'turnHover.stStale': '快照过期',
    'key.pill.est': '估算'
  };
  const ctx = vm.createContext({
    t: (key) => dict[key] || key
  });
  vm.runInContext(snippet, ctx);
  return { src, helpers: ctx.__exported };
}

test('Activity workflow tags do not misclassify regular subagent send_message as swarm', () => {
  const mkTs = (hour, min) => new Date(2026, 11, 27, hour, min, 0).getTime();
  const baseSession = {
    date: '2026-12-27',
    dayKeys: ['2026-12-27'],
    createdAt: mkTs(10, 0),
    updatedAt: mkTs(10, 10),
    durationMs: 600000,
    workspaceTag: 'demo',
    project: 'demo',
    modelLabel: 'gemini-4-neon-s',
    source: 'desktop',
    surface: 'desktop',
    agentRole: 'main',
    accountScopeKey: 'user@example.com',
    accountScopeKeys: ['user@example.com'],
    totalTokens: 100000,
    inputTokens: 20000,
    cacheWriteTokens: 5000,
    cacheReadTokens: 70000,
    outputTokens: 5000,
    costUSD: 0.2,
    callCount: 4,
    skillNames: [],
    commandPrograms: []
  };

  const ledger = {
    todayStr: '2026-12-27',
    firstUseDate: '2026-12-27',
    allDailyMap: {
      '2026-12-27': {
        total: 300000,
        tokens: 300000,
        input: 60000,
        cacheWrite: 15000,
        cache: 210000,
        output: 15000,
        calls: 12,
        steps: 12,
        sessions: 3,
        costUSD: 0.6
      }
    },
    account: {
      name: 'User',
      email: 'user@example.com',
      accountScopeKey: 'user@example.com',
      isActive: true
    },
    accounts: [
      {
        name: 'User',
        email: 'user@example.com',
        accountScopeKey: 'user@example.com',
        isActive: true
      }
    ],
    accountScopeKeys: ['user@example.com'],
    sessions: [
      {
        ...baseSession,
        cascadeId: 'sess-normal-subagent',
        sessionId: 'sess-normal-subagent',
        title: 'Normal subagent messaging',
        subagentCount: 2,
        subagentCalls: 2,
        toolNames: ['invoke_subagent', 'send_message', 'read_file']
      },
      {
        ...baseSession,
        cascadeId: 'sess-real-swarm',
        sessionId: 'sess-real-swarm',
        title: 'Real swarm session',
        subagentCount: 0,
        subagentCalls: 0,
        toolNames: ['swarm', 'send_message']
      },
      {
        ...baseSession,
        cascadeId: 'sess-teamwork',
        sessionId: 'sess-teamwork',
        title: 'Teamwork session',
        subagentCount: 0,
        subagentCalls: 0,
        toolNames: ['teamwork']
      }
    ],
    recentRequestLogs: []
  };

  const snap = activityMod.computeActivityV2Snapshot(ledger, {
    lang: 'zh-CN',
    windowKey: '7D',
    metric: 'tokens',
    accountScope: 'all',
    todayStr: '2026-12-27'
  });

  const wfMap = Object.fromEntries(snap.breakdowns.workflows.map((x) => [x.key, x.sessions]));
  assert.equal(wfMap.subagents, 1);
  assert.equal(wfMap.swarm, 2);
});

test('extractTurnQuotaWindowView renders reconciled_real, estimated, and sub-0.1% deltas in source and built bundle', () => {
  for (const relPath of ['src/renderer/main.js', 'lib/meter-renderer.js']) {
    const { src, helpers } = loadHoverQuotaHelpers(relPath);
    const { extractTurnQuotaWindowView } = helpers;

    const reconciled = extractTurnQuotaWindowView(
      {
        status: 'reconciled_real',
        deltaPp: 0.3,
        before: { remainingPct: 53.0 },
        after: { remainingPct: 52.8 }
      },
      '7D'
    );
    assert.equal(reconciled.statusText, '观测');
    assert.equal(reconciled.mainText, '-0.3%');
    assert.equal(reconciled.mainTone, 'cost');
    assert.equal(reconciled.deltaPp, 0.3);
    assert.equal(reconciled.snapText, '53% → 52.8%');

    const reconciledSmall = extractTurnQuotaWindowView(
      { status: 'reconciled_real', deltaPp: 0.04 },
      '7D'
    );
    assert.equal(reconciledSmall.statusText, '观测');
    assert.equal(reconciledSmall.mainText, '-0.04%');
    assert.equal(reconciledSmall.mainTone, 'cost');

    const reconciledTiny = extractTurnQuotaWindowView(
      { status: 'reconciled_real', deltaPp: 0.002 },
      '7D'
    );
    assert.equal(reconciledTiny.mainText, '<0.01%');
    assert.equal(reconciledTiny.mainTone, 'cost');

    const reconciledZero = extractTurnQuotaWindowView(
      { status: 'reconciled_real', deltaPp: 0 },
      '7D'
    );
    assert.equal(reconciledZero.mainText, '0%');
    assert.equal(reconciledZero.mainTone, 'zero');
    assert.equal(reconciledZero.deltaPp, 0);

    const estNormal = extractTurnQuotaWindowView(
      { status: 'estimated', deltaPp: 0.3, before: { remainingPct: 53 }, after: null },
      '7D'
    );
    assert.equal(estNormal.statusText, '估算');
    assert.equal(estNormal.mainText, '≈-0.3%');
    assert.equal(estNormal.mainTone, 'cost');
    assert.equal(estNormal.deltaPp, 0.3);
    assert.equal(estNormal.snapText, '53% → —');

    const estSmall = extractTurnQuotaWindowView({ status: 'estimated', deltaPp: 0.04 }, '7D');
    assert.equal(estSmall.statusText, '估算');
    assert.equal(estSmall.mainText, '≈-0.04%');
    assert.equal(estSmall.mainTone, 'cost');

    const estTiny = extractTurnQuotaWindowView({ status: 'estimated', deltaPp: 0.004 }, '7D');
    assert.equal(estTiny.mainText, '≈<0.01%');
    assert.equal(estTiny.mainTone, 'cost');

    const estZero = extractTurnQuotaWindowView({ status: 'estimated', deltaPp: 0 }, '7D');
    assert.equal(estZero.statusText, '估算');
    assert.equal(estZero.mainText, '≈0%');
    assert.equal(estZero.mainTone, 'zero');

    const estPending = extractTurnQuotaWindowView({ status: 'estimated', deltaPp: null }, '7D');
    assert.equal(estPending.statusText, '等待同步');
    assert.equal(estPending.mainText, '等待同步');
    assert.equal(estPending.mainTone, 'neutral');
    assert.equal(estPending.deltaPp, null);

    const concurrent = extractTurnQuotaWindowView(
      {
        status: 'concurrent_ambiguous',
        deltaPp: 0.3,
        before: { remainingPct: 53 },
        after: { remainingPct: 52.8 }
      },
      '7D'
    );
    assert.equal(concurrent.statusText, '并发估算');
    assert.equal(concurrent.mainText, '-0.3%');
    assert.equal(concurrent.mainTone, 'cost');

    const observedZero = extractTurnQuotaWindowView({ status: 'observed_zero', deltaPp: 0 }, '7D');
    assert.equal(observedZero.statusText, '观测');
    assert.equal(observedZero.mainText, '0%');
    assert.equal(observedZero.mainTone, 'zero');

    const resolveSrc = extractFunctionSource(src, 'resolveTurnTaskQuotaObservation');
    assert.match(
      resolveSrc,
      /w\.status\s*===\s*'concurrent_ambiguous'\s*&&\s*w\.deltaPp\s*!=\s*null/,
      `${relPath} should keep real concurrent_ambiguous snapshots instead of clobbering with estimates`
    );
  }
});

test('pruneUnreferencedBackupSnapshots preserves manifest-referenced snapshots and top-level backups while capping unreferenced snapshots to 5', () => {
  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-prune-unreferenced-snaps-'));
  try {
    const backupsDir = path.join(sandboxDir, 'backups');
    const snapshotsDir = path.join(backupsDir, 'snapshots');
    fs.mkdirSync(snapshotsDir, { recursive: true });

    const topBaseBackup = path.join(backupsDir, 'app-1.0.0-base.asar');
    const topPrevBackup = path.join(backupsDir, 'pre-meter-1.0.0-abc123.asar');
    fs.writeFileSync(topBaseBackup, 'top-base', 'utf8');
    fs.writeFileSync(topPrevBackup, 'top-prev', 'utf8');

    const baseTimeSec = Math.floor(Date.now() / 1000) - 2000;
    const referencedSnap = path.join(snapshotsDir, 'app-1.0.0-preinstall-referenced-old.asar');
    fs.writeFileSync(referencedSnap, 'referenced-old', 'utf8');
    fs.utimesSync(referencedSnap, baseTimeSec - 500, baseTimeSec - 500);

    const nonAsarFile = path.join(snapshotsDir, 'snapshot-notes.txt');
    fs.writeFileSync(nonAsarFile, 'keep-non-asar', 'utf8');

    const unreferencedSnaps = [];
    for (let i = 0; i < 8; i += 1) {
      const snapPath = path.join(
        snapshotsDir,
        `app-1.0.0-preinstall-20261227-10000${i}-deadbeef.asar`
      );
      fs.writeFileSync(snapPath, `unref-${i}`, 'utf8');
      fs.utimesSync(snapPath, baseTimeSec + i * 20, baseTimeSec + i * 20);
      unreferencedSnaps.push(snapPath);
    }

    const manifestPath = path.join(sandboxDir, 'installation.json');
    fs.writeFileSync(manifestPath, '{invalid-json', 'utf8');
    const badRes = pruneUnreferencedBackupSnapshots(sandboxDir);
    assert.equal(badRes.skipped, true);
    assert.equal(badRes.removed, 0);
    for (const p of unreferencedSnaps) {
      assert.equal(fs.existsSync(p), true);
    }

    const manifestPayload = {
      backup: topBaseBackup,
      previousInstalledBackup: topPrevBackup,
      targets: {
        t1: {
          backupsByVersion: {
            '1.0.0': {
              backup: referencedSnap.toUpperCase()
            }
          }
        }
      }
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifestPayload, null, 2), 'utf8');

    const res = pruneUnreferencedBackupSnapshots(sandboxDir);
    assert.equal(res.skipped, false);
    assert.equal(res.scanned, 9);
    assert.equal(res.keptReferenced, 1);
    assert.equal(res.keptUnreferenced, 5);
    assert.equal(res.removed, 3);
    assert.equal(res.failed, 0);

    assert.equal(fs.existsSync(topBaseBackup), true);
    assert.equal(fs.existsSync(topPrevBackup), true);
    assert.equal(fs.existsSync(nonAsarFile), true);
    assert.equal(fs.existsSync(referencedSnap), true);

    for (let i = 0; i < 3; i += 1) {
      assert.equal(fs.existsSync(unreferencedSnaps[i]), false);
    }
    for (let i = 3; i < 8; i += 1) {
      assert.equal(fs.existsSync(unreferencedSnaps[i]), true);
    }
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
});
