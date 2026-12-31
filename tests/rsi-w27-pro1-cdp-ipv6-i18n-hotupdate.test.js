'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const localApi = require('../lib/local-api');
const liveI18n = require('../lib/live-i18n');
const { saveModulesConfig } = require('../lib/modules-config');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function buildWsFrame(opcode, payload, fin = true) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const firstByte = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  if (buf.length < 126) {
    return Buffer.concat([Buffer.from([firstByte, buf.length]), buf]);
  }
  const header = Buffer.alloc(4);
  header[0] = firstByte;
  header[1] = 126;
  header.writeUInt16BE(buf.length, 2);
  return Buffer.concat([header, buf]);
}

function performWsHandshake(socket, rawChunk, onUpgraded) {
  const text = rawChunk.toString('utf8');
  const keyMatch = text.match(/Sec-WebSocket-Key:\s*([^\r\n]+)/i);
  if (!keyMatch) return;
  const accept = crypto
    .createHash('sha1')
    .update(keyMatch[1].trim() + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  if (typeof onUpgraded === 'function') onUpgraded();
}

async function startServerOnHost(t, host, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { server, port: server.address().port };
}

function createMockHttpGetResponse(opts, cb, responder) {
  const req = new EventEmitter();
  req.destroyed = false;
  req.setTimeout = () => req;
  req.destroy = err => {
    if (req.destroyed) return;
    req.destroyed = true;
    if (err) queueMicrotask(() => req.emit('error', err));
  };
  queueMicrotask(() => {
    if (req.destroyed) return;
    const outcome = responder(opts);
    if (outcome.error) {
      req.emit('error', outcome.error);
      return;
    }
    const res = new EventEmitter();
    res.statusCode = outcome.statusCode ?? 200;
    res.destroyed = false;
    res.destroy = () => { res.destroyed = true; };
    if (typeof cb === 'function') cb(res);
    queueMicrotask(() => {
      if (req.destroyed || res.destroyed) return;
      res.emit('data', Buffer.from(outcome.body || '', 'utf8'));
      res.emit('end');
    });
  });
  return req;
}

test('R27-01A: fetchJsonList 与 discoverAntigravityCdp 支持仅监听 IPv6 ::1 的双栈回环回退及显式 host', async (t) => {
  const v4Started = await startServerOnHost(t, '127.0.0.1', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify([{ id: 'v4-only', type: 'page', url: 'http://127.0.0.1:41000/' }]));
  });
  const v4Pages = await localApi.fetchJsonList(v4Started.port, 3000);
  assert.equal(v4Pages[0].id, 'v4-only');
  await assert.rejects(
    () => localApi.fetchJsonList(v4Started.port, 3000, { maxResponseBytes: 8 }),
    err => err.code === 'ERR_HTTP_RESPONSE_TOO_LARGE'
  );

  const dialLog = [];
  const fakePort = 59227;
  t.mock.method(http, 'get', (opts, cb) => {
    dialLog.push({ hostname: opts.hostname, port: opts.port, family: opts.family, path: opts.path });
    return createMockHttpGetResponse(opts, cb, reqOpts => {
      if (reqOpts.hostname === '127.0.0.1') {
        const err = new Error('connect ECONNREFUSED 127.0.0.1');
        err.code = 'ECONNREFUSED';
        return { error: err };
      }
      if (reqOpts.hostname === '::1') {
        return {
          statusCode: 200,
          body: JSON.stringify([
            {
              id: 'v6-page-1',
              type: 'page',
              title: 'IPv6 Host',
              url: `http://[::1]:${fakePort}/c/v6`,
              webSocketDebuggerUrl: `ws://[::1]:${fakePort}/devtools/page/v6-page-1`
            }
          ])
        };
      }
      const err = new Error(`unexpected host ${reqOpts.hostname}`);
      err.code = 'ECONNREFUSED';
      return { error: err };
    });
  });

  const fallbackPages = await localApi.fetchJsonList(fakePort, 3000);
  assert.equal(fallbackPages.length, 1);
  assert.equal(fallbackPages[0].id, 'v6-page-1');
  assert.deepEqual(dialLog.map(item => item.hostname), ['127.0.0.1', '::1']);
  assert.deepEqual(dialLog.map(item => item.family), [4, 6]);

  dialLog.length = 0;
  const explicitBare = await localApi.fetchJsonList(fakePort, 3000, { host: '::1' });
  assert.equal(explicitBare.length, 1);
  assert.equal(explicitBare[0].id, 'v6-page-1');
  assert.deepEqual(dialLog.map(item => item.hostname), ['::1']);

  dialLog.length = 0;
  const explicitBracket = await localApi.fetchJsonList(fakePort, 3000, { hostname: '[::1]' });
  assert.equal(explicitBracket.length, 1);
  assert.deepEqual(dialLog.map(item => item.hostname), ['::1']);

  await assert.rejects(
    () => localApi.fetchJsonList(fakePort, 1000, { host: 'example.com' }),
    /仅允许连接本机回环/
  );

  dialLog.length = 0;
  const discovered = await localApi.discoverAntigravityCdp({
    port: fakePort,
    strictPort: true,
    timeoutMs: 3000
  });
  assert.equal(discovered.port, fakePort);
  assert.equal(discovered.page.id, 'v6-page-1');
  assert.deepEqual(dialLog.map(item => item.hostname), ['127.0.0.1', '::1']);
});

test('R27-01B: discoverLiveDaemonHubs 与 loadHostAuthBootstrap 支持双栈回环回退及显式回环 host', async (t) => {
  const daemonDir = makeTempDir('acv-r27-daemon-');
  t.after(() => fs.rmSync(daemonDir, { recursive: true, force: true }));
  const ipv6Port = 59441;

  fs.writeFileSync(
    path.join(daemonDir, 'hub_dualstack.json'),
    JSON.stringify({ pid: 991001, httpPort: ipv6Port, csrfToken: 'daemon-v6-secret' })
  );
  fs.writeFileSync(
    path.join(daemonDir, 'ls_explicit_v6.json'),
    JSON.stringify({ pid: 991002, host: '::1', httpPort: ipv6Port, csrfToken: 'daemon-v6-explicit' })
  );

  const hubsDefault = localApi.discoverLiveDaemonHubs({
    daemonDir,
    isPidAlive: pid => pid === 991001
  });
  assert.equal(hubsDefault.length, 1);
  assert.equal(hubsDefault[0].origin, `http://127.0.0.1:${ipv6Port}`);
  assert.deepEqual(hubsDefault[0].origins, [
    `http://127.0.0.1:${ipv6Port}`,
    `http://[::1]:${ipv6Port}`
  ]);

  const hubsExplicitV6 = localApi.discoverLiveDaemonHubs({
    daemonDir,
    host: '[::1]',
    isPidAlive: pid => pid === 991001
  });
  assert.equal(hubsExplicitV6.length, 1);
  assert.equal(hubsExplicitV6[0].origin, `http://[::1]:${ipv6Port}`);
  assert.equal(hubsExplicitV6[0].httpOrigin, `http://[::1]:${ipv6Port}`);

  const hubsFromFileHost = localApi.discoverLiveDaemonHubs({
    daemonDir,
    isPidAlive: pid => pid === 991002
  });
  assert.equal(hubsFromFileHost.length, 1);
  assert.equal(hubsFromFileHost[0].origin, `http://[::1]:${ipv6Port}`);

  const hubsInvalidHost = localApi.discoverLiveDaemonHubs({
    daemonDir,
    host: '192.168.1.99',
    isPidAlive: pid => pid === 991001
  });
  assert.deepEqual(hubsInvalidHost, []);

  const authDefault = localApi.loadHostAuthBootstrap({
    authBootstrap: {
      getActiveLsPort: () => ipv6Port,
      getActiveLsCsrfToken: () => 'boot-tok'
    }
  });
  assert.equal(authDefault.origin, `https://127.0.0.1:${ipv6Port}`);
  assert.deepEqual(authDefault.origins, [
    `https://127.0.0.1:${ipv6Port}`,
    `https://[::1]:${ipv6Port}`
  ]);

  const authExplicitHost = localApi.loadHostAuthBootstrap({
    host: '::1',
    authBootstrap: {
      getActiveLsPort: () => ipv6Port,
      getActiveLsCsrfToken: () => 'boot-tok'
    }
  });
  assert.equal(authExplicitHost.origin, `https://[::1]:${ipv6Port}`);
  assert.deepEqual(authExplicitHost.origins, [
    `https://[::1]:${ipv6Port}`,
    `https://127.0.0.1:${ipv6Port}`
  ]);

  const authFromModHost = localApi.loadHostAuthBootstrap({
    authBootstrap: {
      getActiveLsHost: () => '[::1]',
      getActiveLsPort: () => ipv6Port,
      getActiveLsCsrfToken: () => 'boot-tok'
    }
  });
  assert.equal(authFromModHost.origin, `https://[::1]:${ipv6Port}`);

  const authBadHost = localApi.loadHostAuthBootstrap({
    host: 'evil.invalid',
    authBootstrap: {
      getActiveLsPort: () => ipv6Port,
      getActiveLsCsrfToken: () => 'boot-tok'
    }
  });
  assert.equal(authBadHost, null);

  const triedUrls = [];
  const ipv6OnlyFetch = async (url, init) => {
    triedUrls.push(url);
    if (url.startsWith('http://127.0.0.1:') || url.startsWith('https://127.0.0.1:')) {
      const err = new Error('connect ECONNREFUSED 127.0.0.1');
      err.code = 'ECONNREFUSED';
      throw err;
    }
    if (url === `http://[::1]:${ipv6Port}/`) {
      return {
        status: 200,
        text: async () => '<html><script>window.__APP_CONFIG__ = {"csrfToken":"daemon-v6-secret"};</script></html>'
      };
    }
    if (url === `https://[::1]:${ipv6Port}/`) {
      return {
        status: 200,
        text: async () => '<html><script>window.__APP_CONFIG__ = {"csrfToken":"boot-tok"};</script></html>'
      };
    }
    if (url.endsWith('/GetUserStatus')) {
      return {
        status: 200,
        text: async () => JSON.stringify({ ok: true, token: init?.headers?.['x-codeium-csrf-token'] })
      };
    }
    return { status: 404, text: async () => 'not found' };
  };

  const daemonClient = await localApi.connect({
    daemonDir,
    appDataDir: daemonDir,
    probeTimeoutMs: 500,
    isPidAlive: pid => pid === 991001,
    sessionFetch: ipv6OnlyFetch
  });
  assert.equal(daemonClient.origin, `http://[::1]:${ipv6Port}`);
  const daemonRpc = await daemonClient.call('GetUserStatus', {});
  assert.deepEqual(daemonRpc, { ok: true, token: 'daemon-v6-secret' });
  assert.ok(triedUrls.includes(`http://127.0.0.1:${ipv6Port}/`));
  assert.ok(triedUrls.includes(`http://[::1]:${ipv6Port}/`));

  triedUrls.length = 0;
  const bootClient = await localApi.connect({
    appDataDir: daemonDir,
    probeTimeoutMs: 500,
    authBootstrap: {
      getActiveLsPort: () => ipv6Port,
      getActiveLsCsrfToken: () => 'boot-tok'
    },
    sessionFetch: ipv6OnlyFetch
  });
  assert.equal(bootClient.origin, `https://[::1]:${ipv6Port}`);
  const bootRpc = await bootClient.call('GetUserStatus', {});
  assert.deepEqual(bootRpc, { ok: true, token: 'boot-tok' });
  assert.ok(triedUrls.includes(`https://127.0.0.1:${ipv6Port}/`));
  assert.ok(triedUrls.includes(`https://[::1]:${ipv6Port}/`));
});

test('R27-01C: connectCdpWebSocket 未闭合残片遇到新数据帧自动清空防污染且全部超时 timer 调用 unref', async (t) => {
  const srv = net.createServer(socket => {
    socket.once('data', chunk => {
      performWsHandshake(socket, chunk, () => {
        setTimeout(() => {
          const frames = Buffer.concat([
            buildWsFrame(0x1, '{"stale":"unterminated', false),
            buildWsFrame(0x1, '{"id":1,"result":{"clean":true}}', true),
            buildWsFrame(0x0, ',"orphan":true}', true),
            buildWsFrame(0x1, 'OLD_PARTIAL', false),
            buildWsFrame(0x1, '{"id":2,', false),
            buildWsFrame(0x0, '"result":{"fresh":2}}', true)
          ]);
          socket.write(frames);
        }, 15);
      });
    });
  });
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => srv.close(resolve)));
  const port = srv.address().port;

  const ws = await localApi.connectCdpWebSocket(`ws://127.0.0.1:${port}/devtools/page/frag`, { timeoutMs: 3000 });
  const received = [];
  await new Promise((resolve, reject) => {
    const guard = setTimeout(() => reject(new Error(`timeout receiving frames, got ${received.length}`)), 3000);
    guard.unref();
    ws.addEventListener('message', ev => {
      received.push(JSON.parse(ev.data));
      if (received.length === 2) {
        clearTimeout(guard);
        resolve();
      }
    });
  });
  ws.close();

  assert.deepEqual(received, [
    { id: 1, result: { clean: true } },
    { id: 2, result: { fresh: 2 } }
  ]);

  const localApiSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'local-api.js'), 'utf8');
  const lines = localApiSrc.split(/\r?\n/);
  const globalTimeouts = [];
  for (let i = 0; i < lines.length; i++) {
    if (/\bsetTimeout\s*\(/.test(lines[i]) && !/\.setTimeout\s*\(/.test(lines[i])) {
      globalTimeouts.push({ line: i + 1, block: lines.slice(i, i + 10).join('\n') });
    }
  }
  assert.ok(globalTimeouts.length >= 5);
  for (const item of globalTimeouts) {
    assert.match(item.block, /unref(?:\?\.)?\s*\(/, `line ${item.line} setTimeout must call unref()`);
  }
});

test('R27-02B: isLoopbackWsUrl 严格放行本机回环明文 ws 并拒绝 wss、非回环与非 WS 协议', () => {
  for (const okUrl of [
    'ws://127.0.0.1:58321/devtools/page/1',
    'ws://localhost:58321/devtools/page/2',
    'ws://[::1]:58321/devtools/page/3',
    'ws://[0:0:0:0:0:0:0:1]:58321/devtools/page/4'
  ]) {
    assert.equal(liveI18n.isLoopbackWsUrl(okUrl), true, okUrl);
  }

  for (const badUrl of [
    'wss://127.0.0.1:58321/devtools/page/1',
    'wss://localhost:58321/devtools/page/2',
    'wss://[::1]:58321/devtools/page/3',
    'wss://[0:0:0:0:0:0:0:1]:58321/devtools/page/4',
    'http://127.0.0.1:58321/devtools/page/1',
    'https://[::1]:58321/devtools/page/1',
    'wss://example.com:58321/devtools/page/1',
    'wss://[::2]:58321/devtools/page/1',
    'wss://[fe80::1]:58321/devtools/page/1',
    'ws://10.0.0.2:58321/devtools/page/1',
    '',
    null
  ]) {
    assert.equal(liveI18n.isLoopbackWsUrl(badUrl), false, String(badUrl));
  }
});
