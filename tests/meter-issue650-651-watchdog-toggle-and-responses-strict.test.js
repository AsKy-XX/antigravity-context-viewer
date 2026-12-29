'use strict';
process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { payload } = require('../lib/custom-generation');
const meterMain = require('../lib/meter-main');
const collector = require('../lib/meter-collector');
const lsWatchdog = require('../src/renderer/ls-watchdog');
const uiFeedback = require('../src/renderer/ui-feedback');

function makeMiniDom() {
  const nodesById = new Map();
  const makeEl = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      nodeType: 1,
      children: [],
      hidden: false,
      disabled: false,
      textContent: '',
      className: '',
      isConnected: true,
      style: {},
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        contains: (c) => classes.has(c)
      },
      setAttribute: (k, v) => {
        attrs.set(k, String(v));
        if (k === 'id') nodesById.set(String(v), el);
      },
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      hasAttribute: (k) => attrs.has(k),
      removeAttribute: (k) => attrs.delete(k),
      appendChild: (c) => {
        if (c.id) nodesById.set(c.id, c);
        el.children.push(c);
        return c;
      },
      insertBefore: (c, ref) => {
        if (c.id) nodesById.set(c.id, c);
        const idx = el.children.indexOf(ref);
        if (idx >= 0) el.children.splice(idx, 0, c);
        else el.children.push(c);
        return c;
      },
      contains: (t) => t === el || el.children.some((c) => c.contains?.(t)),
      querySelector: (sel) => {
        const stack = [...el.children];
        while (stack.length) {
          const cur = stack.shift();
          if (
            sel.startsWith('.') &&
            String(cur.className || '')
              .split(/\s+/)
              .includes(sel.slice(1))
          ) {
            return cur;
          }
          const m = /^\[([^=\]]+)="([^"]+)"\]$/.exec(sel);
          if (m && cur.getAttribute?.(m[1]) === m[2]) return cur;
          if (cur.children) stack.push(...cur.children);
        }
        return null;
      },
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      click: async () => {
        for (const fn of listeners.get('click') || []) {
          await fn({ stopPropagation() {} });
        }
      }
    };
    Object.defineProperty(el, 'id', {
      get: () => attrs.get('id') || '',
      set: (v) => {
        attrs.set('id', String(v));
        nodesById.set(String(v), el);
      }
    });
    Object.defineProperty(el, 'firstChild', {
      get: () => el.children[0] || null
    });
    return el;
  };
  const doc = {
    nodeType: 9,
    head: makeEl('head'),
    body: makeEl('body'),
    documentElement: makeEl('html'),
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => nodesById.get(id) || null,
    addEventListener: () => {}
  };
  doc.defaultView = {
    document: doc,
    addEventListener: () => {},
    requestAnimationFrame: (cb) => cb()
  };
  return doc;
}

test('Issue #651: OpenAI responses protocol sets strict: false on function tools while chat and claude omit strict', () => {
  const sampleBody = {
    request: {
      contents: [{ role: 'user', parts: [{ text: 'Read test.txt lines 1-10' }] }],
      tools: [
        {
          functionDeclarations: [
            {
              name: 'read_file',
              description: 'Read a file from disk',
              parameters: {
                type: 'object',
                required: ['Path'],
                properties: {
                  Path: { type: 'string' },
                  StartLine: { type: 'integer' },
                  EndLine: { type: 'integer' },
                  ByteOffset: { type: 'integer' },
                  ImageOptions: {
                    type: 'object',
                    properties: { MediaResolution: { type: 'string' } }
                  }
                }
              }
            }
          ]
        }
      ]
    }
  };

  const responsesOut = payload(
    { protocol: 'responses', id: 'gpt-5', provider: 'openai', tools: true },
    sampleBody,
    true
  );
  assert.equal(Array.isArray(responsesOut.tools), true);
  assert.equal(responsesOut.tools.length, 1);
  assert.equal(responsesOut.tools[0].type, 'function');
  assert.equal(responsesOut.tools[0].name, 'read_file');
  assert.equal(responsesOut.tools[0].strict, false);
  assert.deepEqual(responsesOut.tools[0].parameters.required, ['Path']);

  const chatOut = payload(
    { protocol: 'chat', id: 'gpt-5', provider: 'openai', tools: true },
    sampleBody,
    true
  );
  assert.equal(chatOut.tools.length, 1);
  assert.equal(chatOut.tools[0].type, 'function');
  assert.equal(chatOut.tools[0].function.name, 'read_file');
  assert.equal(chatOut.tools[0].strict, undefined);
  assert.equal(chatOut.tools[0].function.strict, undefined);

  const claudeOut = payload(
    { protocol: 'claude', id: 'claude-sonnet-4-5', provider: 'anthropic', tools: true },
    sampleBody,
    true
  );
  assert.equal(claudeOut.tools.length, 1);
  assert.equal(claudeOut.tools[0].name, 'read_file');
  assert.equal(Object.hasOwn(claudeOut.tools[0], 'input_schema'), true);
  assert.equal(claudeOut.tools[0].strict, undefined);
});

test('Issue #650: scheduled and background patrol sessions ending in PLANNER_RESPONSE(DONE) + SYSTEM_MESSAGE/GENERIC(DONE) are exempted as waiting_background_task while genuine stalls still trigger fleet_sessions_stalled', async () => {
  const origin = 'http://127.0.0.1:43115';
  const tNow = 1_780_000_000_000;
  const cidPatrolA = '65000000-0000-4000-8000-000000000001';
  const cidPatrolB = '65000000-0000-4000-8000-000000000002';
  const cidScheduledNoBgCount = '65000000-0000-4000-8000-000000000003';
  const cidStuckUser = '65000000-0000-4000-8000-000000000004';
  const cidStuckGen = '65000000-0000-4000-8000-000000000005';
  const cidUserThenSys = '65000000-0000-4000-8000-000000000006';

  const sysClassified = meterMain.classifyCascadeStepForWatchdog({
    type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
    status: 'CORTEX_STEP_STATUS_DONE'
  });
  assert.equal(sysClassified.isTerminalPassiveNotice, true);
  assert.equal(sysClassified.isUserInput, false);

  const genericNoticeClassified = meterMain.classifyCascadeStepForWatchdog({
    type: 'CORTEX_STEP_TYPE_GENERIC',
    status: 'CORTEX_STEP_STATUS_DONE'
  });
  assert.equal(genericNoticeClassified.isTerminalPassiveNotice, true);

  const scheduleDoneClassified = meterMain.classifyCascadeStepForWatchdog({
    type: 'CORTEX_STEP_TYPE_GENERIC',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { toolCall: { name: 'schedule' } }
  });
  assert.equal(scheduleDoneClassified.isCompletedScheduleWaitStep, true);

  const deleteScheduleDoneClassified = meterMain.classifyCascadeStepForWatchdog({
    type: 'CORTEX_STEP_TYPE_GENERIC',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { toolCall: { name: 'delete_schedule' } }
  });
  assert.equal(deleteScheduleDoneClassified.isCompletedScheduleWaitStep, false);

  meterMain.resetLsWatchdogStateForTest();
  const twoPatrolsRes = await meterMain.checkLanguageServerHealthAndSilentHang(
    origin,
    {
      probeMode: 'fleet_stalled',
      stalledMs: 65000,
      candidates: [
        { cascadeId: cidPatrolA, lastStepCount: 12, stalledMs: 65000 },
        { cascadeId: cidPatrolB, lastStepCount: 15, stalledMs: 65000 }
      ]
    },
    {
      now: tNow,
      probeDelayMs: 0,
      emitAlert: false,
      _callRpc: async (method, body) => {
        if (method === 'GetAllCascadeTrajectories') {
          return {
            trajectorySummaries: {
              [cidPatrolA]: {
                status: 'CASCADE_RUN_STATUS_RUNNING',
                stepCount: 12,
                backgroundTaskCount: 1,
                not_fully_idle: true,
                lastModifiedTime: new Date(tNow - 65000).toISOString()
              },
              [cidPatrolB]: {
                status: 'CASCADE_RUN_STATUS_RUNNING',
                stepCount: 15,
                backgroundTaskCount: 1,
                not_fully_idle: true,
                lastModifiedTime: new Date(tNow - 65000).toISOString()
              }
            }
          };
        }
        if (method === 'GetCascadeTrajectory') {
          return {
            status: 'CASCADE_RUN_STATUS_RUNNING',
            numTotalSteps: body.cascadeId === cidPatrolA ? 12 : 15,
            backgroundTaskCount: 1
          };
        }
        if (method === 'GetCascadeTrajectorySteps') {
          if (body.cascadeId === cidPatrolA) {
            return {
              steps: [
                {
                  type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
                  status: 'CORTEX_STEP_STATUS_DONE',
                  plannerResponse: { response: 'Patrol round complete, waiting for next wakeup.' }
                },
                {
                  type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
                  status: 'CORTEX_STEP_STATUS_DONE'
                }
              ]
            };
          }
          return {
            steps: [
              {
                type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
                status: 'CORTEX_STEP_STATUS_DONE',
                plannerResponse: { response: 'Scheduled check idle.' }
              },
              {
                type: 'CORTEX_STEP_TYPE_GENERIC',
                status: 'CORTEX_STEP_STATUS_DONE'
              }
            ]
          };
        }
        return {};
      }
    }
  );
  assert.equal(twoPatrolsRes.state, 'healthy');
  assert.equal(twoPatrolsRes.stalledCount, 0);
  assert.deepEqual(
    [...twoPatrolsRes.parkedBackgroundCascadeIds].sort(),
    [cidPatrolA, cidPatrolB].sort()
  );

  meterMain.resetLsWatchdogStateForTest();
  const singlePatrolRes = await meterMain.checkLanguageServerHealthAndSilentHang(
    origin,
    { cascadeId: cidPatrolA, stalledMs: 50000, lastStepCount: 12, expectedRunning: true },
    {
      now: tNow,
      probeDelayMs: 0,
      emitAlert: false,
      _callRpc: async (method) => {
        if (method === 'GetCascadeTrajectory') {
          return {
            status: 'CASCADE_RUN_STATUS_RUNNING',
            numTotalSteps: 12,
            backgroundTaskCount: 1
          };
        }
        if (method === 'GetCascadeTrajectorySteps') {
          return {
            steps: [
              {
                type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
                status: 'CORTEX_STEP_STATUS_DONE',
                plannerResponse: { response: 'Waiting for timer.' }
              },
              {
                type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
                status: 'CORTEX_STEP_STATUS_DONE'
              }
            ]
          };
        }
        if (method === 'GetAllCascadeTrajectories') {
          return {
            trajectorySummaries: {
              [cidPatrolA]: {
                status: 'CASCADE_RUN_STATUS_RUNNING',
                stepCount: 12,
                backgroundTaskCount: 1,
                lastModifiedTime: new Date(tNow - 50000).toISOString()
              }
            }
          };
        }
        return {};
      }
    }
  );
  assert.equal(singlePatrolRes.state, 'waiting_background_task');
  assert.equal(singlePatrolRes.parkedBackgroundTask, true);

  meterMain.resetLsWatchdogStateForTest();
  const mixedRes = await meterMain.checkLanguageServerHealthAndSilentHang(
    origin,
    {
      probeMode: 'fleet_stalled',
      stalledMs: 65000,
      candidates: [
        { cascadeId: cidScheduledNoBgCount, lastStepCount: 8, stalledMs: 65000 },
        { cascadeId: cidStuckUser, lastStepCount: 3, stalledMs: 65000 }
      ]
    },
    {
      now: tNow,
      probeDelayMs: 0,
      emitAlert: false,
      _callRpc: async (method, body) => {
        if (method === 'GetAllCascadeTrajectories') {
          return {
            trajectorySummaries: {
              [cidScheduledNoBgCount]: {
                status: 'CASCADE_RUN_STATUS_RUNNING',
                stepCount: 8,
                lastModifiedTime: new Date(tNow - 65000).toISOString()
              },
              [cidStuckUser]: {
                status: 'CASCADE_RUN_STATUS_RUNNING',
                stepCount: 3,
                lastModifiedTime: new Date(tNow - 65000).toISOString()
              }
            }
          };
        }
        if (method === 'GetCascadeTrajectory') {
          return {
            status: 'CASCADE_RUN_STATUS_RUNNING',
            numTotalSteps: body.cascadeId === cidScheduledNoBgCount ? 8 : 3
          };
        }
        if (method === 'GetCascadeTrajectorySteps') {
          if (body.cascadeId === cidScheduledNoBgCount) {
            return {
              steps: [
                {
                  type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
                  status: 'CORTEX_STEP_STATUS_DONE',
                  plannerResponse: { toolCalls: [{ name: 'schedule' }] }
                },
                {
                  type: 'CORTEX_STEP_TYPE_GENERIC',
                  status: 'CORTEX_STEP_STATUS_DONE',
                  metadata: { toolCall: { name: 'schedule' } }
                },
                {
                  type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
                  status: 'CORTEX_STEP_STATUS_DONE',
                  plannerResponse: { response: 'Timer scheduled.' }
                },
                {
                  type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
                  status: 'CORTEX_STEP_STATUS_DONE'
                }
              ]
            };
          }
          return {
            steps: [
              {
                type: 'CORTEX_STEP_TYPE_USER_INPUT',
                status: 'CORTEX_STEP_STATUS_DONE'
              }
            ]
          };
        }
        return {};
      }
    }
  );
  assert.notEqual(mixedRes.state, 'fleet_sessions_stalled');
  assert.deepEqual(mixedRes.parkedBackgroundCascadeIds, [cidScheduledNoBgCount]);

  meterMain.resetLsWatchdogStateForTest();
  const genuineFleetRes = await meterMain.checkLanguageServerHealthAndSilentHang(
    origin,
    {
      probeMode: 'fleet_stalled',
      stalledMs: 130000,
      candidates: [
        { cascadeId: cidStuckUser, lastStepCount: 3, stalledMs: 130000 },
        { cascadeId: cidStuckGen, lastStepCount: 5, stalledMs: 130000 }
      ]
    },
    {
      now: tNow,
      probeDelayMs: 0,
      streamConfirmGapMs: 0,
      emitAlert: false,
      _callRpc: async (method, body) => {
        if (method === 'GetAllCascadeTrajectories') {
          return {
            trajectorySummaries: {
              [cidStuckUser]: {
                status: 'CASCADE_RUN_STATUS_RUNNING',
                stepCount: 3,
                backgroundTaskCount: 1,
                lastModifiedTime: new Date(tNow - 130000).toISOString()
              },
              [cidStuckGen]: {
                status: 'CASCADE_RUN_STATUS_RUNNING',
                stepCount: 5,
                backgroundTaskCount: 1,
                lastModifiedTime: new Date(tNow - 130000).toISOString()
              }
            }
          };
        }
        if (method === 'GetCascadeTrajectory') {
          return {
            status: 'CASCADE_RUN_STATUS_RUNNING',
            numTotalSteps: body.cascadeId === cidStuckUser ? 3 : 5,
            backgroundTaskCount: 1
          };
        }
        if (method === 'GetCascadeTrajectorySteps') {
          if (body.cascadeId === cidStuckUser) {
            return {
              steps: [
                {
                  type: 'CORTEX_STEP_TYPE_USER_INPUT',
                  status: 'CORTEX_STEP_STATUS_DONE'
                }
              ]
            };
          }
          return {
            steps: [
              {
                type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
                status: 'CORTEX_STEP_STATUS_GENERATING',
                plannerResponse: { response: 'Halfway stuck output' }
              }
            ]
          };
        }
        return {};
      }
    }
  );
  assert.equal(genuineFleetRes.state, 'background_session_stalled');
  const genuineFleetConfirm = await meterMain.checkLanguageServerHealthAndSilentHang(
    origin,
    {
      probeMode: 'fleet_stalled',
      stalledMs: 130000,
      candidates: [
        { cascadeId: cidStuckUser, lastStepCount: 3, stalledMs: 130000 },
        { cascadeId: cidStuckGen, lastStepCount: 5, stalledMs: 130000 }
      ]
    },
    {
      now: tNow + 20000,
      probeDelayMs: 0,
      streamConfirmGapMs: 0,
      emitAlert: false,
      _callRpc: async (method, body) => {
        if (method === 'GetAllCascadeTrajectories') {
          return {
            trajectorySummaries: {
              [cidStuckUser]: {
                status: 'CASCADE_RUN_STATUS_RUNNING',
                stepCount: 3,
                backgroundTaskCount: 1,
                lastModifiedTime: new Date(tNow - 130000).toISOString()
              },
              [cidStuckGen]: {
                status: 'CASCADE_RUN_STATUS_RUNNING',
                stepCount: 5,
                backgroundTaskCount: 1,
                lastModifiedTime: new Date(tNow - 130000).toISOString()
              }
            }
          };
        }
        if (method === 'GetCascadeTrajectory') {
          return {
            status: 'CASCADE_RUN_STATUS_RUNNING',
            numTotalSteps: body.cascadeId === cidStuckUser ? 3 : 5,
            backgroundTaskCount: 1
          };
        }
        if (method === 'GetCascadeTrajectorySteps') {
          if (body.cascadeId === cidStuckUser) {
            return {
              steps: [
                {
                  type: 'CORTEX_STEP_TYPE_USER_INPUT',
                  status: 'CORTEX_STEP_STATUS_DONE'
                }
              ]
            };
          }
          return {
            steps: [
              {
                type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
                status: 'CORTEX_STEP_STATUS_GENERATING',
                plannerResponse: { response: 'Halfway stuck output' }
              }
            ]
          };
        }
        return {};
      }
    }
  );
  assert.equal(genuineFleetConfirm.state, 'fleet_sessions_stalled');
  assert.equal(genuineFleetConfirm.stalledCount, 2);

  meterMain.resetLsWatchdogStateForTest();
  const userThenSysRes = await meterMain.checkLanguageServerHealthAndSilentHang(
    origin,
    { cascadeId: cidUserThenSys, stalledMs: 85000, lastStepCount: 10, expectedRunning: true },
    {
      now: tNow,
      probeDelayMs: 0,
      emitAlert: false,
      _callRpc: async (method) => {
        if (method === 'GetCascadeTrajectory') {
          return {
            status: 'CASCADE_RUN_STATUS_RUNNING',
            numTotalSteps: 10,
            backgroundTaskCount: 1
          };
        }
        if (method === 'GetCascadeTrajectorySteps') {
          return {
            steps: [
              {
                type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
                status: 'CORTEX_STEP_STATUS_DONE',
                plannerResponse: { response: 'Old reply.' }
              },
              {
                type: 'CORTEX_STEP_TYPE_USER_INPUT',
                status: 'CORTEX_STEP_STATUS_DONE'
              },
              {
                type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
                status: 'CORTEX_STEP_STATUS_DONE'
              }
            ]
          };
        }
        if (method === 'GetAllCascadeTrajectories') {
          return {
            trajectorySummaries: {
              [cidUserThenSys]: {
                status: 'CASCADE_RUN_STATUS_RUNNING',
                stepCount: 10,
                backgroundTaskCount: 1,
                lastModifiedTime: new Date(tNow - 85000).toISOString()
              }
            }
          };
        }
        return {};
      }
    }
  );
  assert.equal(userThenSysRes.state, 'silent_turn_stalled');
});

test('Issue #650: lsHealthWatchdogEnabled toggle persists, suppresses backend & controller alerts, and banner Mute button disables watchdog in one click', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-issue650-'));
  t.after(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });
  const settingsPath = path.join(tmpDir, 'settings.json');
  const opts = { settingsPath, stateDir: tmpDir };

  const initial = collector.getPluginSettings(opts);
  assert.equal(initial.lsHealthWatchdogEnabled, true);

  const savedOff = collector.savePluginSettings(
    { uiPreferences: { lsHealthWatchdogEnabled: false } },
    opts
  );
  assert.equal(savedOff.ok, true);
  assert.equal(collector.getPluginSettings(opts).lsHealthWatchdogEnabled, false);

  const savedOn = collector.savePluginSettings({ lsHealthWatchdogEnabled: true }, opts);
  assert.equal(savedOn.ok, true);
  assert.equal(collector.getPluginSettings(opts).lsHealthWatchdogEnabled, true);

  meterMain.resetLsWatchdogStateForTest();
  const disabledGet = () => ({ lsHealthWatchdogEnabled: false });
  assert.equal(
    meterMain.isLsHealthWatchdogEnabledInSettings({ _getPluginSettings: disabledGet }),
    false
  );
  assert.equal(
    meterMain.handleRendererConsoleForLsWatchdog(
      null,
      'conversation_start_confirmation_timed_out',
      { _getPluginSettings: disabledGet }
    ),
    null
  );
  const probeWhileDisabled = await meterMain.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:43115',
    { cascadeId: '65000000-0000-4000-8000-000000000077', stalledMs: 50000, expectedRunning: true },
    {
      probeDelayMs: 0,
      emitAlert: true,
      _getPluginSettings: disabledGet,
      captureSnapshot: false,
      _callRpc: async () => {
        throw new Error('ETIMEDOUT');
      }
    }
  );
  assert.equal(probeWhileDisabled.state, 'ls_rpc_unresponsive');
  assert.equal(meterMain.getActiveLsHealthAlertState({ _getPluginSettings: disabledGet }), null);
  assert.equal(
    meterMain.getActiveLsHealthAlertState({
      _getPluginSettings: () => ({ lsHealthWatchdogEnabled: true })
    }),
    null
  );
  assert.equal(meterMain.clearAllActiveLsHealthAlerts('watchdog_disabled'), false);

  let watchdogEnabled = true;
  let nowMs = 5_000_000;
  let monoMs = 50_000;
  const probes = [];
  const emittedAlerts = [];
  const doc = makeMiniDom();

  const ctrl = lsWatchdog.createLsWatchdogController({
    now: () => nowMs,
    monoNow: () => monoMs,
    isSuppressed: () => !watchdogEnabled,
    checkLsHealth: async (p) => {
      probes.push(p);
      return { ok: true, state: 'healthy' };
    },
    onAlert: (ev) => emittedAlerts.push(ev)
  });

  const alertEl = uiFeedback.showLsHealthAlertBanner(
    { kind: 'fleet_sessions_stalled', stalledCount: 2, scope: 'multi_session_fleet' },
    {
      document: doc,
      copy: {
        titleFleetStalled: '{count} concurrent chats appear stalled',
        descFleetStalled: '{count} running chats stalled.',
        btnDismiss: 'Dismiss',
        btnMute: 'Mute',
        mutedToast: 'Language server stall alerts muted.'
      },
      onMute: () => {
        watchdogEnabled = false;
        ctrl.resetAll();
      }
    }
  );
  assert.ok(alertEl);
  assert.equal(alertEl.hidden, false);
  const muteBtn = alertEl.querySelector('[data-testid="ag-ls-health-mute-btn"]');
  assert.ok(muteBtn);
  assert.equal(muteBtn.hidden, false);
  assert.equal(muteBtn.textContent, 'Mute');

  await muteBtn.click();
  assert.equal(alertEl.hidden, true);
  assert.equal(watchdogEnabled, false);

  const cid = '65000000-0000-4000-8000-000000000099';
  const tickRes = ctrl.tick({
    activeRouteId: cid,
    isExpectedRunning: true,
    stepCount: 5,
    progressSig: 'sig-1'
  });
  assert.equal(tickRes.action, 'suppressed');
  assert.equal(probes.length, 0);
  assert.equal(emittedAlerts.length, 0);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'main.js'), 'utf8');
  const settingsUiSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'context-settings-ui.js'),
    'utf8'
  );
  assert.match(mainSrc, /lsHealthWatchdogEnabled\s*===\s*false/);
  assert.match(settingsUiSrc, /id="ag-ns-row-ls-health-watchdog"/);
  assert.match(settingsUiSrc, /id:\s*'compaction\.lsHealthWatchdog'/);

  const localesDir = path.join(ROOT, 'src', 'renderer', 'locales');
  const localeFiles = fs.readdirSync(localesDir).filter((f) => f.endsWith('.json'));
  assert.equal(localeFiles.length, 29);
  for (const lf of localeFiles) {
    const data = JSON.parse(fs.readFileSync(path.join(localesDir, lf), 'utf8'));
    for (const k of [
      'ns.lsHealthWatchdog.title',
      'ns.lsHealthWatchdog.desc',
      'lsWatchdog.btnMute',
      'lsWatchdog.mutedToast'
    ]) {
      assert.ok(typeof data[k] === 'string' && data[k].trim().length > 0, `missing ${k} in ${lf}`);
    }
  }
});

test('Issue #650 & #651: zero ordinary JS comments in modified watchdog probe, controller, and regression test', () => {
  const w56Src = fs.readFileSync(
    path.join(ROOT, 'tests', 'meter-w56-trace-requests-collab-collapse.test.js'),
    'utf8'
  );
  const startIdx = w56Src.indexOf('function scanOrdinaryCommentsLexical(src)');
  const endIdx = w56Src.indexOf('function paethPredictor(', startIdx + 1);
  assert.ok(startIdx >= 0 && endIdx > startIdx);
  const scanOrdinaryCommentsLexical = new Function(
    `${w56Src.slice(startIdx, endIdx)}; return scanOrdinaryCommentsLexical;`
  )();

  for (const rel of [
    'lib/ls-watchdog-probe.js',
    'src/renderer/ls-watchdog.js',
    'tests/meter-issue650-651-watchdog-toggle-and-responses-strict.test.js'
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const hits = scanOrdinaryCommentsLexical(src);
    assert.equal(
      hits.length,
      0,
      `Unexpected ordinary comments in ${rel}: ${JSON.stringify(hits.slice(0, 5))}`
    );
  }
});
