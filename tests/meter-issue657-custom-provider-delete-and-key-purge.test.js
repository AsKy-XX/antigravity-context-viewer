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
const vm = require('node:vm');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const ROOT = path.resolve(__dirname, '..');
const customModels = require(path.join(ROOT, 'lib', 'custom-models.js'));
const providerCatalog = require(path.join(ROOT, 'lib', 'provider-catalog.js'));
const modelPricing = require(path.join(ROOT, 'lib', 'model-pricing.js'));
const modelIcons = require(path.join(ROOT, 'lib', 'model-icons.js'));
const { auditUiThemeTokens } = require(path.join(ROOT, 'scripts', 'check-ui-theme-tokens.js'));
const { CdpClient, findBrowserExecutable, waitForPageReady } = require(
  path.join(ROOT, 'tests', 'host-settings-browser-fixture.js')
);

const EXT_MODELS_UI_PATH = path.join(ROOT, 'src', 'renderer', 'external-models-ui.js');
const I18N_PATH = path.join(ROOT, 'src', 'renderer', 'i18n.js');
const LOCALES_DIR = path.join(ROOT, 'src', 'renderer', 'locales');
const PACKED_LOCALES_PATH = path.join(ROOT, 'i18n', 'panel-locales-packed.json');

function scanOrdinaryCommentsLexical(src) {
  const SLASH = 47;
  const STAR = 42;
  const BACKSLASH = 92;
  const NEWLINE = 10;
  const SQUOTE = 39;
  const DQUOTE = 34;
  const BACKTICK = 96;
  const DOLLAR = 36;
  const LBRACE = 123;
  const RBRACE = 125;

  const htmlOpen = String.fromCharCode(60, 33, 45, 45);
  const htmlClose = String.fromCharCode(45, 45, 62);
  const blockOpen = String.fromCharCode(47, 42);
  const blockClose = String.fromCharCode(42, 47);

  const isAllowedDirective = (txt) =>
    /@(?:ag-ide-exclude-(?:start|end)|INSERT_[A-Z0-9_]+)/.test(txt);

  const hits = [];
  let i = 0;
  let line = 1;
  const len = src.length;
  let prevTokenType = 'start';
  let prevWord = '';
  const templateBraceStack = [];
  const regexPrefixWords = new Set([
    'return',
    'throw',
    'case',
    'delete',
    'void',
    'typeof',
    'instanceof',
    'in',
    'of',
    'new',
    'yield',
    'await',
    'else',
    'do'
  ]);
  const canStartRegex = () =>
    prevTokenType === 'start' ||
    prevTokenType === 'punct' ||
    (prevTokenType === 'word' && regexPrefixWords.has(prevWord));

  const scanStringChunk = (chunk, startLine, kindPrefix) => {
    let pos = 0;
    while (pos < chunk.length) {
      const hIdx = chunk.indexOf(htmlOpen, pos);
      if (hIdx === -1) break;
      const hEnd = chunk.indexOf(htmlClose, hIdx + 4);
      const raw = hEnd >= 0 ? chunk.slice(hIdx, hEnd + 3) : chunk.slice(hIdx, hIdx + 48);
      if (!isAllowedDirective(raw)) {
        const nlCount = (chunk.slice(0, hIdx).match(/\n/g) || []).length;
        hits.push({
          line: startLine + nlCount,
          kind: `${kindPrefix}_html`,
          text: raw.slice(0, 80)
        });
      }
      pos = hEnd >= 0 ? hEnd + 3 : chunk.length;
    }
    pos = 0;
    while (pos < chunk.length) {
      const cIdx = chunk.indexOf(blockOpen, pos);
      if (cIdx === -1) break;
      const cEnd = chunk.indexOf(blockClose, cIdx + 2);
      const raw = cEnd >= 0 ? chunk.slice(cIdx, cEnd + 2) : chunk.slice(cIdx, cIdx + 48);
      if (!isAllowedDirective(raw)) {
        const nlCount = (chunk.slice(0, cIdx).match(/\n/g) || []).length;
        hits.push({ line: startLine + nlCount, kind: `${kindPrefix}_css`, text: raw.slice(0, 80) });
      }
      pos = cEnd >= 0 ? cEnd + 2 : chunk.length;
    }
  };

  const readTemplateSegment = () => {
    const chunkStart = i;
    const chunkStartLine = line;
    while (i < len) {
      const code = src.charCodeAt(i);
      if (code === BACKSLASH) {
        if (i + 1 < len && src.charCodeAt(i + 1) === NEWLINE) line += 1;
        i += 2;
        continue;
      }
      if (code === NEWLINE) {
        line += 1;
        i += 1;
        continue;
      }
      if (code === BACKTICK) {
        scanStringChunk(src.slice(chunkStart, i), chunkStartLine, 'template');
        i += 1;
        prevTokenType = 'value';
        prevWord = '';
        return;
      }
      if (code === DOLLAR && i + 1 < len && src.charCodeAt(i + 1) === LBRACE) {
        scanStringChunk(src.slice(chunkStart, i), chunkStartLine, 'template');
        i += 2;
        templateBraceStack.push(0);
        prevTokenType = 'punct';
        prevWord = '';
        return;
      }
      i += 1;
    }
  };

  while (i < len) {
    const c = src.charCodeAt(i);
    if (c === NEWLINE) {
      line += 1;
      i += 1;
      continue;
    }
    if (c === 32 || c === 9 || c === 13) {
      i += 1;
      continue;
    }
    if (c === SQUOTE || c === DQUOTE) {
      const q = c;
      const strStart = i + 1;
      const strStartLine = line;
      i += 1;
      while (i < len) {
        const sc = src.charCodeAt(i);
        if (sc === BACKSLASH) {
          if (i + 1 < len && src.charCodeAt(i + 1) === NEWLINE) line += 1;
          i += 2;
          continue;
        }
        if (sc === NEWLINE) line += 1;
        if (sc === q) {
          scanStringChunk(src.slice(strStart, i), strStartLine, 'string');
          i += 1;
          break;
        }
        i += 1;
      }
      prevTokenType = 'value';
      prevWord = '';
      continue;
    }
    if (c === BACKTICK) {
      i += 1;
      readTemplateSegment();
      continue;
    }
    if (c === LBRACE) {
      if (templateBraceStack.length > 0) templateBraceStack[templateBraceStack.length - 1] += 1;
      i += 1;
      prevTokenType = 'punct';
      prevWord = '';
      continue;
    }
    if (c === RBRACE) {
      if (
        templateBraceStack.length > 0 &&
        templateBraceStack[templateBraceStack.length - 1] === 0
      ) {
        templateBraceStack.pop();
        i += 1;
        readTemplateSegment();
        continue;
      }
      if (templateBraceStack.length > 0) templateBraceStack[templateBraceStack.length - 1] -= 1;
      i += 1;
      prevTokenType = 'close';
      prevWord = '';
      continue;
    }
    if (c === SLASH && i + 1 < len) {
      const next = src.charCodeAt(i + 1);
      if (next === SLASH) {
        const nl = src.indexOf('\n', i + 2);
        const raw = nl >= 0 ? src.slice(i, nl) : src.slice(i);
        if (!isAllowedDirective(raw)) hits.push({ line, kind: 'js_line', text: raw.slice(0, 80) });
        i = nl >= 0 ? nl : len;
        continue;
      }
      if (next === STAR) {
        const startLine = line;
        const end = src.indexOf(blockClose, i + 2);
        const raw = end >= 0 ? src.slice(i, end + 2) : src.slice(i);
        if (!isAllowedDirective(raw)) {
          hits.push({ line: startLine, kind: 'js_block', text: raw.slice(0, 80) });
        }
        for (const ch of raw) if (ch === '\n') line += 1;
        i = end >= 0 ? end + 2 : len;
        continue;
      }
      if (canStartRegex()) {
        i += 1;
        let inClass = false;
        while (i < len) {
          const rc = src.charCodeAt(i);
          if (rc === BACKSLASH) {
            i += 2;
            continue;
          }
          if (rc === 91) inClass = true;
          else if (rc === 93) inClass = false;
          else if (rc === SLASH && !inClass) {
            i += 1;
            while (i < len && /[a-z]/i.test(src[i])) i += 1;
            break;
          }
          if (rc === NEWLINE) {
            line += 1;
            break;
          }
          i += 1;
        }
        prevTokenType = 'value';
        prevWord = '';
        continue;
      }
    }
    if (/[A-Za-z0-9_$]/.test(src[i])) {
      const start = i;
      i += 1;
      while (i < len && /[A-Za-z0-9_$]/.test(src[i])) i += 1;
      prevWord = src.slice(start, i);
      prevTokenType = 'word';
      continue;
    }
    if (src[i] === ')' || src[i] === ']') {
      prevTokenType = 'close';
    } else {
      prevTokenType = 'punct';
    }
    prevWord = '';
    i += 1;
  }
  return hits;
}

function buildI18nBundleJs() {
  const raw = fs.readFileSync(I18N_PATH, 'utf8');
  const marker = ['/', '*', ' @INSERT_PANEL_LOCALES ', '*', '/ {}'].join('');
  return raw.replace(marker, () => '{}');
}

function buildExtModelsBundleJs() {
  const raw = fs.readFileSync(EXT_MODELS_UI_PATH, 'utf8');
  const marker = ['/', '*', ' @INSERT_MODEL_ICON_SPRITE ', '*', "/ ''"].join('');
  return raw.replace(marker, () => JSON.stringify(modelIcons.MODEL_ICON_SPRITE || ''));
}

async function launchExtModelsBrowser(t) {
  const browser = findBrowserExecutable().path;
  assert.ok(browser, 'A local Chromium or Edge browser must be available for Issue #657 E2E tests');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-issue657-e2e-'));
  const userDataDir = path.join(tmpDir, 'profile');
  const modelsFile = path.join(tmpDir, 'context-viewer-models.json');
  fs.mkdirSync(userDataDir, { recursive: true });

  const i18nJs = buildI18nBundleJs();
  const extModelsJs = buildExtModelsBundleJs();
  const pageHtml = [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8" />',
    '<title>Issue 657 External Models E2E</title>',
    '<style>',
    ':root {',
    '  --ag-host-bg: #141414;',
    '  --ag-host-fg: #f4f4f4;',
    '  --ag-host-muted: #9a9a9a;',
    '  --ag-host-border: #2f2f2f;',
    '  --ag-host-control-border: #383838;',
    '  --ag-host-accent: #7748cf;',
    '  --ag-host-accent-fg: #ffffff;',
    '  --ag-panel-surface: #1b1b1b;',
    '  --ag-panel-card: #1d1d1d;',
    '  --ag-panel-row-bg: #222222;',
    '  --ag-panel-popover-bg: #1e1e1e;',
    '  --ag-panel-popover-fg: #f4f4f4;',
    '}',
    'html, body { margin: 0; padding: 16px; background: var(--ag-host-bg); color: var(--ag-host-fg); font-family: system-ui, sans-serif; }',
    '#ext-mount { max-width: 960px; margin: 0 auto; }',
    '</style>',
    '</head>',
    '<body data-fixture="booting">',
    '<div id="ext-mount"></div>',
    '<script src="/i18n.js"></script>',
    '<script src="/external-models-ui.js"></script>',
    '<script>',
    '(() => {',
    '  const styleEl = document.createElement("style");',
    '  styleEl.textContent = buildExternalModelsCenterCss();',
    '  document.head.appendChild(styleEl);',
    '  const mount = document.getElementById("ext-mount");',
    '  const apiLog = [];',
    '  const ctrl = createExternalModelsController({',
    '    getContainer: () => mount,',
    '    callCustomModelsApi: async (payload) => {',
    '      const resp = await fetch("/api/custom-models", {',
    '        method: "POST",',
    '        headers: { "Content-Type": "application/json" },',
    '        body: JSON.stringify(payload || {})',
    '      });',
    '      const data = await resp.json();',
    '      apiLog.push({ payload, response: data });',
    '      return data;',
    '    }',
    '  });',
    '  window.__ISSUE657__ = { ctrl, apiLog, mount };',
    '  document.body.dataset.fixture = "ready";',
    '})();',
    '</script>',
    '</body>',
    '</html>'
  ].join('\n');

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(pageHtml);
      return;
    }
    if (req.method === 'GET' && req.url === '/i18n.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(i18nJs);
      return;
    }
    if (req.method === 'GET' && req.url === '/external-models-ui.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(extModelsJs);
      return;
    }
    if (req.method === 'POST' && req.url === '/api/custom-models') {
      const chunks = [];
      req.on('data', (ch) => chunks.push(ch));
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          if (body && body.save) {
            const savedPanel = customModels.saveConfig(body.save, modelsFile);
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(
              JSON.stringify({
                ok: true,
                config: savedPanel,
                presets: providerCatalog.presets,
                prices: modelPricing.rates,
                lsAttached: true,
                needsLsRestart: false
              })
            );
            return;
          }
          const currentPanel = customModels.panelConfig(customModels.readConfig(modelsFile));
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ok: true,
              config: currentPanel,
              presets: providerCatalog.presets,
              prices: modelPricing.rates,
              lsAttached: true,
              needsLsRestart: false
            })
          );
        } catch (err) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
        }
      });
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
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
      '--window-size=1280,900',
      `${origin}/`
    ],
    { stdio: 'ignore', windowsHide: true }
  );
  let launchError = null;
  const closed = new Promise((resolve) => proc.once('close', resolve));
  proc.on('error', (err) => {
    launchError = err;
  });

  let cdp = null;
  async function waitForShutdown(promise, ms) {
    let timer;
    try {
      await Promise.race([
        promise,
        new Promise((resolve) => {
          timer = setTimeout(resolve, ms);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  t.after(async () => {
    try {
      server.close();
      server.closeAllConnections?.();
    } catch {}
    if (cdp) {
      await waitForShutdown(Promise.race([closed, cdp.send('Browser.close').catch(() => {})]), 600);
      cdp.close();
      await waitForShutdown(closed, 1200);
    }
    if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
      proc.kill();
      if (process.platform === 'win32') {
        try {
          spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true
          });
        } catch {}
      }
      await waitForShutdown(closed, 1200);
    }
    proc.unref();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    } catch {}
  });

  const deadline = Date.now() + 15000;
  while (!cdp && Date.now() < deadline) {
    if (launchError) throw launchError;
    await delay(75);
    try {
      const port = Number(
        fs.readFileSync(path.join(userDataDir, 'DevToolsActivePort'), 'utf8').split('\n')[0]
      );
      if (!port) continue;
      const tabs = await (
        await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })
      ).json();
      const tab = tabs.find((entry) => entry.type === 'page' && entry.url === `${origin}/`);
      if (tab) cdp = new CdpClient(tab.webSocketDebuggerUrl);
    } catch {}
  }
  assert.ok(cdp, 'Headless Chromium must connect via CDP');
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await waitForPageReady(
    cdp,
    'document.body?.dataset.fixture === "ready" && document.readyState === "complete"',
    10000
  );

  const evaluate = (expr) => cdp.evaluate(expr);
  const waitFor = (expr, timeoutMs = 10000) => waitForPageReady(cdp, `Boolean(${expr})`, timeoutMs);
  return { cdp, modelsFile, evaluate, waitFor };
}

test('Issue657-1: lexical zero-comment gate, Object.hasOwn hygiene, UI theme tokens, and 32-locale i18n keys', () => {
  const selfPath = __filename;
  const selfSrc = fs.readFileSync(selfPath, 'utf8');
  const extUiSrc = fs.readFileSync(EXT_MODELS_UI_PATH, 'utf8');

  assert.deepEqual(scanOrdinaryCommentsLexical(selfSrc), []);
  assert.deepEqual(scanOrdinaryCommentsLexical(extUiSrc), []);
  const forbiddenHasOwnProp = '.' + 'hasOwn' + 'Property';
  assert.equal(selfSrc.includes(forbiddenHasOwnProp), false);
  assert.equal(extUiSrc.includes(forbiddenHasOwnProp), false);

  const requiredKeys = [
    'extModels.btn.deleteProvider',
    'extModels.btn.clearSavedProvider',
    'extModels.msg.pendingDeleteApply'
  ];

  const i18nSrc = buildI18nBundleJs();
  const ctx = vm.createContext({
    console,
    Intl,
    URL,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Map,
    Set,
    RegExp,
    String,
    Number,
    Boolean
  });
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.runInContext(`${i18nSrc}\nglobalThis.__PANEL_I18N__ = PANEL_I18N;`, ctx);
  const panelI18n = ctx.__PANEL_I18N__;

  for (const key of requiredKeys) {
    assert.ok(Object.hasOwn(panelI18n, key), `PANEL_I18N missing ${key}`);
    for (const baseLang of ['zh-CN', 'zh-TW', 'en']) {
      assert.equal(typeof panelI18n[key][baseLang], 'string');
      assert.ok(panelI18n[key][baseLang].trim().length > 0);
    }
    assert.equal(panelI18n[key]['zh-CN'].includes('\u3002'), false);
    assert.equal(panelI18n[key]['zh-TW'].includes('\u3002'), false);
  }
  assert.ok(panelI18n['extModels.msg.pendingDeleteApply']['zh-CN'].includes('{name}'));
  assert.ok(panelI18n['extModels.msg.pendingDeleteApply']['zh-TW'].includes('{name}'));
  assert.ok(panelI18n['extModels.msg.pendingDeleteApply'].en.includes('{name}'));

  const localeFiles = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort();
  assert.equal(localeFiles.length, 29);

  for (const lf of localeFiles) {
    const bundle = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, lf), 'utf8'));
    for (const key of requiredKeys) {
      assert.ok(Object.hasOwn(bundle, key), `${lf} missing ${key}`);
      assert.equal(typeof bundle[key], 'string');
      assert.ok(bundle[key].trim().length > 0, `${lf} empty ${key}`);
    }
    assert.ok(
      bundle['extModels.msg.pendingDeleteApply'].includes('{name}'),
      `${lf} pendingDeleteApply missing {name}`
    );
  }

  const packed = JSON.parse(fs.readFileSync(PACKED_LOCALES_PATH, 'utf8'));
  const packedKeys = JSON.parse(packed.keysJson);
  for (const key of requiredKeys) {
    assert.ok(packedKeys.includes(key), `panel-locales-packed.json missing ${key}`);
  }

  const themeReport = auditUiThemeTokens({ rootDir: ROOT, checkDocs: false });
  assert.equal(themeReport.ok, true);
  assert.deepEqual(themeReport.violations, []);
});

test(
  'Issue657-2: real headless Chromium E2E direct deletion of saved custom provider with active multi-level models purges endpoint, customHeaders, and API key from disk',
  { timeout: 60000 },
  async (t) => {
    const env = await launchExtModelsBrowser(t);
    await env.evaluate('window.__ISSUE657__.ctrl.load(true)');
    await env.waitFor('document.querySelector("[data-action=\\"add-custom-provider\\"]")');

    await env.evaluate(`(() => {
      document.querySelector('[data-action="add-custom-provider"]').click();
    })()`);

    const draftBtnInfo = await env.evaluate(`(() => {
      const rmDraft = document.querySelector('#ctx-ext-btn-remove-draft');
      const delSaved = document.querySelector('#ctx-ext-btn-delete-provider');
      return {
        hasDraftBtn: Boolean(rmDraft),
        draftAction: rmDraft?.getAttribute('data-action') || '',
        draftText: rmDraft?.textContent?.trim() || '',
        hasDeleteSavedBtn: Boolean(delSaved),
        activeKey: window.__ISSUE657__.ctrl.getState().activeProviderKey
      };
    })()`);
    assert.equal(draftBtnInfo.hasDraftBtn, true);
    assert.equal(draftBtnInfo.draftAction, 'remove-draft-provider');
    assert.equal(draftBtnInfo.draftText, '移除草稿');
    assert.equal(draftBtnInfo.hasDeleteSavedBtn, false);
    const customProviderId = draftBtnInfo.activeKey;
    assert.ok(customProviderId.startsWith('custom_'));

    await env.evaluate(`(() => {
      const setVal = (sel, val) => {
        const el = document.querySelector(sel);
        if (!el) throw new Error('Missing element ' + sel);
        el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal('[data-ext-field="provider-name"]', 'My Responses Gateway');
      document.querySelector('#ctx-ext-protocol-trigger').click();
      document.querySelector('#ctx-ext-protocol-menu [data-value="responses"]').click();
      setVal('[data-ext-field="base-url"]', 'https://gateway.example.com/v1');
      setVal('[data-ext-field="api-key"]', 'sk-secret-issue657-key-12345');
      setVal('[data-ext-field="custom-headers"]', 'X-Team-Secret: top-secret-hdr');

      const findAddModelBtn = () => Array.from(document.querySelectorAll('.ctx-ext-toolbar button')).find(
        (b) => b.textContent && b.textContent.includes('手动添加模型')
      );
      findAddModelBtn().click();
      let idInputs = document.querySelectorAll('[data-ext-model-input$=":id"]');
      let lblInputs = document.querySelectorAll('[data-ext-model-input$=":label"]');
      idInputs[0].value = 'gpt-5.4-gateway';
      idInputs[0].dispatchEvent(new Event('input', { bubbles: true }));
      lblInputs[0].value = 'GPT 5.4 Gateway';
      lblInputs[0].dispatchEvent(new Event('input', { bubbles: true }));
      const firstCardOffPill = document.querySelectorAll('.ctx-ext-model-card')[0]
        .querySelectorAll('.ctx-ext-effort-pill')[0];
      if (firstCardOffPill.getAttribute('aria-pressed') === 'true') {
        firstCardOffPill.click();
      }

      findAddModelBtn().click();
      idInputs = document.querySelectorAll('[data-ext-model-input$=":id"]');
      lblInputs = document.querySelectorAll('[data-ext-model-input$=":label"]');
      idInputs[1].value = 'gpt-5.4-mini-gateway';
      idInputs[1].dispatchEvent(new Event('input', { bubbles: true }));
      lblInputs[1].value = 'GPT 5.4 Mini';
      lblInputs[1].dispatchEvent(new Event('input', { bubbles: true }));

      document.querySelector('[data-subagent-mode="custom"]').click();
      const proTrigger = document.querySelector('#ctx-ext-subagent-slot-pro-trigger');
      if (proTrigger) {
        proTrigger.click();
        const opt = document.querySelector('#ctx-ext-subagent-slot-pro-menu [data-value$="::gpt-5.4-gateway"]');
        if (opt) opt.click();
      }
      document.querySelector('#ctx-ext-btn-save').click();
    })()`);

    await env.waitFor(
      'window.__ISSUE657__.ctrl.getState().isDirty === false && document.querySelector("#ctx-ext-btn-save")?.getAttribute("data-apply-state") === "applied"'
    );

    const savedDisk = customModels.readConfig(env.modelsFile);
    assert.equal(savedDisk.providers.length, 1);
    const savedProv = savedDisk.providers[0];
    assert.equal(savedProv.id, customProviderId);
    assert.equal(savedProv.name, 'My Responses Gateway');
    assert.equal(savedProv.protocol, 'responses');
    assert.equal(savedProv.baseUrl, 'https://gateway.example.com/v1');
    assert.equal(savedProv.apiKey, 'sk-secret-issue657-key-12345');
    assert.equal(savedProv.customHeaders['X-Team-Secret'], 'top-secret-hdr');
    assert.equal(savedProv.models.length, 2);
    const thinkingModel = savedProv.models.find((m) => m.id === 'gpt-5.4-gateway');
    const secondModel = savedProv.models.find((m) => m.id === 'gpt-5.4-mini-gateway');
    assert.ok(Number.isInteger(thinkingModel.slot));
    assert.deepEqual(thinkingModel.levels, ['low', 'high', 'max']);
    assert.ok(thinkingModel.levelSlots && Object.keys(thinkingModel.levelSlots).length === 2);
    assert.ok(Number.isInteger(secondModel.slot));
    assert.equal(savedDisk.subagentRouting.mode, 'custom');
    assert.equal(savedDisk.subagentRouting.targetModelId, `${customProviderId}::gpt-5.4-gateway`);
    assert.equal(
      savedDisk.subagentRouting.slotOverrides.pro,
      `${customProviderId}::gpt-5.4-gateway`
    );

    const expectedRetiredSlots = [
      thinkingModel.slot,
      ...Object.values(thinkingModel.levelSlots),
      secondModel.slot,
      ...(secondModel.levelSlots ? Object.values(secondModel.levelSlots) : [])
    ];

    await env.evaluate('window.__ISSUE657__.ctrl.load(true)');
    await env.waitFor(`document.querySelector('[data-provider-tab="${customProviderId}"]')`);
    await env.evaluate(`(() => {
      document.querySelector('[data-provider-tab="${customProviderId}"]').click();
    })()`);

    const savedDeleteBtnState = await env.evaluate(`(() => {
      const btn = document.querySelector('#ctx-ext-btn-delete-provider');
      const rect = btn ? btn.getBoundingClientRect() : null;
      return {
        exists: Boolean(btn),
        action: btn?.getAttribute('data-action') || '',
        text: btn?.textContent?.trim() || '',
        hasDangerClass: Boolean(btn?.classList?.contains('ctx-ext-btn-danger')),
        visible: Boolean(rect && rect.width > 0 && rect.height > 0),
        hasDraftBtn: Boolean(document.querySelector('#ctx-ext-btn-remove-draft'))
      };
    })()`);
    assert.equal(savedDeleteBtnState.exists, true);
    assert.equal(savedDeleteBtnState.action, 'delete-provider');
    assert.equal(savedDeleteBtnState.text, '删除提供商');
    assert.equal(savedDeleteBtnState.hasDangerClass, true);
    assert.equal(savedDeleteBtnState.visible, true);
    assert.equal(savedDeleteBtnState.hasDraftBtn, false);

    await env.evaluate(`(() => {
      document.querySelector('#ctx-ext-btn-delete-provider').click();
    })()`);

    const afterDeleteClick = await env.evaluate(`(() => {
      const tabs = Array.from(document.querySelectorAll('.ctx-ext-provider-tabs [role="tab"][data-provider-tab]'))
        .map((el) => el.getAttribute('data-provider-tab'));
      const saveBtn = document.querySelector('#ctx-ext-btn-save');
      const fb = document.querySelector('#ctx-ext-feedback');
      const st = window.__ISSUE657__.ctrl.getState();
      return {
        tabs,
        saveDisabled: Boolean(saveBtn?.disabled),
        applyState: saveBtn?.getAttribute('data-apply-state') || '',
        feedbackText: fb?.textContent || '',
        feedbackHasError: Boolean(fb?.classList?.contains('is-error')),
        subagentRouting: st.subagentRouting,
        isDirty: st.isDirty
      };
    })()`);
    assert.equal(afterDeleteClick.tabs.includes(customProviderId), false);
    assert.equal(afterDeleteClick.subagentRouting.targetModelId, '');
    assert.equal(Object.hasOwn(afterDeleteClick.subagentRouting.slotOverrides, 'pro'), false);
    assert.ok(afterDeleteClick.feedbackText.includes('My Responses Gateway'));
    assert.ok(afterDeleteClick.feedbackText.includes('应用外部模型配置'));
    assert.equal(afterDeleteClick.feedbackHasError, false);
    assert.equal(afterDeleteClick.saveDisabled, false);
    assert.equal(afterDeleteClick.applyState, 'dirty');
    assert.equal(afterDeleteClick.isDirty, true);

    await env.evaluate(`(() => {
      document.querySelector('#ctx-ext-btn-save').click();
    })()`);
    await env.waitFor(
      'window.__ISSUE657__.ctrl.getState().isDirty === false && document.querySelector("#ctx-ext-btn-save")?.getAttribute("data-apply-state") === "applied"'
    );

    const afterApplyFeedback = await env.evaluate(`(() => {
      const fb = document.querySelector('#ctx-ext-feedback');
      const lastApi = window.__ISSUE657__.apiLog[window.__ISSUE657__.apiLog.length - 1];
      return {
        feedbackText: fb?.textContent || '',
        feedbackHasError: Boolean(fb?.classList?.contains('is-error')),
        lastOk: Boolean(lastApi?.response?.ok),
        lastError: lastApi?.response?.error || ''
      };
    })()`);
    assert.equal(afterApplyFeedback.lastOk, true);
    assert.equal(afterApplyFeedback.lastError, '');
    assert.equal(afterApplyFeedback.feedbackHasError, false);
    assert.equal(afterApplyFeedback.feedbackText.includes('模型配置已变化'), false);

    const rawAfterDelete = fs.readFileSync(env.modelsFile, 'utf8');
    assert.equal(rawAfterDelete.includes('sk-secret-issue657-key-12345'), false);
    assert.equal(rawAfterDelete.includes('top-secret-hdr'), false);
    assert.equal(rawAfterDelete.includes('gateway.example.com'), false);
    assert.equal(rawAfterDelete.includes(customProviderId), false);

    const purgedDisk = customModels.readConfig(env.modelsFile);
    assert.deepEqual(purgedDisk.providers, []);
    for (const retiredSlot of expectedRetiredSlots) {
      assert.ok(
        purgedDisk.retiredSlots.includes(retiredSlot),
        `Expected retiredSlots to include ${retiredSlot}`
      );
    }

    await env.evaluate('window.__ISSUE657__.ctrl.load(true)');
    const tabsAfterReload = await env.evaluate(`(() => {
      return Array.from(document.querySelectorAll('.ctx-ext-provider-tabs [role="tab"][data-provider-tab]'))
        .map((el) => el.getAttribute('data-provider-tab'));
    })()`);
    assert.equal(tabsAfterReload.includes(customProviderId), false);
  }
);

test(
  'Issue657-3: real headless Chromium E2E deleting 0-model saved custom provider after Remove All Models purges provider and API key from disk',
  { timeout: 60000 },
  async (t) => {
    const env = await launchExtModelsBrowser(t);
    await env.evaluate('window.__ISSUE657__.ctrl.load(true)');
    await env.waitFor('document.querySelector("[data-action=\\"add-custom-provider\\"]")');

    const customProviderId = await env.evaluate(`(() => {
      document.querySelector('[data-action="add-custom-provider"]').click();
      const setVal = (sel, val) => {
        const el = document.querySelector(sel);
        el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal('[data-ext-field="provider-name"]', 'Empty Survivor Gateway');
      setVal('[data-ext-field="base-url"]', 'https://survivor.example.com/v1');
      setVal('[data-ext-field="api-key"]', 'sk-survivor-key-657');
      const addModelBtn = Array.from(document.querySelectorAll('.ctx-ext-toolbar button')).find(
        (b) => b.textContent && b.textContent.includes('手动添加模型')
      );
      addModelBtn.click();
      const idInp = document.querySelector('[data-ext-model-input$=":id"]');
      idInp.value = 'm-survive';
      idInp.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#ctx-ext-btn-save').click();
      return window.__ISSUE657__.ctrl.getState().activeProviderKey;
    })()`);

    await env.waitFor('window.__ISSUE657__.ctrl.getState().isDirty === false');

    await env.evaluate(`(() => {
      document.querySelector('#ctx-ext-btn-clear-all').click();
      document.querySelector('#ctx-ext-btn-save').click();
    })()`);
    await env.waitFor('window.__ISSUE657__.ctrl.getState().isDirty === false');

    const zeroModelDisk = customModels.readConfig(env.modelsFile);
    assert.equal(zeroModelDisk.providers.length, 1);
    assert.equal(zeroModelDisk.providers[0].id, customProviderId);
    assert.deepEqual(zeroModelDisk.providers[0].models, []);
    assert.equal(zeroModelDisk.providers[0].apiKey, 'sk-survivor-key-657');

    await env.evaluate('window.__ISSUE657__.ctrl.load(true)');
    await env.waitFor(`document.querySelector('[data-provider-tab="${customProviderId}"]')`);
    await env.evaluate(`(() => {
      document.querySelector('[data-provider-tab="${customProviderId}"]').click();
    })()`);

    const btnState = await env.evaluate(`(() => {
      const btn = document.querySelector('#ctx-ext-btn-delete-provider');
      const clearAll = document.querySelector('#ctx-ext-btn-clear-all');
      return {
        hasDeleteBtn: Boolean(btn),
        deleteText: btn?.textContent?.trim() || '',
        clearAllDisabled: Boolean(clearAll?.disabled)
      };
    })()`);
    assert.equal(btnState.hasDeleteBtn, true);
    assert.equal(btnState.deleteText, '删除提供商');
    assert.equal(btnState.clearAllDisabled, true);

    await env.evaluate(`(() => {
      document.querySelector('#ctx-ext-btn-delete-provider').click();
      document.querySelector('#ctx-ext-btn-save').click();
    })()`);
    await env.waitFor(
      'window.__ISSUE657__.ctrl.getState().isDirty === false && document.querySelector("#ctx-ext-btn-save")?.getAttribute("data-apply-state") === "applied"'
    );

    const rawAfter = fs.readFileSync(env.modelsFile, 'utf8');
    assert.equal(rawAfter.includes('sk-survivor-key-657'), false);
    assert.equal(rawAfter.includes('survivor.example.com'), false);
    assert.equal(rawAfter.includes(customProviderId), false);
    assert.deepEqual(customModels.readConfig(env.modelsFile).providers, []);
  }
);

test(
  'Issue657-4: real headless Chromium E2E clearing saved official preset provider OpenAI purges API key and restores clean unsaved preset',
  { timeout: 60000 },
  async (t) => {
    const env = await launchExtModelsBrowser(t);
    await env.evaluate('window.__ISSUE657__.ctrl.load(true)');
    await env.waitFor('document.querySelector("[data-provider-tab=\\"openai\\"]")');

    const beforeSavePreset = await env.evaluate(`(() => {
      document.querySelector('[data-provider-tab="openai"]').click();
      return {
        hasClearBtn: Boolean(document.querySelector('#ctx-ext-btn-clear-provider'))
      };
    })()`);
    assert.equal(beforeSavePreset.hasClearBtn, false);

    await env.evaluate(`(() => {
      const setVal = (sel, val) => {
        const el = document.querySelector(sel);
        el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal('[data-ext-field="api-key"]', 'sk-preset-secret-9999');
      setVal('[data-ext-field="custom-headers"]', 'X-Org-Key: preset-hdr-9999');
      const addModelBtn = Array.from(document.querySelectorAll('.ctx-ext-toolbar button')).find(
        (b) => b.textContent && b.textContent.includes('手动添加模型')
      );
      addModelBtn.click();
      const idInp = document.querySelector('[data-ext-model-input$=":id"]');
      idInp.value = 'gpt-5.4-preset-test';
      idInp.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#ctx-ext-btn-save').click();
    })()`);
    await env.waitFor(
      'window.__ISSUE657__.ctrl.getState().isDirty === false && document.querySelector("#ctx-ext-btn-save")?.getAttribute("data-apply-state") === "applied"'
    );

    const savedDisk = customModels.readConfig(env.modelsFile);
    assert.equal(savedDisk.providers.length, 1);
    assert.equal(savedDisk.providers[0].id, 'official_openai');
    assert.equal(savedDisk.providers[0].apiKey, 'sk-preset-secret-9999');
    assert.equal(savedDisk.providers[0].customHeaders['X-Org-Key'], 'preset-hdr-9999');
    const openaiModelSlot = savedDisk.providers[0].models[0].slot;
    assert.ok(Number.isInteger(openaiModelSlot));

    await env.evaluate('window.__ISSUE657__.ctrl.load(true)');
    await env.waitFor('document.querySelector("[data-provider-tab=\\"claude\\"]")');

    const claudeClearVisible = await env.evaluate(`(() => {
      document.querySelector('[data-provider-tab="claude"]').click();
      return Boolean(document.querySelector('#ctx-ext-btn-clear-provider'));
    })()`);
    assert.equal(claudeClearVisible, false);

    const openaiClearBtnState = await env.evaluate(`(() => {
      document.querySelector('[data-provider-tab="openai"]').click();
      const btn = document.querySelector('#ctx-ext-btn-clear-provider');
      return {
        exists: Boolean(btn),
        action: btn?.getAttribute('data-action') || '',
        text: btn?.textContent?.trim() || '',
        hasDangerClass: Boolean(btn?.classList?.contains('ctx-ext-btn-danger'))
      };
    })()`);
    assert.equal(openaiClearBtnState.exists, true);
    assert.equal(openaiClearBtnState.action, 'clear-saved-provider');
    assert.equal(openaiClearBtnState.text, '清除配置与密钥');
    assert.equal(openaiClearBtnState.hasDangerClass, true);

    await env.evaluate(`(() => {
      document.querySelector('#ctx-ext-btn-clear-provider').click();
    })()`);

    const afterClearClick = await env.evaluate(`(() => {
      return {
        activeKey: window.__ISSUE657__.ctrl.getState().activeProviderKey,
        hasClearBtnAfter: Boolean(document.querySelector('#ctx-ext-btn-clear-provider')),
        apiKeyVal: document.querySelector('[data-ext-field="api-key"]')?.value || '',
        apiKeyPlaceholder: document.querySelector('[data-ext-field="api-key"]')?.placeholder || '',
        headersVal: document.querySelector('[data-ext-field="custom-headers"]')?.value || '',
        modelCards: document.querySelectorAll('.ctx-ext-model-card').length,
        feedbackText: document.querySelector('#ctx-ext-feedback')?.textContent || '',
        applyState: document.querySelector('#ctx-ext-btn-save')?.getAttribute('data-apply-state') || ''
      };
    })()`);
    assert.equal(afterClearClick.activeKey, 'openai');
    assert.equal(afterClearClick.hasClearBtnAfter, false);
    assert.equal(afterClearClick.apiKeyVal, '');
    assert.equal(afterClearClick.apiKeyPlaceholder, '请输入 API 密钥');
    assert.equal(afterClearClick.headersVal, '');
    assert.equal(afterClearClick.modelCards, 0);
    assert.ok(afterClearClick.feedbackText.includes('OpenAI'));
    assert.equal(afterClearClick.applyState, 'dirty');

    await env.evaluate(`(() => {
      document.querySelector('#ctx-ext-btn-save').click();
    })()`);
    await env.waitFor(
      'window.__ISSUE657__.ctrl.getState().isDirty === false && document.querySelector("#ctx-ext-btn-save")?.getAttribute("data-apply-state") === "applied"'
    );

    const rawAfterPurge = fs.readFileSync(env.modelsFile, 'utf8');
    assert.equal(rawAfterPurge.includes('sk-preset-secret-9999'), false);
    assert.equal(rawAfterPurge.includes('preset-hdr-9999'), false);
    assert.equal(rawAfterPurge.includes('official_openai'), false);

    const purgedDisk = customModels.readConfig(env.modelsFile);
    assert.deepEqual(purgedDisk.providers, []);
    assert.ok(purgedDisk.retiredSlots.includes(openaiModelSlot));

    await env.evaluate('window.__ISSUE657__.ctrl.load(true)');
    const afterReloadOpenai = await env.evaluate(`(() => {
      document.querySelector('[data-provider-tab="openai"]').click();
      return {
        hasClearBtn: Boolean(document.querySelector('#ctx-ext-btn-clear-provider')),
        apiKeyPlaceholder: document.querySelector('[data-ext-field="api-key"]')?.placeholder || ''
      };
    })()`);
    assert.equal(afterReloadOpenai.hasClearBtn, false);
    assert.equal(afterReloadOpenai.apiKeyPlaceholder, '请输入 API 密钥');
  }
);
