'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const AGSidebarRecent = require('../src/renderer/sidebar-recent');
const AGUiFeedback = require('../src/renderer/ui-feedback');
const storage = require('../lib/meter-storage');
const collector = require('../lib/meter-collector');
const meterMain = require('../lib/meter-main');

test('Sidebar RPC: adapts positional Antigravity 2.0 agentService signatures and maps unread -> markedAsUnread', async () => {
  const calls = { annotations: [], deleted: [] };
  const hostAgentService = {
    async updateConversationAnnotations(cascadeIdsOrId, annotations, mergeAnnotations) {
      calls.annotations.push({ cascadeIdsOrId, annotations, mergeAnnotations });
      if (typeof cascadeIdsOrId !== 'string' && !Array.isArray(cascadeIdsOrId)) {
        throw new Error(
          'cannot encode field exa.language_server_pb.UpdateConversationAnnotationsRequest.cascade_ids to JSON: expected ReflectList (STRING), got object'
        );
      }
      return {};
    },
    async deleteCascadeTrajectory(cascadeId) {
      calls.deleted.push(cascadeId);
      if (typeof cascadeId !== 'string') {
        throw new Error(
          'cannot encode field exa.language_server_pb.DeleteCascadeTrajectoryRequest.cascade_id to JSON: expected string, got object'
        );
      }
      return {};
    }
  };

  assert.equal(
    await AGSidebarRecent.invokeAgentUpdateConversationAnnotations(hostAgentService, 'conv-1', {
      title: 'Renamed'
    }),
    true
  );
  assert.equal(
    await AGSidebarRecent.invokeAgentUpdateConversationAnnotations(hostAgentService, 'conv-1', {
      unread: true
    }),
    true
  );
  assert.equal(
    await AGSidebarRecent.invokeAgentUpdateConversationAnnotations(hostAgentService, 'conv-1', {
      archived: true
    }),
    true
  );
  assert.equal(
    await AGSidebarRecent.invokeAgentDeleteCascadeTrajectory(hostAgentService, 'conv-1'),
    true
  );

  assert.deepEqual(calls.annotations, [
    { cascadeIdsOrId: 'conv-1', annotations: { title: 'Renamed' }, mergeAnnotations: true },
    { cascadeIdsOrId: 'conv-1', annotations: { markedAsUnread: true }, mergeAnnotations: true },
    { cascadeIdsOrId: 'conv-1', annotations: { archived: true }, mergeAnnotations: true }
  ]);
  assert.deepEqual(calls.deleted, ['conv-1']);
});

test('Sidebar RPC: falls back to positional args on Protobuf encode error, caches mode, and never retries server errors', async () => {
  let updateAttempts = 0;
  let deleteAttempts = 0;
  const wrappedAgentService = {
    async updateConversationAnnotations(...args) {
      updateAttempts += 1;
      const [first, second, third] = args;
      if (first && typeof first === 'object' && !Array.isArray(first)) {
        throw new Error(
          'cannot encode field exa.language_server_pb.UpdateConversationAnnotationsRequest.cascade_ids to JSON: expected ReflectList (STRING), got object'
        );
      }
      return { first, second, third };
    },
    async deleteCascadeTrajectory(...args) {
      deleteAttempts += 1;
      const [first] = args;
      if (first && typeof first === 'object') {
        throw new Error(
          'cannot encode field exa.language_server_pb.DeleteCascadeTrajectoryRequest.cascade_id to JSON: expected string, got object'
        );
      }
      return { first };
    }
  };

  await AGSidebarRecent.invokeAgentUpdateConversationAnnotations(wrappedAgentService, 'conv-2', {
    pinned: true
  });
  assert.equal(
    updateAttempts,
    2,
    'first call should recover from client-side proto encode error via positional retry'
  );

  await AGSidebarRecent.invokeAgentUpdateConversationAnnotations(wrappedAgentService, 'conv-2', {
    title: 'Second'
  });
  assert.equal(updateAttempts, 3, 'subsequent call should reuse cached positional mode directly');

  await AGSidebarRecent.invokeAgentDeleteCascadeTrajectory(wrappedAgentService, 'conv-2');
  assert.equal(
    deleteAttempts,
    1,
    'delete on same agentService should reuse cached positional mode directly'
  );

  let networkAttempts = 0;
  const failingNetworkService = {
    async updateConversationAnnotations() {
      networkAttempts += 1;
      throw new Error('HTTP 503 Service Unavailable');
    }
  };
  await assert.rejects(
    AGSidebarRecent.invokeAgentUpdateConversationAnnotations(failingNetworkService, 'conv-3', {
      pinned: true
    }),
    /503/
  );
  assert.equal(networkAttempts, 1, 'non-encode transport errors must not be retried');
});

test('Ledger lock hardening: heartbeat prevents stale reclaim of live holder, SQLite partition sync runs outside main write lock, and async calls coalesce', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ledger-lock-fix-'));
  try {
    const lockTarget = path.join(tmpDir, 'heartbeat-target.json');
    fs.writeFileSync(lockTarget, '{}', 'utf8');
    const lockFile = `${lockTarget}.lock`;

    // Verify parseLockFileMetadata recognizes heartbeatAtMs and preserves live lease
    const recentHb = Date.now() - 50;
    fs.writeFileSync(
      lockFile,
      JSON.stringify({
        pid: process.pid,
        createdAtMs: Date.now() - 10000,
        heartbeatAtMs: recentHb,
        nonce: 'live-hb'
      }),
      'utf8'
    );
    const parsedMeta = storage.parseLockFileMetadata(fs.readFileSync(lockFile, 'utf8'));
    assert.equal(parsedMeta.heartbeatAtMs, recentHb);
    await assert.rejects(
      storage.withFileLockAsync(lockTarget, async () => 'should-not-steal', {
        timeoutMs: 80,
        staleMs: 500
      }),
      /获取文件写锁超时/
    );
    fs.unlinkSync(lockFile);

    // Verify SQLite hot path: speedMetricsOnly + listSqliteLedgerAccountScopesSync + partition sync outside main lock
    const sqlDir = path.join(tmpDir, 'sqlite-ledger');
    fs.mkdirSync(sqlDir, { recursive: true });
    collector.resetSqlitePartitionSyncThrottleForTest();
    const scopeA = 'acct_1111222233334444';
    const scopeB = 'acct_5555666677778888';

    const seedRes = collector.recordModelCalls(
      [
        {
          callId: 'c-speed-1',
          cascadeId: 'cas-1',
          model: 'gemini-4-neon',
          modelExactId: 'gemini-4-neon',
          inputTokens: 500,
          outputTokens: 100,
          totalTokens: 600,
          tps: 40,
          durationSec: 2.5,
          date: '2026-12-26',
          timestamp: 1766700001000,
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'explicit_account_email',
          accountEmail: 'a@example.com'
        },
        {
          callId: 'c-nospeed-1',
          cascadeId: 'cas-2',
          model: 'gemini-4-neon',
          modelExactId: 'gemini-4-neon',
          inputTokens: 300,
          outputTokens: 80,
          totalTokens: 380,
          date: '2026-12-26',
          timestamp: 1766700002000,
          accountScopeKey: scopeB,
          accountAttributionConfidence: 'explicit_account_email',
          accountEmail: 'b@example.com'
        }
      ],
      {
        agDir: sqlDir,
        useSqlite: true,
        partitionSyncThrottleMs: 0
      }
    );
    assert.equal(seedRes.ok, true, seedRes.error);

    const ledgerJsonPath = path.join(sqlDir, 'pricing_ledger_v1.json');
    const scopes = storage.listSqliteLedgerAccountScopesSync(ledgerJsonPath);
    assert.equal(scopes.ok, true);
    assert.deepEqual(scopes.rawScopes.slice().sort(), [scopeA, scopeB]);

    const speedKeys = [];
    const speedRes = storage.forEachSqliteLedgerHotCallsSync(
      ledgerJsonPath,
      { speedMetricsOnly: true },
      (_rec, k) => {
        speedKeys.push(k);
      }
    );
    assert.equal(speedRes.ok, true);
    assert.deepEqual(speedKeys, ['c-speed-1']);

    const scopeAKeys = [];
    const scopeARes = storage.forEachSqliteLedgerHotCallsSync(
      ledgerJsonPath,
      { exactAccountScopeKeys: [scopeA] },
      (_rec, k) => {
        scopeAKeys.push(k);
      }
    );
    assert.equal(scopeARes.ok, true);
    assert.deepEqual(scopeAKeys, ['c-speed-1']);

    // Verify concurrent recordModelCallsAsync calls coalesce cleanly without lock timeout
    const concurrentBatch = Array.from({ length: 8 }, (_, idx) =>
      collector.recordModelCallsAsync(
        [
          {
            callId: `c-concurrent-${idx}`,
            cascadeId: 'cas-burst',
            stepIndex: idx + 1,
            model: 'gemini-4-neon',
            inputTokens: 200 + idx,
            outputTokens: 50,
            totalTokens: 250 + idx,
            date: '2026-12-26',
            timestamp: 1766700010000 + idx * 1000,
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'explicit_account_email',
            accountEmail: 'a@example.com'
          }
        ],
        {
          agDir: sqlDir,
          useSqlite: true,
          partitionSyncThrottleMs: 60000
        }
      )
    );
    const results = await Promise.all(concurrentBatch);
    for (const r of results) {
      assert.equal(r.ok, true, r.error);
    }
    const loaded = collector.loadPricingLedger(sqlDir, { useSqlite: true });
    for (let idx = 0; idx < 8; idx++) {
      assert.ok(loaded.calls[`c-concurrent-${idx}`], `missing coalesced call c-concurrent-${idx}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LS watchdog main process: detects freeze console messages, redacts process tree snapshot, debounces, and clears on restart', async () => {
  meterMain.resetLsWatchdogStateForTest();

  assert.equal(meterMain.matchLanguageServerFreezeConsoleMessage('normal console output'), null);
  const hit1 = meterMain.matchLanguageServerFreezeConsoleMessage(
    'Unhandled error: [conversation_start_confirmation_timed_out] Timed out waiting for conversation start confirmation'
  );
  assert.equal(hit1?.kind, 'start_confirmation_timed_out');

  const hit2 = meterMain.matchLanguageServerFreezeConsoleMessage(
    'Failed to send message: ConnectError: [failed_precondition] executor has not processed the previous input yet'
  );
  assert.equal(hit2?.kind, 'executor_input_stalled');

  const sanitized = meterMain.sanitizeProcessCommandLineForDiagnostic(
    'language_server.exe --csrf_token=super-secret-123 --api_key mysecret456 Authorization: Bearer tok789 --port=13415'
  );
  assert.ok(!sanitized.includes('super-secret-123'));
  assert.ok(!sanitized.includes('mysecret456'));
  assert.ok(!sanitized.includes('tok789'));
  assert.ok(sanitized.includes('--port=13415'));

  const sentEvents = [];
  const fakeWc = {
    id: 42,
    isDestroyed: () => false,
    send(channel, payload) {
      sentEvents.push({ channel, payload });
    }
  };

  let snapshotCalls = 0;
  const t0 = 1766700000000;
  const alert1 = meterMain.handleRendererConsoleForLsWatchdog(
    fakeWc,
    '[conversation_start_confirmation_timed_out] Timed out waiting',
    {
      now: t0,
      cooldownMs: 15000,
      languageServerModule: {
        getLsProcess: () => ({ pid: 4321, exitCode: null, signalCode: null })
      },
      _captureSnapshot: async () => {
        snapshotCalls += 1;
        return {
          hostLsPid: 4321,
          processes: [{ pid: 4321, ppid: 100, name: 'language_server.exe' }],
          childCount: 0
        };
      }
    }
  );
  assert.equal(alert1.kind, 'start_confirmation_timed_out');
  assert.equal(alert1.hostLsPid, 4321);
  assert.equal(sentEvents.length, 1);
  assert.equal(sentEvents[0].channel, 'context-meter:ls-health-alert');
  assert.equal(sentEvents[0].payload.cleared, false);

  // Duplicate within cooldown window is throttled
  const alertDup = meterMain.handleRendererConsoleForLsWatchdog(
    fakeWc,
    '[conversation_start_confirmation_timed_out] Timed out waiting again',
    { now: t0 + 3000, cooldownMs: 15000 }
  );
  assert.equal(alertDup.throttled, true);
  assert.equal(sentEvents.length, 1);

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(snapshotCalls, 1);

  // Snapshot parser test on POSIX mock output
  const posixSnap = await meterMain.captureLanguageServerProcessTreeSnapshotAsync({
    platform: 'linux',
    languageServerModule: { getLsProcess: () => ({ pid: 500, exitCode: null, signalCode: null }) },
    _execFile(_cmd, _args, _opts, cb) {
      cb(
        null,
        [
          '1 0 init /sbin/init',
          '500 100 language_server /opt/language_server --csrf_token=abc123',
          '501 500 python3 python3 /hooks/rehydrate.py --token=xyz999',
          '502 501 sleep sleep 60'
        ].join('\n')
      );
    }
  });
  assert.equal(posixSnap.hostLsPid, 500);
  assert.equal(posixSnap.childCount, 2);
  assert.equal(posixSnap.processes.length, 3);
  assert.ok(!posixSnap.processes[0].commandLine.includes('abc123'));
  assert.ok(!posixSnap.processes[1].commandLine.includes('xyz999'));

  meterMain.resetLsWatchdogStateForTest();
});

test('LS watchdog renderer banner: accessible ARIA structure, hot-restart action, and Escape focus restore', async () => {
  const nodesById = new Map();
  const docListeners = new Map();
  const makeEl = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      children: [],
      parentNode: null,
      hidden: false,
      disabled: false,
      textContent: '',
      isConnected: true,
      style: { setProperty() {} },
      classList: {
        add(...xs) {
          xs.forEach((x) => classes.add(x));
        },
        remove(...xs) {
          xs.forEach((x) => classes.delete(x));
        },
        contains(x) {
          return classes.has(x);
        }
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') nodesById.set(String(v), el);
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        if (child.id) nodesById.set(child.id, child);
        return child;
      },
      contains(target) {
        if (target === el) return true;
        return el.children.some((c) => c.contains(target));
      },
      querySelector(sel) {
        if (sel.startsWith('.')) {
          const cls = sel.slice(1);
          for (const c of el.children) {
            if (c.classList.contains(cls)) return c;
            const nested = c.querySelector(sel);
            if (nested) return nested;
          }
        }
        const m = sel.match(/^\[data-testid="([^"]+)"\]$/);
        if (m) {
          for (const c of el.children) {
            if (c.getAttribute('data-testid') === m[1]) return c;
            const nested = c.querySelector(sel);
            if (nested) return nested;
          }
        }
        return null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      async trigger(type, ev = {}) {
        for (const fn of listeners.get(type) || []) {
          await fn(ev);
        }
      },
      focus() {
        doc.activeElement = el;
      }
    };
    Object.defineProperty(el, 'id', {
      get() {
        return attrs.get('id') || '';
      },
      set(v) {
        el.setAttribute('id', v);
      }
    });
    return el;
  };

  const prevFocusBtn = makeEl('button');
  let prevFocusRestored = false;
  prevFocusBtn.focus = () => {
    prevFocusRestored = true;
    doc.activeElement = prevFocusBtn;
  };
  const head = makeEl('head');
  const body = makeEl('body');
  const html = makeEl('html');
  const ariaNotifications = [];
  const doc = {
    nodeType: 9,
    head,
    body,
    documentElement: html,
    activeElement: prevFocusBtn,
    defaultView: {
      HTMLElement: { prototype: {} },
      requestAnimationFrame: (cb) => cb()
    },
    ariaNotify(msg) {
      ariaNotifications.push(msg);
    },
    createElement: makeEl,
    getElementById(id) {
      return nodesById.get(id) || null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    }
  };

  let restartInvoked = 0;
  const alertEl = AGUiFeedback.showLsHealthAlertBanner(
    { kind: 'start_confirmation_timed_out', cleared: false },
    {
      document: doc,
      copy: {
        regionLabel: 'LS Health',
        title: 'Startup stalled',
        descStartTimeout: 'Timed out',
        btnRestart: 'Hot Restart',
        restarting: 'Restarting...',
        restartOk: 'Restarted ok',
        restartFail: 'Restart failed',
        btnDismiss: 'Dismiss'
      },
      onRestart: async () => {
        restartInvoked += 1;
        return { ok: true };
      }
    }
  );
  assert.ok(alertEl);
  assert.equal(alertEl.hidden, false);
  assert.equal(alertEl.getAttribute('role'), 'alert');
  assert.equal(alertEl.getAttribute('aria-live'), 'assertive');
  assert.equal(doc.getElementById('ag-ls-health-alert-region')?.getAttribute('role'), 'region');
  assert.equal(ariaNotifications.length, 1);

  // Escape dismisses and restores prior focus when focus was inside the banner
  const dismissBtn = alertEl.querySelector('[data-testid="ag-ls-health-dismiss-btn"]');
  doc.activeElement = dismissBtn;
  for (const fn of docListeners.get('keydown') || []) {
    fn({ key: 'Escape' });
  }
  assert.equal(alertEl.hidden, true);
  assert.equal(prevFocusRestored, true);

  // Re-show and trigger Hot Restart button
  AGUiFeedback.showLsHealthAlertBanner(
    { kind: 'executor_input_stalled', cleared: false },
    {
      document: doc,
      copy: {
        regionLabel: 'LS Health',
        title: 'Executor stalled',
        descExecutorStalled: 'Previous input stuck',
        btnRestart: 'Hot Restart',
        restarting: 'Restarting...',
        restartOk: 'Restarted ok',
        restartFail: 'Restart failed',
        btnDismiss: 'Dismiss'
      },
      onRestart: async () => {
        restartInvoked += 1;
        return { ok: true };
      }
    }
  );
  assert.equal(alertEl.hidden, false);
  const restartBtn = alertEl.querySelector('[data-testid="ag-ls-health-restart-btn"]');
  await restartBtn.trigger('click');
  assert.equal(restartInvoked, 1);
  assert.equal(alertEl.hidden, true);
  assert.equal(restartBtn.disabled, false);
});
