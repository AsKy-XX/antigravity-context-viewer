'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const replayMod = require('../lib/request-replay');
const customGenMod = require('../lib/custom-generation');
const runtimeManifest = require('../lib/runtime-manifest');

function buildMockProviderConfig(baseUrl, apiKey = 'sk-replay-secret-token-987654321') {
  return {
    enabled: true,
    providers: [
      {
        id: 'mock-openai',
        name: 'Mock OpenAI',
        preset: 'openai',
        protocol: 'chat',
        baseUrl,
        apiKey,
        enabled: true,
        models: [
          {
            id: 'gpt-4o-mini',
            label: 'GPT-4o Mini',
            slot: 0,
            enabled: true,
            effort: 'medium',
            pricing: { input: 0.15, output: 0.6 }
          },
          {
            id: 'gpt-4o',
            label: 'GPT-4o',
            slot: 1,
            enabled: true,
            effort: 'high',
            pricing: { input: 2.5, output: 10 }
          }
        ]
      }
    ]
  };
}

function startMockServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}/v1`,
        close: () => new Promise((res) => server.close(res))
      });
    });
    server.on('error', reject);
  });
}

test('hydrateReplayContext extracts system prompt, scoped messages, tools, and baseline metrics', () => {
  const res = replayMod.hydrateReplayContext({
    stepIndex: 2,
    request: {
      cascadeId: 'cid-1',
      callId: 'call-1',
      model: 'gpt-4o',
      modelLabel: 'GPT-4o',
      ttftSec: 0.45,
      durationSec: 2.2,
      inputTokens: 1200,
      outputTokens: 320,
      costUsd: 0.0062
    },
    turnState: {
      systemPrompt: 'You are a careful debugger.',
      tools: [
        {
          functionDeclarations: [
            {
              name: 'read_file',
              description: 'Read a file from workspace',
              parameters: { type: 'object', properties: { path: { type: 'string' } } }
            }
          ]
        }
      ],
      steps: [
        { stepIndex: 0, userInput: { userResponse: 'Inspect auth.js' } },
        { stepIndex: 1, plannerResponse: { response: 'Reading auth.js now.' } },
        { stepIndex: 2, plannerResponse: { response: 'Old assistant output at target step' } },
        { stepIndex: 3, userInput: { userResponse: 'Later follow-up beyond target step' } }
      ]
    }
  });

  assert.equal(res.metadataOnly, false);
  assert.equal(res.systemInstruction, 'You are a careful debugger.');
  assert.equal(res.tools.length, 1);
  assert.equal(res.tools[0].name, 'read_file');
  assert.deepEqual(res.messages, [
    { role: 'user', text: 'Inspect auth.js' },
    { role: 'assistant', text: 'Reading auth.js now.' }
  ]);
  assert.equal(res.baseline.ttftMs, 450);
  assert.equal(res.baseline.durationMs, 2200);
  assert.equal(res.baseline.inputTokens, 1200);
  assert.equal(res.baseline.outputTokens, 320);
  assert.equal(res.baseline.costUsd, 0.0062);
});

test('hydrateReplayContext returns metadataOnly notice payload for historical rows without prompt text', () => {
  const res = replayMod.hydrateReplayContext({
    timeline: null,
    turnState: null,
    request: {
      cascadeId: 'old-cid',
      model: 'claude-sonnet-4-5',
      ttftSec: 1.1,
      durationSec: 4.5,
      inputTokens: 5000,
      outputTokens: 600
    }
  });

  assert.equal(res.metadataOnly, true);
  assert.equal(res.messages.length, 1);
  assert.equal(res.messages[0].role, 'user');
  assert.equal(res.messages[0].text, '');
  assert.equal(res.baseline.model, 'claude-sonnet-4-5');
  assert.equal(res.baseline.ttftMs, 1100);
});

test('listReplayModels returns configured active models without exposing raw API keys', () => {
  const secret = 'sk-super-secret-do-not-leak-123456';
  const cfg = buildMockProviderConfig('http://127.0.0.1:9999/v1', secret);
  const models = replayMod.listReplayModels(cfg);

  assert.ok(models.length >= 2);
  const serialized = JSON.stringify(models);
  assert.equal(serialized.includes(secret), false);
  for (const m of models) {
    assert.equal(Object.hasOwn(m, 'key'), false);
    assert.equal(Object.hasOwn(m, 'apiKey'), false);
    assert.ok(m.slug);
    assert.ok(m.label);
  }
});

test('buildReplayGenerationBody redacts secrets across prompts and full outgoing tool schemas when redactSecrets is enabled', () => {
  const bearerFixture = 'fixture-bearer-secret-99887766';
  const apiKeyFixture = 'sk-proj-abc12345678901234567890';
  const anthropicKeyFixture = 'sk-ant-api03-1234567890abcdef1234567890';
  const jwtFixture = 'eyJhbGciOiJIUzI1NiJ9.abcdef123456.sig123';
  const defaultObjSecret = 'raw-nested-api-key-fixture-5544';

  const secretMsg = `Use Bearer ${bearerFixture}, Bearer ${jwtFixture}, and ${apiKeyFixture}`;
  const inputTools = [
    {
      name: 'call_service',
      description: `Calls backend with Bearer ${bearerFixture}`,
      parameters: {
        type: 'object',
        properties: {
          x: {
            type: 'string',
            description: `Pass header Bearer ${bearerFixture}`,
            default: `Bearer ${bearerFixture}`,
            examples: [`Bearer ${bearerFixture}`, apiKeyFixture, 'safe-example']
          },
          nested: {
            type: 'object',
            properties: {
              y: {
                type: 'string',
                description: `Nested JWT ${jwtFixture}`,
                default: {
                  apiKey: defaultObjSecret,
                  header: `Bearer ${bearerFixture}`
                }
              }
            }
          }
        }
      }
    }
  ];

  const redacted = replayMod.buildReplayGenerationBody({
    systemInstruction: `API key ${anthropicKeyFixture}`,
    messages: [{ role: 'user', text: secretMsg }],
    tools: inputTools,
    temperature: 0.3,
    redactSecrets: true
  });

  const serialized = JSON.stringify(redacted.body);
  for (const fixture of [
    bearerFixture,
    apiKeyFixture,
    anthropicKeyFixture,
    jwtFixture,
    defaultObjSecret
  ]) {
    assert.equal(
      serialized.includes(fixture),
      false,
      `serialized replay payload must not contain fixture secret: ${fixture}`
    );
  }
  assert.ok(redacted.redactionStats.total >= 6);
  assert.equal(redacted.body.generationConfig.temperature, 0.3);
  assert.equal(
    redacted.body.tools[0].functionDeclarations[0].parameters.properties.x.examples[2],
    'safe-example'
  );
  assert.equal(
    inputTools[0].parameters.properties.x.description,
    `Pass header Bearer ${bearerFixture}`
  );

  const unredacted = replayMod.buildReplayGenerationBody({
    messages: [{ role: 'user', text: secretMsg }],
    tools: inputTools,
    redactSecrets: false
  });
  assert.equal(unredacted.body.contents[0].parts[0].text, secretMsg);
  assert.equal(
    unredacted.body.tools[0].functionDeclarations[0].parameters.properties.x.description,
    `Pass header Bearer ${bearerFixture}`
  );
  assert.equal(unredacted.redactionStats.total, 0);
});

test('buildReplayGenerationBody preserves field sensitivity across schema defaults, examples, and combinators while keeping metadata and opt-out intact', () => {
  const opaqueSecret = 'opaque-fixture-5544';
  const secondarySecret = 'opaque-token-7788';
  const inputTools = [
    {
      name: 'foo',
      description: 'Calls foo endpoint',
      parameters: {
        type: 'object',
        required: ['apiKey', 'region'],
        properties: {
          apiKey: {
            type: 'string',
            title: 'API Key',
            description: 'API key used to authenticate with foo',
            format: 'password',
            default: opaqueSecret,
            examples: [opaqueSecret]
          },
          authToken: {
            anyOf: [
              {
                type: 'string',
                example: secondarySecret,
                const: secondarySecret
              },
              { type: 'null' }
            ]
          },
          region: {
            type: 'string',
            description: 'Target deployment region',
            default: 'us-central1',
            examples: ['us-central1', 'europe-west1']
          }
        }
      }
    }
  ];

  const redacted = replayMod.buildReplayGenerationBody({
    messages: [{ role: 'user', text: 'hi' }],
    tools: inputTools,
    redactSecrets: true
  });

  const serialized = JSON.stringify(redacted.body);
  assert.equal(
    serialized.includes(opaqueSecret),
    false,
    'serialized replay body must not leak opaque secret from apiKey default/examples'
  );
  assert.equal(
    serialized.includes(secondarySecret),
    false,
    'serialized replay body must not leak opaque secret from combinator example/const'
  );

  const props = redacted.body.tools[0].functionDeclarations[0].parameters.properties;
  assert.equal(props.apiKey.type, 'string');
  assert.equal(props.apiKey.title, 'API Key');
  assert.equal(props.apiKey.description, 'API key used to authenticate with foo');
  assert.equal(props.apiKey.format, 'password');
  assert.equal(props.apiKey.default, '[REDACTED_SECRET]');
  assert.deepEqual(props.apiKey.examples, ['[REDACTED_SECRET]']);
  assert.equal(props.authToken.anyOf[0].type, 'string');
  assert.equal(props.authToken.anyOf[0].example, '[REDACTED_SECRET]');
  assert.equal(props.authToken.anyOf[0].const, '[REDACTED_SECRET]');
  assert.deepEqual(redacted.body.tools[0].functionDeclarations[0].parameters.required, [
    'apiKey',
    'region'
  ]);
  assert.equal(props.region.default, 'us-central1');
  assert.deepEqual(props.region.examples, ['us-central1', 'europe-west1']);
  assert.equal(redacted.redactionStats.total, 4);

  assert.equal(inputTools[0].parameters.properties.apiKey.default, opaqueSecret);
  assert.deepEqual(inputTools[0].parameters.properties.apiKey.examples, [opaqueSecret]);

  const unredacted = replayMod.buildReplayGenerationBody({
    messages: [{ role: 'user', text: 'hi' }],
    tools: inputTools,
    redactSecrets: false
  });
  const unredactedSerialized = JSON.stringify(unredacted.body);
  assert.equal(unredactedSerialized.includes(opaqueSecret), true);
  assert.equal(unredactedSerialized.includes(secondarySecret), true);
  assert.equal(
    unredacted.body.tools[0].functionDeclarations[0].parameters.properties.apiKey.default,
    opaqueSecret
  );
  assert.deepEqual(
    unredacted.body.tools[0].functionDeclarations[0].parameters.properties.apiKey.examples,
    [opaqueSecret]
  );
  assert.equal(unredacted.redactionStats.total, 0);
});

test('custom-generation payload forwards temperature when compatible', () => {
  const p = customGenMod.payload(
    { id: 'gpt-4o', upstreamId: 'gpt-4o', protocol: 'chat', output: 4096 },
    {
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      generationConfig: { temperature: 0.4 }
    },
    true
  );
  assert.equal(p.temperature, 0.4);
});

test('executeReplay streams reasoning, text, tool calls, metrics, and pricing from configured provider', async () => {
  let receivedBody = null;
  let receivedAuth = '';
  const mock = await startMockServer(async (req, res) => {
    receivedAuth = String(req.headers.authorization || '');
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    receivedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(
      'data: ' +
        JSON.stringify({
          model: 'gpt-4o-mini-2026',
          choices: [{ delta: { reasoning_content: 'Step 1: analyze. ' } }]
        }) +
        '\n\n'
    );
    res.write(
      'data: ' +
        JSON.stringify({
          model: 'gpt-4o-mini-2026',
          choices: [{ delta: { content: 'Fixed response.' } }]
        }) +
        '\n\n'
    );
    res.write(
      'data: ' +
        JSON.stringify({
          model: 'gpt-4o-mini-2026',
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_abc',
                    function: { name: 'run_tests', arguments: '{"suite":"replay"}' }
                  }
                ]
              }
            }
          ]
        }) +
        '\n\n'
    );
    res.write(
      'data: ' +
        JSON.stringify({
          model: 'gpt-4o-mini-2026',
          choices: [{ delta: {}, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 }
        }) +
        '\n\n'
    );
    res.write('data: [DONE]\n\n');
    res.end();
  });

  try {
    const cfg = buildMockProviderConfig(mock.url);
    const models = replayMod.listReplayModels(cfg);
    const target = models.find((m) => m.id === 'gpt-4o-mini');
    assert.ok(target);

    const streamedEvents = [];
    const result = await replayMod.executeReplay({
      config: cfg,
      modelRef: target.slug,
      systemInstruction: 'Be concise.',
      messages: [{ role: 'user', text: 'Replay this prompt' }],
      tools: [
        {
          name: 'run_tests',
          description: 'Run test suite',
          parameters: { type: 'object', properties: {} }
        }
      ],
      effort: 'low',
      temperature: 0.2,
      redactSecrets: true,
      onEvent: (evt) => streamedEvents.push(evt)
    });

    assert.equal(result.ok, true);
    assert.equal(result.telemetryTag, 'replay');
    assert.equal(result.text, 'Fixed response.');
    assert.equal(result.reasoning, 'Step 1: analyze. ');
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0].name, 'run_tests');
    assert.deepEqual(result.toolCalls[0].args, { suite: 'replay' });
    assert.equal(result.metrics.inputTokens, 1000);
    assert.equal(result.metrics.outputTokens, 500);
    assert.equal(result.metrics.totalTokens, 1500);
    assert.ok(result.metrics.ttftMs >= 0);
    assert.ok(result.metrics.durationMs >= 0);
    assert.ok(Number.isFinite(result.metrics.costUsd) && result.metrics.costUsd > 0);

    assert.equal(receivedAuth, 'Bearer sk-replay-secret-token-987654321');
    assert.equal(receivedBody.temperature, 0.2);
    assert.equal(receivedBody.reasoning_effort, 'low');
    assert.ok(streamedEvents.some((e) => e.type === 'start'));
    assert.ok(streamedEvents.some((e) => e.type === 'delta' && e.thought));
    assert.ok(streamedEvents.some((e) => e.type === 'delta' && e.text));
    assert.ok(streamedEvents.some((e) => e.type === 'tool_call'));
    assert.ok(streamedEvents.some((e) => e.type === 'done'));
  } finally {
    await mock.close();
  }
});

test('executeReplay sanitizes upstream errors without leaking API keys or bearer tokens', async () => {
  const secret = 'sk-live-secret-key-999988887777';
  const mock = await startMockServer((_req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        error: {
          message: `Invalid key ${secret} with header Bearer eyJhbGciOiJIUzI1NiJ9.leaktoken12345`
        }
      })
    );
  });

  try {
    const cfg = buildMockProviderConfig(mock.url, secret);
    const models = replayMod.listReplayModels(cfg);
    const result = await replayMod.executeReplay({
      config: cfg,
      modelRef: models[0].slug,
      messages: [{ role: 'user', text: 'test error sanitization' }]
    });

    assert.equal(result.ok, false);
    assert.equal(result.cancelled, false);
    assert.equal(result.providerStatus, 401);
    assert.equal(result.error.includes(secret), false);
    assert.equal(result.error.includes('leaktoken12345'), false);
    assert.ok(result.error.includes('[REDACTED]'));
  } finally {
    await mock.close();
  }
});

test('ReplayManager aborts an in-flight replay immediately', async () => {
  let upstreamClosed = false;
  const mock = await startMockServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Starting...' } }] }) + '\n\n'
    );
    req.on('close', () => {
      upstreamClosed = true;
    });
  });

  try {
    const cfg = buildMockProviderConfig(mock.url);
    const models = replayMod.listReplayModels(cfg);
    const manager = replayMod.createReplayManager();

    let gotFirstDelta;
    const firstDeltaPromise = new Promise((resolve) => {
      gotFirstDelta = resolve;
    });

    const runPromise = manager.runForSender('sender-1', {
      replayId: 'rp-abort-test',
      config: cfg,
      modelRef: models[0].slug,
      messages: [{ role: 'user', text: 'Stream slowly' }],
      onEvent: (evt) => {
        if (evt.type === 'delta') gotFirstDelta();
      }
    });

    await firstDeltaPromise;
    assert.equal(manager.hasActive('sender-1'), true);
    const aborted = manager.abortSender('sender-1', 'rp-abort-test');
    assert.equal(aborted, true);

    const res = await runPromise;
    assert.equal(res.ok, false);
    assert.equal(res.cancelled, true);
    assert.equal(manager.hasActive('sender-1'), false);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(upstreamClosed, true);
  } finally {
    await mock.close();
  }
});

test('host capabilities gate requestReplay off in IDE and live hosts, on in desktop', () => {
  const hostTransportSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'host-transport.js'),
    'utf8'
  );
  assert.match(hostTransportSrc, /requestReplay:\s*true/);
  assert.match(hostTransportSrc, /'\/replay-request':\s*'requestReplay'/);
  assert.match(hostTransportSrc, /'\/replay-abort':\s*'requestReplay'/);

  const ideBridgeSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'ide-bridge.js'), 'utf8');
  assert.match(ideBridgeSrc, /requestReplay:\s*false/);

  const liveHostSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'live-host.js'), 'utf8');
  assert.match(liveHostSrc, /requestReplay:\s*false/);
});

test('meter-main.js gates context-meter:replay-request and context-meter:replay-abort with isLocalMainFrameSender', () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'meter-main.js'), 'utf8');
  const reqIdx = mainSrc.indexOf("ipcMain.handle('context-meter:replay-request'");
  assert.ok(reqIdx > 0, 'context-meter:replay-request handler must exist');
  const reqSlice = mainSrc.slice(reqIdx, reqIdx + 260);
  assert.match(reqSlice, /isLocalMainFrameSender\(event\)/);

  const abortIdx = mainSrc.indexOf("ipcMain.handle('context-meter:replay-abort'");
  assert.ok(abortIdx > 0, 'context-meter:replay-abort handler must exist');
  const abortSlice = mainSrc.slice(abortIdx, abortIdx + 260);
  assert.match(abortSlice, /isLocalMainFrameSender\(event\)/);
});

test('renderer replay drawer lifecycle: hydrate, edit, stream, cancel on close', async () => {
  const drawerSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'request-replay-drawer.js'),
    'utf8'
  );
  const sandbox = { window: {}, globalThis: {}, module: { exports: {} } };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(drawerSrc, sandbox);
  const mod = sandbox.AGRequestReplayDrawer;
  assert.ok(mod && typeof mod.createRequestReplayDrawer === 'function');

  function makeEl(tag) {
    const listeners = new Map();
    const attrs = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      get className() {
        return Array.from(classes).join(' ');
      },
      set className(v) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add: (...cs) => cs.filter(Boolean).forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const next = force !== undefined ? Boolean(force) : !classes.has(c);
          if (next) classes.add(c);
          else classes.delete(c);
          return next;
        }
      },
      get options() {
        return el.children.filter((c) => c.tagName === 'OPTION');
      },
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      children: [],
      style: {},
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      appendChild(child) {
        if (child && child._isFragment) {
          for (const c of child.children) {
            c.parentNode = el;
            el.children.push(c);
          }
          child.children = [];
          return child;
        }
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      replaceChildren(...nodes) {
        el.children = [];
        for (const n of nodes) el.appendChild(n);
      },
      replaceWith(next) {
        if (!el.parentNode) return;
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) {
          next.parentNode = el.parentNode;
          el.parentNode.children[idx] = next;
        }
      },
      remove() {
        if (!el.parentNode) return;
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      dispatch(type, ev = {}) {
        for (const fn of listeners.get(type) || []) fn(ev);
      },
      querySelector(sel) {
        const attrMatch = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(sel);
        const tagMatch = /^[a-z]+$/i.test(sel) ? sel.toUpperCase() : null;
        const idMatch = sel.startsWith('#') ? sel.slice(1) : null;
        const visit = (node) => {
          for (const ch of node.children || []) {
            if (idMatch && ch.id === idMatch) return ch;
            if (tagMatch && ch.tagName === tagMatch) return ch;
            if (attrMatch) {
              const val = ch.getAttribute(attrMatch[1]);
              if (val !== null && (attrMatch[2] === undefined || val === attrMatch[2])) return ch;
            }
            const nested = visit(ch);
            if (nested) return nested;
          }
          return null;
        };
        return visit(el);
      }
    };
    return el;
  }

  const fakeDoc = {
    head: makeEl('head'),
    body: makeEl('body'),
    createElement: (tag) => makeEl(tag),
    createDocumentFragment: () => ({
      _isFragment: true,
      children: [],
      appendChild(c) {
        this.children.push(c);
        return c;
      }
    })
  };

  let eventHandler = null;
  let abortedReplayId = '';
  let resolveExec = null;
  const drawer = mod.createRequestReplayDrawer({
    document: fakeDoc,
    window: { addEventListener() {}, removeEventListener() {} },
    mountRoot: fakeDoc.body,
    lang: 'en',
    theme: 'dark',
    listModels: async () => ({
      ok: true,
      models: [
        {
          slug: 'cv-gpt4o',
          id: 'gpt-4o',
          upstreamId: 'gpt-4o',
          label: 'GPT-4o',
          providerName: 'OpenAI'
        }
      ]
    }),
    executeReplay: (payload) =>
      new Promise((resolve) => {
        resolveExec = { payload, resolve };
      }),
    abortReplay: async ({ replayId }) => {
      abortedReplayId = replayId;
      return { ok: true, aborted: true };
    },
    onReplayEvent: (cb) => {
      eventHandler = cb;
      return () => {
        eventHandler = null;
      };
    }
  });

  await drawer.open({
    source: 'ledger',
    hydrated: {
      systemInstruction: 'Be helpful.',
      messages: [{ role: 'user', text: 'Original prompt' }],
      tools: [],
      metadataOnly: false,
      baseline: {
        modelLabel: 'GPT-4o',
        ttftMs: 500,
        durationMs: 1800,
        inputTokens: 100,
        outputTokens: 40,
        costUsd: 0.001
      }
    }
  });

  assert.equal(drawer.getState().open, true);
  assert.equal(drawer.getState().selectedModel, 'cv-gpt4o');
  assert.equal(drawer.getState().messages[0].text, 'Original prompt');

  const runPromise = drawer.runReplay();
  assert.equal(drawer.getState().running, true);
  const activeId = drawer.getState().activeReplayId;
  eventHandler({ replayId: activeId, type: 'delta', text: 'Hello ', ttftMs: 120 });
  assert.equal(drawer.getState().streamText, 'Hello ');

  await drawer.close();
  assert.equal(abortedReplayId, activeId);
  assert.equal(drawer.getState().open, false);
  assert.equal(drawer.getState().running, false);

  resolveExec.resolve({ ok: false, cancelled: true });
  await runPromise;
  drawer.dispose();
});

test('requests-table and execution-trace expose Replay entry buttons wired to callbacks', () => {
  const reqTableSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'requests-table.js'),
    'utf8'
  );
  assert.match(reqTableSrc, /data-rt-replay-request/);
  assert.match(reqTableSrc, /options\.onReplayRequest/);

  const traceSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'execution-trace.js'),
    'utf8'
  );
  assert.match(traceSrc, /data-om-trace-replay/);
  assert.match(traceSrc, /st\.opts\.onReplayEvent/);
});

test('runtime-manifest includes request-replay.js and a clean staged INSTALL_ADDITIONS installation runs meter-main IPC setup', () => {
  assert.equal(runtimeManifest.CORE_DESKTOP_INSTALL_FILES.includes('request-replay.js'), true);
  assert.equal(runtimeManifest.CORE_SHARED_RUNTIME_FILES.includes('request-replay.js'), false);
  assert.equal(runtimeManifest.VSCODE_RUNTIME_FILES.includes('request-replay.js'), false);
  assert.equal(runtimeManifest.INSTALL_ADDITIONS.includes('request-replay.js'), true);
  assert.equal(runtimeManifest.RESTORE_ADDITIONS.includes('request-replay.js'), true);
  assert.equal(runtimeManifest.LIVE_RUNTIME_FILES.includes('request-replay.js'), true);
  assert.equal(runtimeManifest.NATIVE_PLUGIN_FILES.includes('request-replay.js'), true);
  assert.equal(runtimeManifest.COMMON_FILES.includes('request-replay.js'), true);

  const installDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-replay-manifest-'));
  const libDir = path.join(__dirname, '..', 'lib');
  try {
    for (const fileName of runtimeManifest.INSTALL_ADDITIONS) {
      fs.copyFileSync(path.join(libDir, fileName), path.join(installDir, fileName));
    }

    const installedMain = require(path.join(installDir, 'meter-main.js'));
    assert.equal(typeof installedMain.registerMeterIpcHandlers, 'function');

    const handlers = new Map();
    installedMain.registerMeterIpcHandlers({
      handle(channel, handler) {
        handlers.set(channel, handler);
      }
    });

    assert.equal(typeof handlers.get('context-meter:replay-request'), 'function');
    assert.equal(typeof handlers.get('context-meter:replay-abort'), 'function');
  } finally {
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(installDir)) {
        delete require.cache[key];
      }
    }
    fs.rmSync(installDir, { recursive: true, force: true });
  }
});

test('renderer replay drawer guards async resolve and reject completions by request ID (cancel A -> start B -> settle A)', async () => {
  const drawerSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'request-replay-drawer.js'),
    'utf8'
  );
  const sandbox = { window: {}, globalThis: {}, module: { exports: {} } };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(drawerSrc, sandbox);
  const mod = sandbox.AGRequestReplayDrawer;

  function makeEl(tag) {
    const listeners = new Map();
    const attrs = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      get className() {
        return Array.from(classes).join(' ');
      },
      set className(v) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add: (...cs) => cs.filter(Boolean).forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const next = force !== undefined ? Boolean(force) : !classes.has(c);
          if (next) classes.add(c);
          else classes.delete(c);
          return next;
        }
      },
      get options() {
        return el.children.filter((c) => c.tagName === 'OPTION');
      },
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      children: [],
      style: {},
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      appendChild(child) {
        if (child && child._isFragment) {
          for (const c of child.children) {
            c.parentNode = el;
            el.children.push(c);
          }
          child.children = [];
          return child;
        }
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      replaceChildren(...nodes) {
        el.children = [];
        for (const n of nodes) el.appendChild(n);
      },
      replaceWith(next) {
        if (!el.parentNode) return;
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) {
          next.parentNode = el.parentNode;
          el.parentNode.children[idx] = next;
        }
      },
      remove() {
        if (!el.parentNode) return;
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      querySelector() {
        return null;
      }
    };
    return el;
  }

  const fakeDoc = {
    head: makeEl('head'),
    body: makeEl('body'),
    createElement: (tag) => makeEl(tag),
    createDocumentFragment: () => ({
      _isFragment: true,
      children: [],
      appendChild(c) {
        this.children.push(c);
        return c;
      }
    })
  };

  let eventHandler = null;
  const pendingCalls = [];
  const drawer = mod.createRequestReplayDrawer({
    document: fakeDoc,
    window: { addEventListener() {}, removeEventListener() {} },
    mountRoot: fakeDoc.body,
    lang: 'en',
    theme: 'dark',
    listModels: async () => ({
      ok: true,
      models: [
        {
          slug: 'cv-gpt4o',
          id: 'gpt-4o',
          upstreamId: 'gpt-4o',
          label: 'GPT-4o',
          providerName: 'OpenAI'
        }
      ]
    }),
    executeReplay: (payload) =>
      new Promise((resolve, reject) => {
        pendingCalls.push({ payload, resolve, reject });
      }),
    abortReplay: async () => ({ ok: true, aborted: true }),
    onReplayEvent: (cb) => {
      eventHandler = cb;
      return () => {
        eventHandler = null;
      };
    }
  });

  await drawer.open({
    source: 'ledger',
    hydrated: {
      systemInstruction: 'Be concise.',
      messages: [{ role: 'user', text: 'Test race' }],
      tools: [],
      metadataOnly: false,
      baseline: {}
    }
  });

  const runA = drawer.runReplay();
  const idA = drawer.getState().activeReplayId;
  assert.equal(pendingCalls.length, 1);
  await drawer.abortActiveReplay();
  assert.equal(drawer.getState().running, false);
  assert.equal(drawer.getState().activeReplayId, '');

  const runB = drawer.runReplay();
  const idB = drawer.getState().activeReplayId;
  assert.notEqual(idB, idA);
  assert.equal(drawer.getState().running, true);
  assert.equal(pendingCalls.length, 2);

  pendingCalls[0].resolve({ ok: false, cancelled: true });
  await runA;
  assert.equal(drawer.getState().running, true);
  assert.equal(drawer.getState().activeReplayId, idB);

  eventHandler({ replayId: idB, type: 'delta', text: 'Stream B chunk', ttftMs: 42 });
  assert.equal(drawer.getState().streamText, 'Stream B chunk');

  await drawer.abortActiveReplay();
  const runC = drawer.runReplay();
  const idC = drawer.getState().activeReplayId;
  assert.notEqual(idC, idB);
  assert.equal(drawer.getState().running, true);

  pendingCalls[1].reject(new Error('Stale B network failure'));
  await runB;
  assert.equal(drawer.getState().running, true);
  assert.equal(drawer.getState().activeReplayId, idC);
  assert.equal(drawer.getState().errorText, '');

  eventHandler({ replayId: idC, type: 'delta', text: 'Stream C chunk', ttftMs: 35 });
  assert.equal(drawer.getState().streamText, 'Stream C chunk');

  pendingCalls[2].resolve({ ok: true, text: 'Stream C chunk', metrics: { ttftMs: 35 } });
  await runC;
  assert.equal(drawer.getState().running, false);
  assert.equal(drawer.getState().activeReplayId, '');
  assert.equal(drawer.getState().streamText, 'Stream C chunk');

  drawer.dispose();
});

test('replay and annotations follow the active locale, including non-builtin dictionaries', () => {
  const renderer = path.join(__dirname, '..', 'src', 'renderer');
  const packs = {};
  for (const file of fs.readdirSync(path.join(renderer, 'locales'))) {
    if (!file.endsWith('.json')) continue;
    packs[file.slice(0, -5)] = JSON.parse(
      fs.readFileSync(path.join(renderer, 'locales', file), 'utf8')
    );
  }
  const sandbox = { console, PANEL_LOCALE_BUNDLES: packs };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  for (const file of ['i18n.js', 'request-replay-drawer.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(renderer, file), 'utf8'), sandbox);
  }
  const drawer = sandbox.AGRequestReplayDrawer;
  for (const [lang, copy] of Object.entries(drawer.REPLAY_DRAWER_I18N)) {
    assert.equal(drawer.resolveReplayCopy(lang).title, copy.title);
  }
  for (const [lang, pack] of Object.entries(packs)) {
    const copy = drawer.resolveReplayCopy(lang);
    for (const key of Object.keys(drawer.REPLAY_DRAWER_I18N.en)) {
      assert.ok(copy[key], lang + '/' + key);
      assert.equal(copy[key], pack['requestReplay.' + key], lang + '/' + key);
    }
    assert.equal(sandbox.__AG_T_FOR_LANG__(lang, 'reqTable.annRating'), pack['reqTable.annRating']);
  }
});

test('validateReplayAction whitelist, default secret redaction, output token cap, and total tools byte limit', () => {
  assert.deepEqual(replayMod.validateReplayAction('list-models'), {
    ok: true,
    action: 'list-models'
  });
  assert.deepEqual(replayMod.validateReplayAction('hydrate-context'), {
    ok: true,
    action: 'hydrate-context'
  });
  assert.deepEqual(replayMod.validateReplayAction('execute'), {
    ok: true,
    action: 'execute'
  });
  const badAct = replayMod.validateReplayAction('arbitrary-exec');
  assert.equal(badAct.ok, false);
  assert.equal(badAct.code, 'REPLAY_UNSUPPORTED_ACTION');
  const emptyAct = replayMod.validateReplayAction('');
  assert.equal(emptyAct.ok, false);
  assert.equal(emptyAct.code, 'REPLAY_UNSUPPORTED_ACTION');

  const sampleSecret = 'sk-proj-abcdefghijklmnopqrstuvwxyz1234567890ABCDEF';
  const defaultBody = replayMod.buildReplayGenerationBody({
    systemInstruction: `System key ${sampleSecret}`,
    messages: [{ role: 'user', text: `User key ${sampleSecret}` }],
    maxOutputTokens: 999999
  });
  assert.equal(
    JSON.stringify(defaultBody.body).includes(sampleSecret),
    false,
    'Omitting redactSecrets must redact secrets by default'
  );
  assert.ok(defaultBody.redactionStats.total >= 2);
  assert.equal(
    defaultBody.body.generationConfig.maxOutputTokens,
    replayMod.MAX_REPLAY_OUTPUT_TOKENS
  );

  const oversizedTools = Array.from({ length: 40 }, (_, i) => ({
    name: `tool_${i}`,
    description: 'd'.repeat(4000),
    parameters: {
      type: 'object',
      properties: {
        payload: { type: 'string', description: 'p'.repeat(6000) }
      }
    }
  }));
  assert.throws(
    () =>
      replayMod.buildReplayGenerationBody({
        messages: [{ role: 'user', text: 'hi' }],
        tools: oversizedTools
      }),
    (err) => err && err.code === 'REPLAY_TOOLS_TOO_LARGE'
  );
});

test('executeReplay enforces absolute deadline on slow trickle responses and replayManager.abortAll cleans active sessions', async () => {
  const trickleTimers = new Set();
  const srv = await startMockServer((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'chatcmpl-slow',
          choices: [{ index: 0, delta: { content: 'chunk ' }, finish_reason: null }]
        }) +
        '\n\n'
    );
    const iv = setInterval(() => {
      if (res.destroyed) {
        clearInterval(iv);
        trickleTimers.delete(iv);
        return;
      }
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-slow',
            choices: [{ index: 0, delta: { content: 'more ' }, finish_reason: null }]
          }) +
          '\n\n'
      );
    }, 25);
    trickleTimers.add(iv);
    res.on('close', () => {
      clearInterval(iv);
      trickleTimers.delete(iv);
    });
  });

  try {
    const cfg = buildMockProviderConfig(srv.url);
    const modelSlug = replayMod.listReplayModels(cfg)[0].slug;
    const events = [];
    const res = await replayMod.executeReplay({
      config: cfg,
      modelRef: modelSlug,
      messages: [{ role: 'user', text: 'Slow stream deadline check' }],
      deadlineMs: 90,
      onEvent: (e) => events.push(e)
    });
    assert.equal(res.ok, false);
    assert.equal(res.timedOut, true);
    assert.equal(res.code, 'REPLAY_DEADLINE_EXCEEDED');
    assert.equal(res.cancelled, false);
    assert.ok(events.some((e) => e.type === 'error' && e.code === 'REPLAY_DEADLINE_EXCEEDED'));

    const mgr = replayMod.createReplayManager();
    const runPromise = mgr.runForSender('sender-1', {
      config: cfg,
      modelRef: modelSlug,
      messages: [{ role: 'user', text: 'Abort all check' }],
      deadlineMs: 5000
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(mgr.hasActive('sender-1'), true);
    assert.equal(mgr.abortAll(), 1);
    assert.equal(mgr.hasActive('sender-1'), false);
    const aborted = await runPromise;
    assert.equal(aborted.ok, false);
    assert.equal(aborted.cancelled, true);
  } finally {
    for (const iv of trickleTimers) clearInterval(iv);
    trickleTimers.clear();
    srv.server.closeAllConnections?.();
    await srv.close();
  }
});

function deferredReplay() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createReplayDrawerHarness(options = {}) {
  const drawerSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'request-replay-drawer.js'),
    'utf8'
  );
  const sandbox = {
    window: {},
    globalThis: {},
    module: { exports: {} },
    setTimeout,
    clearTimeout,
    Event: class MockEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  if (options.metricsSpec) sandbox.__AGMetricsSpec = options.metricsSpec;
  vm.runInNewContext(drawerSrc, sandbox);
  const mod = sandbox.AGRequestReplayDrawer;

  const fakeDoc = {
    activeElement: null,
    head: null,
    body: null,
    createElement: (tag) => makeEl(tag),
    createDocumentFragment: () => ({
      _isFragment: true,
      children: [],
      appendChild(c) {
        this.children.push(c);
        return c;
      }
    }),
    addEventListener() {},
    removeEventListener() {}
  };

  function makeEl(tag) {
    const listeners = new Map();
    const attrs = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      get className() {
        return Array.from(classes).join(' ');
      },
      set className(v) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add: (...cs) => cs.filter(Boolean).forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const next = force !== undefined ? Boolean(force) : !classes.has(c);
          if (next) classes.add(c);
          else classes.delete(c);
          return next;
        }
      },
      get options() {
        return el.children.filter((c) => c.tagName === 'OPTION');
      },
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      tabIndex: 0,
      scrollTop: 0,
      scrollHeight: 0,
      selectionStart: 0,
      selectionEnd: 0,
      selectionDirection: 'none',
      children: [],
      style: {},
      focus() {
        fakeDoc.activeElement = el;
      },
      setSelectionRange(start, end, dir = 'none') {
        el.selectionStart = start;
        el.selectionEnd = end;
        el.selectionDirection = dir;
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, right: 200, bottom: 32, width: 200, height: 32 };
      },
      contains(node) {
        let cur = node;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      appendChild(child) {
        if (child && child._isFragment) {
          for (const c of child.children) {
            c.parentNode = el;
            el.children.push(c);
          }
          child.children = [];
          return child;
        }
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      replaceChildren(...nodes) {
        let cur = fakeDoc.activeElement;
        while (cur) {
          if (cur === el) {
            fakeDoc.activeElement = fakeDoc.body;
            break;
          }
          cur = cur.parentNode;
        }
        el.children = [];
        el.scrollTop = 0;
        for (const n of nodes) el.appendChild(n);
      },
      replaceWith(next) {
        if (!el.parentNode) return;
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) {
          next.parentNode = el.parentNode;
          el.parentNode.children[idx] = next;
        }
      },
      remove() {
        if (!el.parentNode) return;
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      dispatch(type, ev = {}) {
        for (const fn of listeners.get(type) || []) fn({ target: el, ...ev });
      },
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn({ target: el, ...ev });
        return true;
      },
      querySelector(sel) {
        const attrMatch = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(sel);
        const tagMatch = /^[a-z]+$/i.test(sel) ? sel.toUpperCase() : null;
        const classMatch = sel.startsWith('.') ? sel.slice(1) : null;
        const idMatch = sel.startsWith('#') ? sel.slice(1) : null;
        const visit = (node) => {
          for (const ch of node.children || []) {
            if (idMatch && ch.id === idMatch) return ch;
            if (tagMatch && ch.tagName === tagMatch) return ch;
            if (classMatch && ch.classList.contains(classMatch)) return ch;
            if (attrMatch) {
              const val = ch.getAttribute(attrMatch[1]);
              if (val !== null && (attrMatch[2] === undefined || val === attrMatch[2])) return ch;
            }
            const nested = visit(ch);
            if (nested) return nested;
          }
          return null;
        };
        return visit(el);
      }
    };
    return el;
  }

  fakeDoc.head = makeEl('head');
  fakeDoc.body = makeEl('body');

  let eventHandler = null;
  const fakeWin = options.window || { addEventListener() {}, removeEventListener() {} };
  const drawer = mod.createRequestReplayDrawer({
    document: fakeDoc,
    window: fakeWin,
    mountRoot: fakeDoc.body,
    lang: options.lang || 'en',
    theme: options.theme || 'dark',
    diffThrottleMs: options.diffThrottleMs,
    listModels: options.listModels,
    executeReplay: options.executeReplay,
    abortReplay: options.abortReplay || (async () => ({ ok: true, aborted: true })),
    onReplayEvent: (cb) => {
      eventHandler = cb;
      return () => {
        eventHandler = null;
      };
    }
  });

  return {
    mod,
    drawer,
    fakeDoc,
    emitReplayEvent: (evt) => eventHandler && eventHandler(evt)
  };
}

test('hydrateReplayContext preserves all 4 turns when stepIndex is null/non-integer and filters to step 0 when stepIndex is 0', () => {
  const turnState = {
    systemInstruction: { parts: [{ text: 'System rule 1' }, { text: 'System rule 2' }] },
    steps: [
      { stepIndex: 0, userInput: { items: [{ text: 'Turn 0 user' }] } },
      { stepIndex: 1, plannerResponse: { response: 'Turn 1 assistant' } },
      { stepIndex: 2, userInput: { items: [{ text: 'Turn 2 user' }] } },
      { stepIndex: 3, plannerResponse: { response: 'Turn 3 assistant' } }
    ]
  };

  for (const invalidStep of [null, undefined, '', '   ', false, true, -1, 1.5, {}, '1e2', '0x10', '+1', '1.0']) {
    const res = replayMod.hydrateReplayContext({
      turnState,
      stepIndex: invalidStep,
      request: { cascadeId: 'cid-multi', stepIndex: invalidStep, model: 'gpt-4o' }
    });
    assert.equal(res.metadataOnly, false);
    assert.equal(res.stepIndex, null);
    assert.equal(res.baseline.stepIndex, null);
    assert.equal(res.systemInstruction, 'System rule 1\nSystem rule 2');
    assert.deepEqual(res.messages, [
      { role: 'user', text: 'Turn 0 user' },
      { role: 'assistant', text: 'Turn 1 assistant' },
      { role: 'user', text: 'Turn 2 user' },
      { role: 'assistant', text: 'Turn 3 assistant' }
    ]);
  }

  const stepZeroUser = replayMod.hydrateReplayContext({
    turnState,
    stepIndex: 0,
    request: { cascadeId: 'cid-multi', stepIndex: 0, model: 'gpt-4o' }
  });
  assert.equal(stepZeroUser.stepIndex, 0);
  assert.equal(stepZeroUser.baseline.stepIndex, 0);
  assert.deepEqual(stepZeroUser.messages, [{ role: 'user', text: 'Turn 0 user' }]);
});

test('context-meter:replay-request hydrate-context IPC action loads host data, preserves local origin guard, and hydrates via request-replay.js', async () => {
  const meterMain = require('../lib/meter-main');
  const handlers = new Map();
  let timelineCalls = 0;
  let turnStateCalls = 0;

  meterMain.registerMeterIpcHandlers(
    {
      handle(channel, handler) {
        handlers.set(channel, handler);
      }
    },
    {
      collectSessionTimelineAsync: async (cid) => {
        timelineCalls += 1;
        return {
          cascadeId: cid,
          systemPrompt: 'Timeline fallback system prompt',
          turns: [{ stepIndex: 0, userPrompt: 'Timeline user turn' }]
        };
      },
      collectTurnState: async (_origin, cid) => {
        turnStateCalls += 1;
        return {
          cascadeId: cid,
          systemInstruction: { parts: [{ text: 'Host structured system prompt' }] },
          steps: [
            { stepIndex: 0, userInput: { items: [{ text: 'Host turn 0' }] } },
            { stepIndex: 1, plannerResponse: { response: 'Host turn 1' } },
            { stepIndex: 2, userInput: { items: [{ text: 'Host turn 2' }] } },
            { stepIndex: 3, plannerResponse: { response: 'Host turn 3' } }
          ]
        };
      }
    }
  );

  const replayHandler = handlers.get('context-meter:replay-request');
  assert.equal(typeof replayHandler, 'function');

  await assert.rejects(
    () =>
      replayHandler(
        {
          senderFrame: { url: 'https://evil.example.com/', parent: null },
          sender: { getURL: () => 'https://evil.example.com/', mainFrame: null }
        },
        { action: 'hydrate-context', cascadeId: 'cid-host' }
      ),
    /仅允许本机主聊天窗口/
  );

  const localFrame = { url: 'http://127.0.0.1:43123/index.html', parent: null };
  const localEvent = {
    senderFrame: localFrame,
    sender: {
      id: 42,
      mainFrame: localFrame,
      getURL: () => localFrame.url
    }
  };

  const res = await replayHandler(localEvent, {
    action: 'hydrate-context',
    cascadeId: 'cid-host',
    stepIndex: null,
    request: { cascadeId: 'cid-host', stepIndex: null, model: 'gpt-4o' }
  });
  assert.equal(res.ok, true);
  assert.equal(timelineCalls, 1);
  assert.equal(turnStateCalls, 1);
  assert.equal(res.hydrated.metadataOnly, false);
  assert.equal(res.hydrated.stepIndex, null);
  assert.equal(res.hydrated.systemInstruction, 'Host structured system prompt');
  assert.equal(res.hydrated.messages.length, 4);

  const resWithFallback = await replayHandler(localEvent, {
    action: 'hydrate-context',
    cascadeId: 'cid-host',
    stepIndex: 0,
    request: { cascadeId: 'cid-host', stepIndex: 0, model: 'gpt-4o' },
    fallbackTimeline: { turns: [{ stepIndex: 0, userPrompt: 'Fallback turn' }] }
  });
  assert.equal(resWithFallback.ok, true);
  assert.equal(timelineCalls, 1);
  assert.equal(turnStateCalls, 2);
  assert.equal(resWithFallback.hydrated.stepIndex, 0);
  assert.deepEqual(resWithFallback.hydrated.messages, [{ role: 'user', text: 'Host turn 0' }]);

  const resLongCid = await replayHandler(localEvent, {
    action: 'hydrate-context',
    cascadeId: 'a'.repeat(257)
  });
  assert.equal(resLongCid.ok, false);
  assert.equal(resLongCid.error, 'invalid_cascade_id');
  assert.equal(timelineCalls, 1);
  assert.equal(turnStateCalls, 2);
});

test('shared replay telemetry normalization, ledger costUSD preservation, and missing-usage null semantics', async () => {
  const metricsSpec = require('../lib/meter-metrics-spec');
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'main.js'), 'utf8');
  const fnStart = mainSrc.indexOf('function openRequestReplayFromLedger(payload = {})');
  const fnEnd = mainSrc.indexOf('function openRequestReplayFromTrace(payload = {})', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const ledgerEntrySrc = mainSrc.slice(fnStart, fnEnd);
  assert.equal(ledgerEntrySrc.includes('costDetail.totalCost'), false);
  assert.match(ledgerEntrySrc, /costDetail\.costUSD/);

  const includedCacheReq = {
    model: 'claude-sonnet-4-5',
    inputTokens: 10000,
    cacheReadTokens: 8000,
    outputTokens: 500,
    inputIncludesCache: true,
    costUSD: 0.0425
  };
  const backendBaseline = replayMod.buildBaselineMetrics(includedCacheReq);
  assert.equal(backendBaseline.inputTokens, 2000);
  assert.equal(backendBaseline.cacheReadTokens, 8000);
  assert.equal(backendBaseline.outputTokens, 500);
  assert.equal(backendBaseline.totalTokens, 10500);
  assert.equal(backendBaseline.costUsd, 0.0425);

  const { mod: drawerMod, drawer } = createReplayDrawerHarness({
    metricsSpec,
    listModels: async () => ({
      ok: true,
      models: [{ slug: 'cv-gpt4o', id: 'gpt-4o', upstreamId: 'gpt-4o', label: 'GPT-4o' }]
    }),
    executeReplay: async () => ({
      ok: true,
      text: 'No usage metadata',
      reasoning: '',
      toolCalls: [],
      metrics: metricsSpec.normalizeReplayExecutionMetrics({
        model: 'cv-gpt4o',
        durationMs: 120,
        ttftMs: null,
        usage: null
      })
    })
  });

  const rendererHydrated = drawerMod.hydrateReplayPayloadFromData({ request: includedCacheReq });
  assert.deepEqual(rendererHydrated.baseline, backendBaseline);

  await drawer.open({
    source: 'ledger',
    baseline: { inputTokens: 1200, outputTokens: null, costUsd: 0.0425 },
    hydrated: {
      systemInstruction: '',
      messages: [{ role: 'user', text: 'Test' }],
      tools: [],
      metadataOnly: false,
      baseline: { inputTokens: 10000, cacheReadTokens: 8000, outputTokens: 500, inputIncludesCache: true }
    }
  });
  assert.equal(drawer.getState().baseline.inputTokens, 1200);
  assert.equal(drawer.getState().baseline.outputTokens, 500);
  assert.equal(drawer.getState().baseline.costUsd, 0.0425);

  await drawer.runReplay();
  const table = drawer.elements.panel.querySelector('.ag-replay-compare-table');
  const tbody = table.querySelector('tbody');
  const rows = tbody.children.map((tr) => tr.children.map((td) => td.textContent));
  assert.equal(rows.find((r) => r[0] === 'TTFT')[2], '—');
  assert.equal(rows.find((r) => r[0] === 'Input / Output Tokens')[2], '—');
  assert.equal(rows.find((r) => r[0] === 'Estimated Cost')[2], '—');

  drawer.dispose();
});

test('renderer replay drawer sequence guards, model-load Retry, persistent alert banner, and focus/scroll preservation', async () => {
  const listCalls = [];
  const { drawer, fakeDoc, emitReplayEvent } = createReplayDrawerHarness({
    listModels: () => {
      const d = deferredReplay();
      listCalls.push(d);
      return d.promise;
    },
    executeReplay: async () => ({ ok: false, error: 'Upstream 502 Bad Gateway' })
  });

  const hydrateA = deferredReplay();
  const hydrateB = deferredReplay();
  const openA = drawer.open({ source: 'ledger', baseline: { model: 'model-a' }, hydrate: () => hydrateA.promise });
  const openB = drawer.open({ source: 'trace', baseline: { model: 'model-b' }, hydrate: () => hydrateB.promise });

  listCalls[0].resolve({ ok: true, models: [{ slug: 'model-a', id: 'model-a', upstreamId: 'model-a', label: 'Model A' }] });
  hydrateA.resolve({ systemInstruction: 'Sys A', messages: [{ role: 'user', text: 'Prompt A' }], tools: [], metadataOnly: false, baseline: { model: 'model-a' } });
  await openA;
  assert.equal(drawer.getState().loadingContext, true);
  assert.equal(drawer.getState().baseline.model, 'model-b');

  listCalls[1].resolve({ ok: false, models: [], error: 'config_read_failed' });
  hydrateB.resolve({ systemInstruction: 'Sys B', messages: [{ role: 'user', text: 'Draft prompt' }], tools: [], metadataOnly: false, baseline: { model: 'model-b' } });
  await openB;

  const { panel, alertBanner, body } = drawer.elements;
  assert.equal(alertBanner.getAttribute('role'), 'alert');
  assert.equal(panel.children[1], alertBanner);
  assert.ok(body.querySelector('[data-ag-replay-models-error]'));

  body.scrollTop = 210;
  const reloadP = drawer.reloadModels();
  const msgTa = body.querySelector('[data-ag-replay-msg-index="0"]');
  msgTa.focus();
  msgTa.setSelectionRange(2, 7, 'forward');
  listCalls[2].resolve({ ok: true, models: [{ slug: 'model-b', id: 'model-b', upstreamId: 'model-b', label: 'Model B' }] });
  await reloadP;

  const nextMsgTa = body.querySelector('[data-ag-replay-msg-index="0"]');
  assert.equal(fakeDoc.activeElement, nextMsgTa);
  assert.equal(nextMsgTa.selectionStart, 2);
  assert.equal(nextMsgTa.selectionEnd, 7);
  assert.equal(body.scrollTop, 210);
  assert.equal(body.querySelector('[data-ag-replay-models-error]'), null);

  await drawer.runReplay();
  assert.equal(alertBanner.hidden, false);
  assert.equal(alertBanner.children[0].textContent, 'Upstream 502 Bad Gateway');
  assert.equal(body.scrollTop, 210);
  alertBanner.querySelector('[data-ag-replay-error-dismiss]').dispatch('click');
  assert.equal(alertBanner.hidden, true);
  void emitReplayEvent;

  drawer.dispose();
});

test('ReplayManager enforces 4-replay cap with REPLAY_CONCURRENCY_LIMIT and supports split-pane comparison and inline diff', async () => {
  const openStreams = new Map();
  const mock = await startMockServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const tag = parsed?.messages?.find((m) => m.role === 'user')?.content || 'unknown';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: `start:${tag}` } }] }) + '\n\n');
    openStreams.set(tag, res);
  });

  try {
    const cfg = buildMockProviderConfig(mock.url);
    const models = replayMod.listReplayModels(cfg);
    const manager = replayMod.createReplayManager();
    const startedTags = new Map();
    const waitStarted = (tag) =>
      new Promise((resolve) => {
        if (startedTags.get(tag) === true) return resolve();
        startedTags.set(tag, resolve);
      });
    const launch = (replayId, tag) =>
      manager.runForSender('win-split', {
        replayId,
        config: cfg,
        modelRef: models[0].slug,
        messages: [{ role: 'user', text: tag }],
        onEvent: (evt) => {
          if (evt.type === 'delta') {
            const cb = startedTags.get(tag);
            if (typeof cb === 'function') cb();
            startedTags.set(tag, true);
          }
        }
      });

    const p1 = launch('rp-1', 't1');
    const p2 = launch('rp-2', 't2');
    const p3 = launch('rp-3', 't3');
    const p4 = launch('rp-4', 't4');
    await Promise.all([waitStarted('t1'), waitStarted('t2'), waitStarted('t3'), waitStarted('t4')]);

    assert.equal(manager.getActiveCount('win-split'), 4);
    const p5Res = await manager.runForSender('win-split', {
      replayId: 'rp-5',
      config: cfg,
      modelRef: models[0].slug,
      messages: [{ role: 'user', text: 't5' }]
    });
    assert.equal(p5Res.ok, false);
    assert.equal(p5Res.code, 'REPLAY_CONCURRENCY_LIMIT');

    assert.equal(manager.hasActive('win-split', '   '), false);
    assert.equal(manager.abortSender('win-split', '   '), false);
    assert.equal(manager.abortSender('win-split', 'rp-2'), true);
    assert.equal((await p2).cancelled, true);
    assert.equal(manager.getActiveCount('win-split'), 3);

    assert.equal(manager.abortSender('win-split'), true);
    await Promise.all([p1, p3, p4]);
    assert.equal(manager.getActiveCount('win-split'), 0);

    // Split-pane drawer + inline diff + typography guard (no font-weight >= 600 or bold)
    const drawerSrc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'renderer', 'request-replay-drawer.js'),
      'utf8'
    );
    assert.doesNotMatch(drawerSrc, /font-weight\s*:\s*(?:[6-9]\d\d|bold|bolder)\b/i);

    const execCalls = [];
    const { mod: drawerMod, drawer, emitReplayEvent } = createReplayDrawerHarness({
      diffThrottleMs: 0,
      listModels: async () => ({
        ok: true,
        models: [
          { slug: 'cv-gpt4o', id: 'gpt-4o', upstreamId: 'gpt-4o', label: 'GPT-4o', providerName: 'OpenAI' },
          { slug: 'cv-mini', id: 'gpt-4o-mini', upstreamId: 'gpt-4o-mini', label: 'GPT-4o Mini', providerName: 'OpenAI' }
        ]
      }),
      executeReplay: (payload) => new Promise((resolve) => execCalls.push({ payload, resolve }))
    });

    assert.deepEqual(structuredClone(drawerMod.computeLineDiff('a\nold\nc', 'a\nnew\nc')), [
      { type: 'eq', text: 'a' },
      { type: 'del', text: 'old' },
      { type: 'add', text: 'new' },
      { type: 'eq', text: 'c' }
    ]);

    await drawer.open({
      source: 'ledger',
      hydrated: {
        systemInstruction: 'Shared sys',
        messages: [{ role: 'user', text: 'Compare outputs' }],
        tools: [],
        metadataOnly: false,
        baselineResponseText: 'Line 1\nOld line 2',
        baseline: { modelLabel: 'GPT-4o', ttftMs: 400, durationMs: 1200, inputTokens: 100, outputTokens: 50, costUsd: 0.002 }
      }
    });

    const paneB = drawer.addVariantPane({
      customPromptEnabled: true,
      systemInstruction: 'Custom B',
      messages: [{ role: 'user', text: 'B prompt' }]
    });
    assert.ok(paneB);
    assert.equal(drawer.elements.panel.className, 'ag-replay-panel ag-replay-panel--split');
    assert.ok(drawer.addVariantPane());
    assert.ok(drawer.addVariantPane());
    assert.equal(drawer.addVariantPane(), null);
    const extraPanes = drawer.getState().panes.slice(2);
    for (const p of extraPanes) await drawer.removeVariantPane(p.id);

    const runAllP = drawer.runAllPanes();
    const [pA, pB] = drawer.getState().panes;
    emitReplayEvent({ replayId: pA.activeReplayId, type: 'delta', text: 'Line 1\nNew line A' });
    emitReplayEvent({ replayId: pB.activeReplayId, type: 'delta', text: 'Line 1\nNew line B' });
    execCalls[0].resolve({ ok: true, text: 'Line 1\nNew line A', metrics: { actualModel: 'gpt-4o', ttftMs: 150, durationMs: 800, inputTokens: 100, outputTokens: 40, costUsd: 0.001 } });
    execCalls[1].resolve({ ok: true, text: 'Line 1\nNew line B', metrics: { actualModel: 'gpt-4o-mini', ttftMs: 90, durationMs: 500, inputTokens: 100, outputTokens: 40, costUsd: 0.0005 } });
    await runAllP;

    const cmpTable = drawer.elements.panel.querySelector('[data-ag-replay-compare]').querySelector('table');
    const headers = cmpTable.children[0].children[0].children.map((th) => th.textContent);
    assert.deepEqual(headers, ['Metric', 'Original', 'Variant A', 'Variant B']);

    drawer.setDiffConfig({ enabled: true, leftKey: 'original', rightKey: `pane:${pA.id}` });
    const diffBox = drawer.elements.panel.querySelector('[data-ag-replay-diff-output]');
    assert.equal(diffBox.hidden, false);
    assert.deepEqual(diffBox.children.map((n) => n.textContent), ['  Line 1', '- Old line 2', '+ New line A']);

    drawer.dispose();
  } finally {
    for (const r of openStreams.values()) {
      try {
        r.end();
      } catch {}
    }
    await mock.close();
  }
});

test('hydrate-context IPC rejects unsafe cascadeId tokens and redacts secrets by default', async () => {
  const meterMain = require('../lib/meter-main');
  const handlers = new Map();
  let calledCount = 0;

  meterMain.registerMeterIpcHandlers(
    {
      handle(channel, handler) {
        handlers.set(channel, handler);
      }
    },
    {
      collectSessionTimelineAsync: async () => {
        calledCount += 1;
        return null;
      },
      collectTurnState: async () => {
        calledCount += 1;
        return {
          systemInstruction: { parts: [{ text: 'System key sk-proj-abcdefghijklmnopqrstuvwxyz1234567890ABCDEF' }] },
          steps: [
            { stepIndex: 0, userInput: { items: [{ text: 'Token ya29.a0AfH6SMBxSecretOAuthTokenValue1234567890' }] } },
            { stepIndex: 1, plannerResponse: { response: 'Reply sk-proj-abcdefghijklmnopqrstuvwxyz1234567890ABCDEF' } }
          ]
        };
      }
    }
  );

  const handler = handlers.get('context-meter:replay-request');
  const mainFrame = { id: 1 };
  const fakeEvent = {
    senderFrame: mainFrame,
    sender: {
      id: 901,
      mainFrame,
      getURL: () => 'http://127.0.0.1:43210/',
      isDestroyed: () => false,
      once() {}
    }
  };

  for (const badId of ['../escape', 'default', 'new:123', 'abc?x=1', 'a/b', 'a'.repeat(129)]) {
    const res = await handler(fakeEvent, { action: 'hydrate-context', cascadeId: badId });
    assert.equal(res.ok, false, `expected invalid_cascade_id for ${badId}`);
    assert.equal(res.error, 'invalid_cascade_id');
  }
  assert.equal(calledCount, 0);

  const okRes = await handler(fakeEvent, {
    action: 'hydrate-context',
    cascadeId: 'valid-session-01',
    stepIndex: 1
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.hydrated.systemInstruction.includes('sk-proj-'), false);
  assert.equal(okRes.hydrated.messages[0].text.includes('ya29.'), false);
  assert.equal(okRes.hydrated.baselineResponseText.includes('sk-proj-'), false);
  assert.ok(okRes.hydrated.initialRedactionStats.total >= 3);
});
