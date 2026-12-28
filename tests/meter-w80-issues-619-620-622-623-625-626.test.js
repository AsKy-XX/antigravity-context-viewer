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
const crypto = require('node:crypto');
const { once, EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { PassThrough, Readable } = require('node:stream');

const {
  isAsarLockedByRunningHostError,
  applyUpdateAsync,
  readValidPendingAsarUpdate,
  OFFICIAL_REPO
} = require('../lib/meter-collector');
const {
  createModels,
  readConfig,
  saveConfig,
  panelConfig,
  parseAndValidateCustomHeaders,
  redactCustomHeaders
} = require('../lib/custom-models');
const { payload, sanitizeProviderErrorSummary } = require('../lib/custom-generation');
const { detect } = require('../lib/provider-catalog');
const { loadModulesConfig } = require('../lib/modules-config');
const { resolveRuntimeChineseConfig } = require('../lib/live-i18n');
const {
  findBrowserExecutable,
  CdpClient,
  createHostFixtureHtml,
  waitForPageReady
} = require('./host-settings-browser-fixture');

const ROOT_DIR = path.resolve(__dirname, '..');

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 });
    } catch {}
  });
  return dir;
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function parseRgbCss(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (m) {
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: m[4] === undefined ? 1 : Number(m[4])
    };
  }
  const sm = s.match(/color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)/i);
  if (sm) {
    return {
      r: Number(sm[1]) * 255,
      g: Number(sm[2]) * 255,
      b: Number(sm[3]) * 255,
      a: sm[4] === undefined ? 1 : Number(sm[4])
    };
  }
  return null;
}

function blendRgb(fg, bg) {
  const a = Math.max(0, Math.min(1, fg.a));
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1
  };
}

function relativeLuminance(rgb) {
  const conv = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * conv(rgb.r) + 0.7152 * conv(rgb.g) + 0.0722 * conv(rgb.b);
}

function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('Issue #619: 识别新旧宿主占用错误文案、保留 CLI 结构化错误码并转入退出后自动更新暂存', async (t) => {
  const lockedMessages = [
    '执行失败: 无法写入目标文件 (D:\\Antigravity\\resources\\app.asar)：检测到运行中的 Antigravity 正在占用宿主文件。请先完全退出 Antigravity 客户端后再运行！',
    '执行失败 [EBUSY]: 无法写入目标文件 (C:\\app.asar)：检测到运行中的 Antigravity 正在占用宿主文件。',
    '正在占用宿主文件',
    'waiting_for_host_unlock',
    'host_running_asar_locked',
    'File is locked by running Antigravity',
    'Target file is currently in use by running Antigravity',
    'ERROR_SHARING_VIOLATION',
    '执行失败 [EBUSY]: 无法写入目标文件 (C:\\resources\\app.asar)'
  ];
  for (const msg of lockedMessages) {
    assert.equal(isAsarLockedByRunningHostError(msg), true, `应识别锁占用错误: ${msg}`);
  }
  assert.equal(isAsarLockedByRunningHostError('HTTP 404 Not Found'), false);
  assert.equal(isAsarLockedByRunningHostError('SHA-256 校验失败'), false);
  assert.equal(isAsarLockedByRunningHostError(''), false);

  const tmpDir = makeTempDir(t, 'acv-w80-619-');
  const stateDir = path.join(tmpDir, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const targetAsar = path.join(tmpDir, 'resources', 'app.asar');
  fs.mkdirSync(path.dirname(targetAsar), { recursive: true });
  fs.writeFileSync(targetAsar, Buffer.from('mock-asar-v1219'));
  fs.writeFileSync(
    path.join(stateDir, 'installation.json'),
    JSON.stringify(
      {
        installed: targetAsar,
        meterVersion: '1.2.19',
        version: '2.42.0'
      },
      null,
      2
    )
  );

  const pkgName = 'antigravity-context-viewer_1.2.20_windows_amd64.zip';
  const pkgBuf = Buffer.from('mock-v1220-zip');
  const pkgSha = sha256Hex(pkgBuf);
  const releaseObj = {
    tag_name: 'v1.2.20',
    html_url: `https://github.com/${OFFICIAL_REPO}/releases/tag/v1.2.20`,
    body: 'v1.2.20',
    assets: [
      {
        name: 'checksums.txt',
        browser_download_url: `https://github.com/${OFFICIAL_REPO}/releases/download/v1.2.20/checksums.txt`
      },
      {
        name: pkgName,
        browser_download_url: `https://github.com/${OFFICIAL_REPO}/releases/download/v1.2.20/${pkgName}`
      }
    ]
  };
  const writeStream = (stream, data) =>
    new Promise((resolve, reject) => {
      stream.once('finish', () => resolve({ ok: true, statusCode: 200 }));
      stream.once('error', reject);
      stream.end(data);
    });
  const mockFetcher = async (url, opts = {}) => {
    if (url.endsWith('/releases')) return JSON.stringify([releaseObj]);
    if (url.endsWith('checksums.txt')) {
      const content = `${pkgSha}  ${pkgName}\n`;
      return opts.streamTo ? writeStream(opts.streamTo, content) : content;
    }
    if (url.endsWith(pkgName)) {
      return opts.streamTo ? writeStream(opts.streamTo, pkgBuf) : pkgBuf;
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  const mockExtract = async (_zip, dir) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'antigravity-context-viewer', version: '1.2.20' })
    );
    fs.writeFileSync(path.join(dir, 'cli.js'), 'console.log("v1220");\n');
    return { status: 0 };
  };
  const mockSpawnNewLockMsg = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      child.stderr.emit(
        'data',
        Buffer.from(
          `执行失败 [EBUSY]: 无法写入目标文件 (${targetAsar})：检测到运行中的 Antigravity 正在占用宿主文件。请先完全退出 Antigravity 客户端后再运行！\n`
        )
      );
      child.emit('close', 1, null);
    });
    return child;
  };

  const applyRes = await applyUpdateAsync({
    version: '1.2.20',
    currentVersion: '1.2.19',
    diskOnly: true,
    platform: 'win32',
    arch: 'x64',
    stateDir,
    targetPath: targetAsar,
    _requestGithubUrl: mockFetcher,
    _extractZip: mockExtract,
    _spawn: mockSpawnNewLockMsg
  });
  assert.equal(applyRes.ok, true);
  assert.equal(applyRes.deferredOnExit, true);
  assert.equal(applyRes.stagedForRestart, true);
  const pending = readValidPendingAsarUpdate({ stateDir, currentVersion: '1.2.19' });
  assert.ok(pending);
  assert.equal(pending.targetVersion, '1.2.20');

  const cliSrc = fs.readFileSync(path.join(ROOT_DIR, 'cli.js'), 'utf8');
  assert.match(cliSrc, /执行失败 \[\$\{errCode\}\]:/);
});

test('Issue #625: 通过 NTFS Junction / 目录符号链接启动 mcp-entry.mjs 正常响应 initialize 且入口守卫匹配', async (t) => {
  const realPanelDir = path.join(ROOT_DIR, 'sidecars', 'panel');
  const tmpDir = makeTempDir(t, 'acv-w80-625-');
  const linkPanelDir = path.join(tmpDir, 'plugins-junction-panel');
  fs.symlinkSync(realPanelDir, linkPanelDir, process.platform === 'win32' ? 'junction' : 'dir');

  const mcpEntryMod = await import(pathToFileURL(path.join(realPanelDir, 'mcp-entry.mjs')).href);
  const mainEntryMod = await import(pathToFileURL(path.join(realPanelDir, 'main.mjs')).href);
  assert.equal(
    mcpEntryMod.isSameScriptExecutionPath(
      pathToFileURL(path.join(realPanelDir, 'mcp-entry.mjs')).href,
      path.join(linkPanelDir, 'mcp-entry.mjs')
    ),
    true
  );
  assert.equal(
    mainEntryMod.isSameScriptExecutionPath(
      pathToFileURL(path.join(realPanelDir, 'main.mjs')).href,
      path.join(linkPanelDir, 'main.mjs')
    ),
    true
  );

  const junctionEntryPath = path.join(linkPanelDir, 'mcp-entry.mjs');
  const child = spawn(process.execPath, [junctionEntryPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      AG_METER_TEST_MODE: '1',
      AG_SIDECAR_DISABLE_AUTO_WAKE: '1'
    }
  });
  t.after(() => {
    try {
      child.kill();
    } catch {}
  });

  let stdoutBuf = '';
  let stderrBuf = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk;
  });

  const respPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `Timed out waiting for MCP initialize response. stdout=${stdoutBuf} stderr=${stderrBuf}`
        )
      );
    }, 8000);
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk;
      const lines = stdoutBuf.split(/\r?\n/).filter((l) => l.trim().startsWith('{'));
      if (lines.length > 0) {
        clearTimeout(timer);
        resolve(JSON.parse(lines[0]));
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(
        new Error(
          `mcp-entry exited prematurely with code=${code}. stdout=${stdoutBuf} stderr=${stderrBuf}`
        )
      );
    });
  });

  child.stdin.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'w80-junction-test', version: '1.0.0' }
      }
    }) + '\n'
  );

  const initResp = await respPromise;
  assert.equal(initResp.jsonrpc, '2.0');
  assert.equal(initResp.id, 1);
  assert.equal(initResp.result?.serverInfo?.name, 'context-meter-host');

  const exitPromise = once(child, 'exit');
  child.stdin.end();
  const [exitCode] = await exitPromise;
  assert.equal(exitCode, 0);
});

test('Issue #620: SenseNova 思考开关与 effort 映射及多字段思考响应提取（流式与非流式）', async (t) => {
  const historyBody = {
    contents: [
      { role: 'user', parts: [{ text: 'hello' }] },
      { role: 'model', parts: [{ thought: true, text: 'old-thought' }, { text: 'old-answer' }] },
      { role: 'user', parts: [{ text: 'next' }] }
    ]
  };

  for (const snModel of [
    {
      id: 'SenseNova-V6-Pro',
      protocol: 'chat',
      baseUrl: 'https://token.sensenova.cn/compatible-mode/v1'
    },
    { id: 'sensenova-v6.5-turbo', protocol: 'chat', baseUrl: 'https://gateway.example.com/v1' },
    {
      id: 'custom-alias',
      provider: 'sensenova',
      protocol: 'chat',
      baseUrl: 'https://gateway.example.com/v1'
    }
  ]) {
    const offByBool = payload({ ...snModel, thinking: false, effort: 'high' }, historyBody, true);
    assert.deepEqual(offByBool.thinking, { type: 'disabled' });
    assert.equal(offByBool.reasoning_effort, 'none');
    assert.equal(Object.hasOwn(offByBool.messages[1], 'reasoning_content'), false);

    const offByEffort = payload({ ...snModel, effort: 'none' }, historyBody, true);
    assert.deepEqual(offByEffort.thinking, { type: 'disabled' });
    assert.equal(offByEffort.reasoning_effort, 'none');

    const onMedium = payload({ ...snModel, thinking: true, effort: 'medium' }, historyBody, true);
    assert.deepEqual(onMedium.thinking, { type: 'enabled' });
    assert.equal(onMedium.reasoning_effort, 'medium');
    assert.equal(Object.hasOwn(onMedium.messages[1], 'reasoning_content'), false);
  }

  let mode = 'sse-reasoning';
  const server = http.createServer((req, res) => {
    req.resume();
    if (mode === 'sse-reasoning') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        'data: ' + JSON.stringify({ choices: [{ delta: { reasoning: 'sse-step-1' } }] }) + '\n\n'
      );
      res.write(
        'data: ' + JSON.stringify({ choices: [{ delta: { thinking: 'sse-step-2' } }] }) + '\n\n'
      );
      res.write(
        'data: ' +
          JSON.stringify({
            choices: [
              {
                delta: { reasoning_content: 'sse-step-3', content: 'final-sse' },
                finish_reason: 'stop'
              }
            ]
          }) +
          '\n\n'
      );
      res.end('data: [DONE]\n\n');
      return;
    }
    if (mode === 'json-reasoning') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: { reasoning: 'nonstream-reason', content: 'final-json' },
              finish_reason: 'stop'
            }
          ]
        })
      );
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: { thinking: 'nonstream-thinking', content: 'final-think' },
            finish_reason: 'stop'
          }
        ]
      })
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const models = createModels({
    enabled: true,
    providers: [
      {
        id: 'sensenova',
        protocol: 'chat',
        baseUrl,
        apiKey: 'sn-key',
        models: [
          { id: 'sensenova-v6', slot: 1620, enabled: true, thinking: true, effort: 'medium' }
        ]
      }
    ]
  });

  const invokeModel = async (isStream) => {
    const req = Readable.from([
      Buffer.from(
        JSON.stringify({
          modelId: 2620,
          request: { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }
        })
      )
    ]);
    req.headers = { 'content-type': 'application/json' };
    const res = new PassThrough();
    res.writeHead = () => {};
    const outChunks = [];
    res.on('data', (c) => outChunks.push(c));
    const urlPath = isStream ? '/v1internal:streamGenerateContent' : '/v1internal:generateContent';
    await models.route(req, res, new URL(`http://localhost${urlPath}`), () => undefined);
    return Buffer.concat(outChunks).toString('utf8');
  };

  mode = 'sse-reasoning';
  const sseOut = await invokeModel(true);
  assert.ok(sseOut.includes('"text":"sse-step-1","thought":true'));
  assert.ok(sseOut.includes('"text":"sse-step-2","thought":true'));
  assert.ok(sseOut.includes('"text":"sse-step-3","thought":true'));
  assert.ok(sseOut.includes('"text":"final-sse"'));

  mode = 'json-reasoning';
  const jsonOut1 = JSON.parse(await invokeModel(false));
  const parts1 = jsonOut1.response.candidates[0].content.parts;
  assert.deepEqual(parts1, [{ text: 'nonstream-reason', thought: true }, { text: 'final-json' }]);

  mode = 'json-thinking';
  const jsonOut2 = JSON.parse(await invokeModel(false));
  const parts2 = jsonOut2.response.candidates[0].content.parts;
  assert.deepEqual(parts2, [
    { text: 'nonstream-thinking', thought: true },
    { text: 'final-think' }
  ]);
});

test('Issue #626: 自定义请求头安全校验、免 API Key 保存与探测、全协议注入与脱敏保护', async (t) => {
  assert.deepEqual(
    parseAndValidateCustomHeaders('X-Gateway-Token: gw-secret-9988\nX-Org-Id: team-alpha'),
    { 'X-Gateway-Token': 'gw-secret-9988', 'X-Org-Id': 'team-alpha' }
  );
  assert.deepEqual(parseAndValidateCustomHeaders('{"X-Tenant": "corp-1"}'), {
    'X-Tenant': 'corp-1'
  });
  assert.throws(
    () => parseAndValidateCustomHeaders({ 'Bad Header': 'val' }),
    /Invalid custom header name/
  );
  assert.throws(
    () => parseAndValidateCustomHeaders({ 'X-Inject': 'ok\r\nX-Evil: 1' }),
    /Invalid custom header value/
  );
  assert.throws(
    () => parseAndValidateCustomHeaders({ 'X-Nul': 'ok\u0000bad' }),
    /Invalid custom header value/
  );
  for (const forbidden of [
    'Host',
    'Content-Length',
    'Transfer-Encoding',
    'Connection',
    'Keep-Alive',
    'Upgrade',
    'Proxy-Authorization'
  ]) {
    assert.throws(
      () => parseAndValidateCustomHeaders({ [forbidden]: 'x' }),
      /Forbidden custom header/
    );
  }
  const tooMany = {};
  for (let i = 0; i < 25; i += 1) tooMany[`X-H-${i}`] = 'v';
  assert.throws(() => parseAndValidateCustomHeaders(tooMany), /Too many custom headers/);

  const seenRequests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seenRequests.push({
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        raw: Buffer.concat(chunks).toString('utf8')
      });
      if (req.url.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'corp-model-1' }] }));
        return;
      }
      if (req.headers['x-force-error'] === '1') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({ error: { message: 'Rejected token super-secret-gateway-token-9876' } })
        );
        return;
      }
      if (req.url.endsWith('/responses')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          'data: {"type":"response.output_text.delta","delta":"resp-ok"}\n\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":5,"output_tokens":2}}}\n\n'
        );
        return;
      }
      if (req.url.endsWith('/messages')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(
          'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"claude-ok"}}\n\ndata: {"type":"message_stop"}\n\n'
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({ choices: [{ message: { content: 'chat-ok' }, finish_reason: 'stop' }] })
      );
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const tmpDir = makeTempDir(t, 'acv-w80-626-');
  const cfgFile = path.join(tmpDir, 'models.json');

  const savedPanel = saveConfig(
    {
      enabled: true,
      providers: [
        {
          id: 'corp_chat',
          name: 'Corp Chat Gateway',
          protocol: 'chat',
          baseUrl,
          customHeaders: {
            'X-Gateway-Token': 'super-secret-gateway-token-9876',
            'X-Org-Id': 'org-main'
          },
          models: [
            {
              id: 'chat-m',
              slot: 1621,
              enabled: true,
              customHeaders: {
                'X-Org-Id': 'org-model-override',
                'X-Model-Tag': 'm-tag-secret-1234'
              }
            }
          ]
        },
        {
          id: 'corp_resp',
          name: 'Corp Responses',
          protocol: 'responses',
          baseUrl,
          customHeaders: { 'X-Resp-Auth': 'resp-secret-4321' },
          models: [{ id: 'resp-m', slot: 1622, enabled: true }]
        },
        {
          id: 'corp_claude',
          name: 'Corp Claude',
          protocol: 'claude',
          baseUrl,
          customHeaders: { 'X-Claude-Auth': 'claude-secret-7777' },
          models: [{ id: 'claude-m', slot: 1623, enabled: true }]
        }
      ]
    },
    cfgFile
  );

  const panelJson = JSON.stringify(savedPanel);
  assert.equal(panelJson.includes('super-secret-gateway-token-9876'), false);
  assert.equal(panelJson.includes('m-tag-secret-1234'), false);
  assert.equal(panelJson.includes('resp-secret-4321'), false);
  assert.equal(panelJson.includes('claude-secret-7777'), false);
  assert.ok(savedPanel.providers[0].customHeaders['X-Gateway-Token'].includes('••••'));
  assert.deepEqual(Object.keys(redactCustomHeaders({ 'X-Short': '1234' })), ['X-Short']);
  assert.equal(redactCustomHeaders({ 'X-Short': '1234' })['X-Short'], '••••••');

  const roundTripped = saveConfig(savedPanel, cfgFile);
  assert.equal(JSON.stringify(roundTripped).includes('super-secret-gateway-token-9876'), false);
  const diskCfg = readConfig(cfgFile);
  assert.equal(
    diskCfg.providers[0].customHeaders['X-Gateway-Token'],
    'super-secret-gateway-token-9876'
  );
  assert.equal(diskCfg.providers[0].models[0].customHeaders['X-Model-Tag'], 'm-tag-secret-1234');

  const detected = await detect(
    {
      id: 'corp_chat',
      protocol: 'chat',
      baseUrl,
      customHeaders: savedPanel.providers[0].customHeaders
    },
    cfgFile
  );
  assert.equal(detected.length, 1);
  assert.equal(detected[0].model.id, 'corp-model-1');
  const detectReq = seenRequests.find((r) => r.url.endsWith('/models'));
  assert.equal(detectReq.headers['x-gateway-token'], 'super-secret-gateway-token-9876');
  assert.equal(detectReq.headers.authorization, undefined);

  const models = createModels(diskCfg);
  const callRoute = async (modelIdNum, stream) => {
    const req = Readable.from([
      Buffer.from(
        JSON.stringify({
          modelId: modelIdNum,
          request: { contents: [{ role: 'user', parts: [{ text: 'ping' }] }] }
        })
      )
    ]);
    req.headers = { 'content-type': 'application/json' };
    const res = new PassThrough();
    res.writeHead = () => {};
    res.resume();
    await models.route(
      req,
      res,
      new URL(
        `http://localhost/v1internal:${stream ? 'streamGenerateContent' : 'generateContent'}`
      ),
      () => undefined
    );
  };

  await callRoute(2621, false);
  await callRoute(2622, true);
  await callRoute(2623, true);

  const chatReq = seenRequests.find((r) => r.url.endsWith('/chat/completions'));
  assert.equal(chatReq.headers['x-gateway-token'], 'super-secret-gateway-token-9876');
  assert.equal(chatReq.headers['x-org-id'], 'org-model-override');
  assert.equal(chatReq.headers['x-model-tag'], 'm-tag-secret-1234');
  assert.equal(chatReq.headers.authorization, undefined);

  const respReq = seenRequests.find((r) => r.url.endsWith('/responses'));
  assert.equal(respReq.headers['x-resp-auth'], 'resp-secret-4321');
  assert.equal(respReq.headers.authorization, undefined);

  const claudeReq = seenRequests.find((r) => r.url.endsWith('/messages'));
  assert.equal(claudeReq.headers['x-claude-auth'], 'claude-secret-7777');
  assert.equal(claudeReq.headers['anthropic-version'], '2023-06-01');
  assert.equal(claudeReq.headers['x-api-key'], undefined);

  const errModels = createModels({
    enabled: true,
    providers: [
      {
        id: 'corp_err',
        protocol: 'chat',
        baseUrl,
        customHeaders: {
          'X-Gateway-Token': 'super-secret-gateway-token-9876',
          'X-Force-Error': '1'
        },
        models: [{ id: 'err-m', slot: 1624, enabled: true }]
      }
    ]
  });
  await assert.rejects(
    async () => {
      const req = Readable.from([
        Buffer.from(
          JSON.stringify({
            modelId: 2624,
            request: { contents: [{ role: 'user', parts: [{ text: 'ping' }] }] }
          })
        )
      ]);
      req.headers = { 'content-type': 'application/json' };
      const res = new PassThrough();
      res.writeHead = () => {};
      await errModels.route(
        req,
        res,
        new URL('http://localhost/v1internal:generateContent'),
        () => undefined
      );
    },
    (err) => {
      assert.equal(err.providerStatus, 401);
      assert.equal(
        String(err.providerMessage || '').includes('super-secret-gateway-token-9876'),
        false
      );
      assert.match(String(err.providerMessage || ''), /\[REDACTED\]/);
      return true;
    }
  );
  assert.equal(
    sanitizeProviderErrorSummary('echo gw-secret-9988 failed', '', ['gw-secret-9988']).includes(
      'gw-secret-9988'
    ),
    false
  );
});

test('Issue #622 + #623 + #626 UI: 无头 Chromium 验证宿主汉化默认停用与隐藏、常用/全部筛选视图穿透与对比度及自定义请求头输入框', async (t) => {
  const tmpState = makeTempDir(t, 'acv-w80-622-state-');
  const defCfg = loadModulesConfig({ stateDir: tmpState, persistDefaults: false });
  assert.equal(defCfg.modules.chinese.enabled, false);
  const rtCfg = resolveRuntimeChineseConfig({ stateDir: tmpState, modulesConfig: defCfg });
  assert.equal(rtCfg.enabled, false);
  assert.equal(rtCfg.shouldInject, false);

  const browserProbe = findBrowserExecutable();
  if (!browserProbe.path) {
    t.skip('未检测到本机 Chrome/Edge/Chromium，跳过无头浏览器验收');
    return;
  }

  const corePath = path.join(ROOT_DIR, 'lib', 'meter-core.js');
  const rendererPath = path.join(ROOT_DIR, 'lib', 'meter-renderer.js');
  const htmlContent = createHostFixtureHtml();
  const server = http.createServer((req, res) => {
    if (req.url === '/meter-core.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(fs.readFileSync(corePath));
      return;
    }
    if (req.url === '/meter-renderer.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(fs.readFileSync(rendererPath));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmlContent);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });

  const userDataDir = makeTempDir(t, 'acv-w80-chrome-');
  const chromeProc = spawn(
    browserProbe.path,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,840',
      `http://127.0.0.1:${port}/`
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let cdp = null;
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const tm = setTimeout(() => reject(new Error(`Chrome startup timeout: ${buf}`)), 8000);
      const onData = (chunk) => {
        buf += chunk.toString('utf8');
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(tm);
          resolve(m[1]);
        }
      };
      chromeProc.stderr.on('data', onData);
      chromeProc.stdout.on('data', onData);
    });
    const pages = await (
      await fetch(
        `${wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '/json/list')}`
      )
    ).json();
    const targetPage = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl) || pages[0];
    cdp = new CdpClient(targetPage.webSocketDebuggerUrl);
    await cdp.connect();
    await waitForPageReady(
      cdp,
      `Boolean(document.getElementById('ag-cm-host-settings-nav') && document.getElementById('ag-cm-host-settings-page'))`
    );

    await cdp.evaluate(`(() => {
      document.getElementById('ag-cm-host-settings-nav').click();
    })()`);
    await waitForPageReady(
      cdp,
      `Boolean(!document.getElementById('ag-cm-host-settings-page').hidden && document.getElementById('ag-cm-host-settings-page').shadowRoot?.getElementById('ag-ns-density-toggle'))`
    );

    const check622 = await cdp.evaluate(`(() => {
      const sr = document.getElementById('ag-cm-host-settings-page').shadowRoot;
      sr.getElementById('ag-ns-flat-tab-about').click();
      const clientRow = sr.getElementById('ag-ns-row-client-lang');
      const panelLangRow = sr.getElementById('ag-ns-row-panel-lang');
      const searchIdx = window.AGContextSettingsUI?.buildPluginSettingsSearchIndex?.({ lang: 'zh-CN' }) || [];
      return {
        clientRowHidden: Boolean(clientRow && clientRow.hidden),
        clientRowDisplay: clientRow ? getComputedStyle(clientRow).display : null,
        panelLangDisplay: panelLangRow ? getComputedStyle(panelLangRow).display : null,
        hasClientLangSearchEntry: searchIdx.some((it) => it && it.id === 'appearance.clientLanguage'),
        hasPanelLangSearchEntry: searchIdx.some((it) => it && it.id === 'appearance.panelLanguage')
      };
    })()`);
    assert.equal(check622.clientRowHidden, true);
    assert.equal(check622.clientRowDisplay, 'none');
    assert.notEqual(check622.panelLangDisplay, 'none');
    assert.equal(check622.hasClientLangSearchEntry, false);
    assert.equal(check622.hasPanelLangSearchEntry, true);

    const check623 = await cdp.evaluate(`(() => {
      const sr = document.getElementById('ag-cm-host-settings-page').shadowRoot;
      const rootEl = sr.getElementById('ag-ns-root');
      sr.getElementById('ag-ns-flat-tab-panel').click();
      const defaultDensity = rootEl.getAttribute('data-ag-ns-density');
      const advRow = sr.getElementById('ag-ns-row-classic-topbar-show-quota');
      const coreRow = sr.getElementById('ag-ns-row-display-mode');
      const advVisibleDefault = getComputedStyle(advRow).display !== 'none';

      sr.getElementById('ag-ns-density-essential').click();
      const essentialDensity = rootEl.getAttribute('data-ag-ns-density');
      const advHiddenEssential = getComputedStyle(advRow).display === 'none';
      const coreVisibleEssential = getComputedStyle(coreRow).display !== 'none';
      const expandBarVisible = !sr.getElementById('ag-ns-expand-all-bar').hidden;
      const expandText = sr.getElementById('ag-ns-btn-show-all-settings').textContent;

      const filterInp = sr.getElementById('ag-ns-filter-search');
      filterInp.value = 'classicTopbarShowQuota';
      filterInp.dispatchEvent(new Event('input', { bubbles: true }));
      const advVisibleWhenSearching = getComputedStyle(advRow).display !== 'none';
      const expandBarHiddenWhenSearching = sr.getElementById('ag-ns-expand-all-bar').hidden;

      filterInp.value = '';
      filterInp.dispatchEvent(new Event('input', { bubbles: true }));
      const advHiddenAfterClear = getComputedStyle(advRow).display === 'none';

      sr.getElementById('ag-ns-btn-show-all-settings').click();
      const densityAfterExpand = rootEl.getAttribute('data-ag-ns-density');
      const advVisibleAfterExpand = getComputedStyle(advRow).display !== 'none';

      return {
        defaultDensity,
        advVisibleDefault,
        essentialDensity,
        advHiddenEssential,
        coreVisibleEssential,
        expandBarVisible,
        expandText,
        advVisibleWhenSearching,
        expandBarHiddenWhenSearching,
        advHiddenAfterClear,
        densityAfterExpand,
        advVisibleAfterExpand
      };
    })()`);

    assert.equal(check623.defaultDensity, 'all');
    assert.equal(check623.advVisibleDefault, true);
    assert.equal(check623.essentialDensity, 'essential');
    assert.equal(check623.advHiddenEssential, true);
    assert.equal(check623.coreVisibleEssential, true);
    assert.equal(check623.expandBarVisible, true);
    assert.match(check623.expandText, /\d+/);
    assert.equal(check623.advVisibleWhenSearching, true);
    assert.equal(check623.expandBarHiddenWhenSearching, true);
    assert.equal(check623.advHiddenAfterClear, true);
    assert.equal(check623.densityAfterExpand, 'all');
    assert.equal(check623.advVisibleAfterExpand, true);

    const contrastCheck = await cdp.evaluate(`(() => {
      const host = document.getElementById('ag-cm-host-settings-page');
      const sr = host.shadowRoot;
      const rootEl = sr.getElementById('ag-ns-root');
      const noTrans = document.createElement('style');
      noTrans.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
      sr.appendChild(noTrans);
      const themes = [
        { name: 'dark_stock', tone: 'dark', vars: { '--ag-hs-surface': '#18181b', '--ag-host-bg': '#18181b', '--ag-panel-card': '#222227', '--ag-host-card': '#222227', '--ag-panel-inset': '#1b1b1f', '--ag-panel-elevated': '#2a2a31', '--ag-host-fg': '#f4f4f6', '--ag-host-fg-secondary': '#c8c8d0', '--ag-host-border': 'rgba(255,255,255,0.14)', '--ag-host-control-border': 'rgba(255,255,255,0.18)' }, base: [24, 24, 27] },
        { name: 'light_stock', tone: 'light', vars: { '--ag-hs-surface': '#ffffff', '--ag-host-bg': '#ffffff', '--ag-panel-card': '#ffffff', '--ag-host-card': '#ffffff', '--ag-panel-inset': '#f1f3f6', '--ag-panel-elevated': '#ffffff', '--ag-host-fg': '#141416', '--ag-host-fg-secondary': '#3b3b44', '--ag-host-border': '#d8dae0', '--ag-host-control-border': '#c2c5ce' }, base: [255, 255, 255] },
        { name: 'dark_slate', tone: 'dark', vars: { '--ag-hs-surface': '#2e3440', '--ag-host-bg': '#2e3440', '--ag-panel-card': '#3b4252', '--ag-host-card': '#3b4252', '--ag-panel-inset': '#333a47', '--ag-panel-elevated': '#434c5e', '--ag-host-fg': '#eceff4', '--ag-host-fg-secondary': '#d8dee9', '--ag-host-border': 'rgba(236,239,244,0.18)', '--ag-host-control-border': 'rgba(236,239,244,0.22)' }, base: [46, 52, 64] },
        { name: 'light_warm', tone: 'light', vars: { '--ag-hs-surface': '#fdf6e3', '--ag-host-bg': '#fdf6e3', '--ag-panel-card': '#fffdf7', '--ag-host-card': '#fffdf7', '--ag-panel-inset': '#f3ecd8', '--ag-panel-elevated': '#fffdf7', '--ag-host-fg': '#1f2933', '--ag-host-fg-secondary': '#45515e', '--ag-host-border': '#d8d0bc', '--ag-host-control-border': '#c6bda6' }, base: [253, 246, 227] }
      ];
      const out = [];
      for (const th of themes) {
        host.setAttribute('data-theme', th.tone);
        host.setAttribute('data-panel-tone', th.tone);
        if (rootEl) {
          rootEl.setAttribute('data-theme', th.tone);
          rootEl.setAttribute('data-panel-tone', th.tone);
        }
        document.documentElement.setAttribute('data-theme', th.tone);
        for (const [k, v] of Object.entries(th.vars)) {
          document.documentElement.style.setProperty(k, v);
          host.style.setProperty(k, v);
        }
        const toggle = sr.getElementById('ag-ns-density-toggle');
        const activeBtn = sr.getElementById('ag-ns-density-all');
        const inactiveBtn = sr.getElementById('ag-ns-density-essential');
        const input = sr.getElementById('ag-ns-filter-search');
        out.push({
          name: th.name,
          base: th.base,
          toggleBg: getComputedStyle(toggle).backgroundColor,
          activeBg: getComputedStyle(activeBtn).backgroundColor,
          activeFg: getComputedStyle(activeBtn).color,
          inactiveFg: getComputedStyle(inactiveBtn).color,
          inputBg: getComputedStyle(input).backgroundColor,
          inputFg: getComputedStyle(input).color
        });
      }
      noTrans.remove();
      return out;
    })()`);

    for (const s of contrastCheck) {
      const baseRgb = { r: s.base[0], g: s.base[1], b: s.base[2], a: 1 };
      const toggleBg = blendRgb(parseRgbCss(s.toggleBg) || baseRgb, baseRgb);
      const activeBg = blendRgb(parseRgbCss(s.activeBg) || toggleBg, toggleBg);
      const activeFg = parseRgbCss(s.activeFg);
      const inactiveFg = parseRgbCss(s.inactiveFg);
      const inputBg = blendRgb(parseRgbCss(s.inputBg) || baseRgb, baseRgb);
      const inputFg = parseRgbCss(s.inputFg);
      const activeRatio = contrastRatio(activeFg, activeBg);
      const inactiveRatio = contrastRatio(inactiveFg, toggleBg);
      const inputRatio = contrastRatio(inputFg, inputBg);
      assert.ok(
        activeRatio >= 4.5,
        `${s.name} active density button contrast >= 4.5 (got ${activeRatio.toFixed(2)}, fg=${s.activeFg}, bg=${s.activeBg})`
      );
      assert.ok(
        inactiveRatio >= 4.5,
        `${s.name} inactive density button contrast >= 4.5 (got ${inactiveRatio.toFixed(2)}, fg=${s.inactiveFg}, bg=${s.toggleBg})`
      );
      assert.ok(
        inputRatio >= 4.5,
        `${s.name} filter input contrast >= 4.5 (got ${inputRatio.toFixed(2)}, fg=${s.inputFg}, bg=${s.inputBg})`
      );
    }

    const modelsUiCheck = await cdp.evaluate(`(() => {
      const modelsNav = document.getElementById('ag-cm-host-models-nav');
      if (modelsNav) modelsNav.click();
      return Boolean(modelsNav);
    })()`);
    if (modelsUiCheck) {
      await waitForPageReady(
        cdp,
        `Boolean(document.getElementById('ag-cm-host-models-page')?.shadowRoot?.querySelector('[data-ext-field="custom-headers"]'))`,
        5000
      );
      const hasHeadersTextarea = await cdp.evaluate(`(() => {
        const sr = document.getElementById('ag-cm-host-models-page')?.shadowRoot;
        const ta = sr?.querySelector('[data-ext-field="custom-headers"]');
        return Boolean(ta && ta.tagName === 'TEXTAREA');
      })()`);
      assert.equal(hasHeadersTextarea, true);
    }
  } finally {
    if (cdp) {
      try {
        cdp.close();
      } catch {}
    }
    try {
      chromeProc.kill();
    } catch {}
    if (chromeProc.exitCode === null) {
      await Promise.race([
        once(chromeProc, 'exit').catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 1500))
      ]);
    }
  }
});
