'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const core = require('../lib/meter-core');
const collector = require('../lib/meter-collector');

function createMiniDomForI18n() {
  class MiniNode {
    constructor(nodeType, ownerDocument) {
      this.nodeType = nodeType;
      this.ownerDocument = ownerDocument;
      this.parentElement = null;
      this.parentNode = null;
      this.childNodes = [];
    }
    get firstChild() { return this.childNodes[0] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? (this.parentNode.childNodes[idx + 1] || null) : null;
    }
  }

  class MiniText extends MiniNode {
    constructor(value, ownerDocument) {
      super(3, ownerDocument);
      this.nodeValue = String(value);
    }
    get textContent() { return this.nodeValue; }
    set textContent(v) { this.nodeValue = String(v); }
  }

  class MiniElement extends MiniNode {
    constructor(tagName, ownerDocument) {
      super(1, ownerDocument);
      this.tagName = String(tagName || 'DIV').toUpperCase();
      this.attrs = new Map();
      this.isContentEditable = false;
      this.className = '';
    }
    setAttribute(k, v) { this.attrs.set(String(k), String(v)); }
    getAttribute(k) { return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null; }
    hasAttribute(k) { return this.attrs.has(String(k)); }
    appendChild(child) {
      child.parentNode = this;
      child.parentElement = this;
      this.childNodes.push(child);
      return child;
    }
    matches(sel) {
      const parts = String(sel || '').split(',').map(s => s.trim()).filter(Boolean);
      for (const p of parts) {
        const mEq = p.match(/^\[([^=\]]+)="([^"]*)"\]$/);
        if (mEq && this.getAttribute(mEq[1]) === mEq[2]) return true;
        const mHas = p.match(/^\[([^=\]]+)\]$/);
        if (mHas && this.hasAttribute(mHas[1])) return true;
      }
      return false;
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.nodeType === 1 && cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
  }

  const doc = {
    body: null,
    documentElement: null,
    readyState: 'complete',
    title: 'Antigravity',
    addEventListener() {},
    removeEventListener() {},
    createElement(tag) { return new MiniElement(tag, doc); },
    createTextNode(txt) { return new MiniText(txt, doc); }
  };
  doc.documentElement = new MiniElement('HTML', doc);
  doc.body = new MiniElement('BODY', doc);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

test('PR #187: meter-core 反向解析汉化推理深度并输出统一中文展示标签', () => {
  const cases = [
    ['Gemini 4 Neon (高思考)', 'Gemini 4 Neon', 'High'],
    ['Gemini 4 Neon 低思考', 'Gemini 4 Neon', 'Low'],
    ['GPT-5.3 (超高)', 'GPT-5.3', 'Extra High'],
    ['Claude Opus 4.6 极低', 'Claude Opus 4.6', 'Minimal'],
    ['Claude Opus 4.6 (最高)', 'Claude Opus 4.6', 'Max']
  ];
  for (const [input, expBase, expEffort] of cases) {
    const parsed = core.splitModelDisplayAndEffort(input);
    assert.equal(parsed.baseLabel, expBase, `baseLabel mismatch for ${input}`);
    assert.equal(parsed.effort, expEffort, `effort mismatch for ${input}`);
  }
  assert.equal(core.formatEffortLabel('Minimal', 'zh-CN'), '极低');
  assert.equal(core.formatEffortLabel('High', 'zh-CN'), '高思考');
  assert.equal(core.formatEffortLabel('Max', 'zh-CN'), '最高');
});

test('PR #187: 冷启动宿主未就绪缓冲 + 空缓存首次打开穿透一次 15 分钟冷却 + 拿到快照恢复严格限流', async () => {
  const http = require('node:http');
  const reqLog = [];
  let hostReady = false;
  const srv = http.createServer((req, res) => {
    const now = Date.now();
    if (!hostReady) {
      reqLog.push({ url: req.url, at: now, status: 503 });
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'service starting' }));
      return;
    }
    if (req.url.includes('GetUserStatus')) {
      reqLog.push({ url: req.url, at: now, status: 200 });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        userStatus: {
          email: 'coldstart@example.com',
          userTier: { id: 'g1-pro-tier', name: 'Google AI Pro' },
          cascadeModelConfigData: {
            clientModelConfigs: [{
              label: 'Gemini 4 Neon',
              modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' },
              quotaInfo: { remainingFraction: 0.9, resetTime: '2026-12-05T00:00:00Z' }
            }]
          }
        }
      }));
      return;
    }
    if (req.url.includes('RetrieveUserQuotaSummary')) {
      reqLog.push({ url: req.url, at: now, status: 200 });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        response: {
          groups: [{
            groupId: 'shared_gemini_main',
            quotas: [{ windowDurationSeconds: 18000, remainingFraction: 0.9, resetTime: '2026-12-05T00:00:00Z' }]
          }]
        }
      }));
      return;
    }
    reqLog.push({ url: req.url, at: now, status: 200 });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${srv.address().port}`;
  try {
    collector.resetQuotaHostCacheForTest();
    const baseOpts = {
      origin,
      csrfToken: 'tok-cold',
      authBootstrap: { getActiveLsBaseUrl: () => origin, getActiveLsCsrfToken: () => 'tok-cold' },
      allowDaemonFallback: false,
      allowHostOriginFallback: false,
      enforceAutoQuotaGate: true,
      autoQuotaRefreshEnabled: true,
      autoQuotaRefreshIntervalMin: 15
    };

    const t0 = Date.now();
    const r1 = await collector.fetchQuotaSnapshotFromHost({
      ...baseOpts,
      source: 'startup_initial',
      allowEmptyCacheRetry: true
    });
    assert.equal(r1.ok, false, '宿主未就绪(503)首查应返回失败');
    const reqsBeforeReady = reqLog.length;
    assert.ok(reqsBeforeReady >= 1 && reqLog.every(r => r.status === 503), '就绪前请求均应记录 503');

    hostReady = true;
    const r2 = await collector.fetchQuotaSnapshotFromHost({
      ...baseOpts,
      source: 'panel_open',
      allowEmptyCacheRetry: true
    });
    assert.equal(r2.ok, true, `空缓存首次打开面板必须穿透冷却拿到快照: ${JSON.stringify(r2)}`);
    const reqsAfterReady = reqLog.length;
    assert.ok(reqsAfterReady > reqsBeforeReady, '穿透冷却后必须真实发出宿主请求');
    assert.ok(reqLog.slice(reqsBeforeReady).some(r => r.status === 200), '就绪后应收到 200 响应');

    const r3 = await collector.fetchQuotaSnapshotFromHost({
      ...baseOpts,
      source: 'panel_open',
      allowEmptyCacheRetry: true
    });
    assert.equal(r3.ok, true, '命中冷却应返回已有快照');
    assert.equal(reqLog.length, reqsAfterReady, '拿到快照后不得再次发起远端请求，严格恢复 15 分钟冷却');

    const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'main.js'), 'utf8');
    assert.match(mainSrc, /hasCsrfNow\s*\|\|\s*\(Date\.now\(\)\s*-\s*startupQuotaBootAtMs\)\s*>=\s*2500/);
    assert.match(mainSrc, /startupQuotaRetryCount\s*<\s*2/);
    assert.match(mainSrc, /const retryDelayMs = startupQuotaRetryCount === 1 \? 3000 : 6000/);
    console.log('[PR #187 cold-start trace]', JSON.stringify({
      elapsedMs: Date.now() - t0,
      reqsBeforeReady,
      reqsAfterReady,
      reqsAfterThirdCall: reqLog.length,
      statuses: reqLog.map(r => `${r.url.split('/').pop()}:${r.status}`)
    }));
  } finally {
    srv.close();
  }
});
