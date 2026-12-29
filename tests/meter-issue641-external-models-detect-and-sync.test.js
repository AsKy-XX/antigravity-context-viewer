'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { once } = require('node:events');

const ROOT = path.resolve(__dirname, '..');
const providerCatalog = require(path.join(ROOT, 'lib', 'provider-catalog.js'));
const customModels = require(path.join(ROOT, 'lib', 'custom-models.js'));
const modelIcons = require(path.join(ROOT, 'lib', 'model-icons.js'));
const meterMain = require(path.join(ROOT, 'lib', 'meter-main.js'));
const extModelsRawSrc = fs.readFileSync(
  path.join(ROOT, 'src', 'renderer', 'external-models-ui.js'),
  'utf8'
);

function createRealConnectedMockDom() {
  const docListeners = new Map();
  let doc = null;

  function matchesSimple(node, sel) {
    if (!node || !sel) return false;
    const trimmed = sel.trim();
    if (!trimmed) return false;
    if (trimmed === '*') return true;
    const parts = trimmed.split(/\s+/);
    if (parts.length > 1) {
      if (!matchesSimple(node, parts[parts.length - 1])) return false;
      let cur = node.parentNode;
      let idx = parts.length - 2;
      while (cur && idx >= 0) {
        if (matchesSimple(cur, parts[idx])) idx -= 1;
        cur = cur.parentNode;
      }
      return idx < 0;
    }
    let rem = trimmed;
    const attrRe = /\[([a-zA-Z0-9_:-]+)(?:="([^"]*)")?\]/g;
    let m;
    while ((m = attrRe.exec(trimmed)) !== null) {
      const actual = node.getAttribute(m[1]);
      if (actual === null) return false;
      if (m[2] !== undefined && actual !== m[2]) return false;
      rem = rem.replace(m[0], '');
    }
    const idM = rem.match(/#([a-zA-Z0-9_-]+)/);
    if (idM) {
      if (node.id !== idM[1]) return false;
      rem = rem.replace(idM[0], '');
    }
    const clsMatches = rem.match(/\.[a-zA-Z0-9_-]+/g) || [];
    for (const cm of clsMatches) {
      if (!node.classList.contains(cm.slice(1))) return false;
      rem = rem.replace(cm, '');
    }
    const tagPart = rem.trim();
    if (tagPart && node.tagName.toLowerCase() !== tagPart.toLowerCase()) return false;
    return true;
  }

  function matchesSelector(node, sel) {
    return String(sel || '')
      .split(',')
      .some((part) => matchesSimple(node, part));
  }

  let body = null;

  function createNode(tagName, owner) {
    const attrs = new Map();
    const classSet = new Set();
    const listeners = new Map();
    let textVal = '';
    const node = {
      tagName: String(tagName || 'div').toUpperCase(),
      ownerDocument: owner || doc,
      parentNode: null,
      parentElement: null,
      children: [],
      style: {},
      dataset: {},
      hidden: false,
      disabled: false,
      checked: false,
      open: false,
      value: '',
      placeholder: '',
      title: '',
      type: '',
      autocomplete: '',
      get isConnected() {
        let cur = node;
        while (cur) {
          if (cur === body) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      get id() {
        return attrs.get('id') || '';
      },
      set id(v) {
        const s = String(v || '');
        if (s) attrs.set('id', s);
        else attrs.delete('id');
      },
      get className() {
        return attrs.get('class') || '';
      },
      set className(v) {
        const s = String(v || '');
        attrs.set('class', s);
        classSet.clear();
        for (const item of s.split(/\s+/).filter(Boolean)) classSet.add(item);
      },
      get attributes() {
        return Array.from(attrs.entries()).map(([name, value]) => ({ name, value }));
      },
      classList: {
        add(...items) {
          for (const item of items) if (item) classSet.add(item);
          attrs.set('class', Array.from(classSet).join(' '));
        },
        remove(...items) {
          for (const item of items) classSet.delete(item);
          attrs.set('class', Array.from(classSet).join(' '));
        },
        toggle(item, force) {
          const on = typeof force === 'boolean' ? force : !classSet.has(item);
          if (on) classSet.add(item);
          else classSet.delete(item);
          attrs.set('class', Array.from(classSet).join(' '));
          return on;
        },
        contains(item) {
          return classSet.has(item);
        }
      },
      get textContent() {
        if (node.children.length > 0) return node.children.map((ch) => ch.textContent).join('');
        return textVal;
      },
      set textContent(v) {
        for (const ch of node.children) {
          ch.parentNode = null;
          ch.parentElement = null;
        }
        node.children = [];
        textVal = String(v ?? '');
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'class') {
          classSet.clear();
          for (const item of val.split(/\s+/).filter(Boolean)) classSet.add(item);
        } else if (key === 'title') {
          node.title = val;
        } else if (key === 'hidden') {
          node.hidden = true;
        }
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      removeAttribute(k) {
        attrs.delete(String(k));
        if (k === 'hidden') node.hidden = false;
      },
      appendChild(ch) {
        if (!ch) return ch;
        if (ch.parentNode) ch.remove();
        ch.parentNode = node;
        ch.parentElement = node;
        node.children.push(ch);
        return ch;
      },
      insertBefore(ch, ref) {
        if (!ch) return ch;
        if (ch.parentNode) ch.remove();
        ch.parentNode = node;
        ch.parentElement = node;
        const idx = ref ? node.children.indexOf(ref) : -1;
        if (idx >= 0) node.children.splice(idx, 0, ch);
        else node.children.push(ch);
        return ch;
      },
      replaceChildren(...items) {
        for (const ch of node.children.slice()) ch.remove();
        textVal = '';
        for (const item of items) {
          if (item) node.appendChild(item);
        }
      },
      remove() {
        if (!node.parentNode) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
        node.parentElement = null;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      matches(sel) {
        return matchesSelector(node, sel);
      },
      closest(sel) {
        let cur = node;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (cur) => {
          for (const ch of cur.children) {
            if (matchesSelector(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) {
        return node.querySelectorAll(sel)[0] || null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatch(type, ev = {}) {
        const eventObj = {
          type,
          target: node,
          currentTarget: node,
          defaultPrevented: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {
            this._stopped = true;
          },
          composedPath() {
            const p = [];
            let cur = node;
            while (cur) {
              p.push(cur);
              cur = cur.parentNode;
            }
            return p;
          },
          ...ev
        };
        let cur = node;
        while (cur) {
          const list = cur._getListeners ? cur._getListeners(type) : [];
          for (const fn of list.slice()) fn({ ...eventObj, currentTarget: cur });
          if (eventObj._stopped) break;
          cur = cur.parentNode;
        }
        return eventObj;
      },
      _getListeners(type) {
        return listeners.get(type) || [];
      },
      click() {
        if (!node.disabled) return node.dispatch('click');
      },
      focus() {
        if (node.ownerDocument) node.ownerDocument.activeElement = node;
      },
      getRootNode() {
        return node.ownerDocument;
      }
    };
    return node;
  }

  doc = {
    activeElement: null,
    defaultView: null,
    createElement(tag) {
      return createNode(tag, doc);
    },
    createElementNS(_ns, tag) {
      return createNode(tag, doc);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
  };
  body = createNode('body', doc);
  doc.body = body;
  const win = {
    document: doc,
    dispatchEvent() {}
  };
  doc.defaultView = win;
  return { doc, win, body };
}

function loadExtModelsControllerInVm(dict = null) {
  const dom = createRealConnectedMockDom();
  const mod = { exports: {} };
  const ctx = {
    module: mod,
    exports: mod.exports,
    window: dom.win,
    document: dom.doc,
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    t: (key, vars) => {
      let out = dict && Object.hasOwn(dict, key) ? dict[key] : key;
      if (vars && typeof vars === 'object') {
        out = String(out).replace(/\{(\w+)\}/g, (_, k) =>
          vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''
        );
      }
      return out;
    },
    URL,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    JSON,
    Promise,
    Error,
    structuredClone: global.structuredClone,
    setTimeout,
    clearTimeout
  };
  vm.createContext(ctx);
  vm.runInContext(extModelsRawSrc, ctx);
  return { ...dom, ...mod.exports };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('Issue641-1: in-flight detect syncs render signature and recovers cleanly when container.replaceChildren() orphans providerHost before resolve or timeout', async () => {
  const env = loadExtModelsControllerInVm({
    'extModels.btn.detect': 'Detect Models',
    'extModels.btn.detecting': 'Detecting…',
    'plan.form.cancel': 'Cancel',
    'diag.net.defDiag': 'Connection dropped or timed out'
  });
  const container = env.doc.createElement('div');
  env.body.appendChild(container);

  const pending = [];
  const ctrl = env.createExternalModelsController({
    getContainer: () => container,
    detectTimeoutMs: 60,
    callCustomModelsApi: (req) => {
      if (req.detect) {
        const d = createDeferred();
        pending.push(d);
        return d.promise;
      }
      return Promise.resolve({
        ok: true,
        config: {
          enabled: true,
          providers: [
            {
              id: 'sensenova_main',
              name: 'SenseNova',
              protocol: 'chat',
              baseUrl: 'https://api.sensenova.cn/v1',
              enabled: true,
              models: []
            }
          ]
        },
        presets: [],
        prices: {}
      });
    }
  });

  await ctrl.load(true);
  const getLiveDetectBtn = () => container.querySelector('.ctx-ext-toolbar [data-detect-loading]');

  const hostBeforeDetect = container.querySelector('.ctx-ext-provider-host');
  assert.ok(hostBeforeDetect);
  const seqBeforeDetect = ctrl.getState().detectRunSeq;
  getLiveDetectBtn().click();
  assert.equal(ctrl.getState().detectLoading, true);
  assert.equal(ctrl.getState().detectRunSeq, seqBeforeDetect + 1);

  const rendersBeforeTick = ctrl.getState().renderCount;
  ctrl.render();
  assert.equal(
    ctrl.getState().lastRenderSkipped,
    true,
    'routine background render() during in-flight detect must skip replacing DOM'
  );
  assert.equal(ctrl.getState().renderCount, rendersBeforeTick);
  assert.equal(container.querySelector('.ctx-ext-provider-host'), hostBeforeDetect);

  ctrl.render({ force: true });
  const hostAfterForce = container.querySelector('.ctx-ext-provider-host');
  assert.notEqual(
    hostAfterForce,
    hostBeforeDetect,
    'forced render creates a new providerHost and orphans the old subtree'
  );
  assert.equal(hostBeforeDetect.isConnected, false);
  assert.equal(container.contains(hostBeforeDetect), false);
  assert.equal(getLiveDetectBtn().getAttribute('data-detect-loading'), 'true');
  assert.match(getLiveDetectBtn().textContent, /Detecting/);

  pending[0].resolve({
    ok: true,
    entries: [
      {
        model: {
          id: 'sensenova-6.9-flash',
          label: 'SenseNova 6.9 Flash',
          context: 1000000,
          output: 393216,
          vision: true,
          levels: ['none', 'low', 'medium', 'high', 'max'],
          effort: 'high'
        }
      }
    ]
  });
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(ctrl.getState().detectLoading, false);
  assert.equal(
    getLiveDetectBtn().getAttribute('data-detect-loading'),
    'false',
    'live detect button must exit loading state after orphan DOM race'
  );
  assert.equal(getLiveDetectBtn().getAttribute('data-action'), 'detect-models');
  assert.equal(
    container.querySelectorAll('.ctx-ext-detect-item').length,
    1,
    'live DOM must show detected model list after orphan fallback render'
  );

  getLiveDetectBtn().click();
  assert.equal(ctrl.getState().detectLoading, true);
  const seqBeforeTimeout = ctrl.getState().detectRunSeq;
  ctrl.render({ force: true });
  assert.equal(getLiveDetectBtn().getAttribute('data-detect-loading'), 'true');

  await new Promise((r) => setTimeout(r, 95));
  assert.equal(ctrl.getState().detectLoading, false);
  assert.ok(ctrl.getState().detectRunSeq > seqBeforeTimeout, 'timeout must increment detectRunSeq');
  assert.equal(
    getLiveDetectBtn().getAttribute('data-detect-loading'),
    'false',
    'live detect button must exit loading state after timeout on orphaned subtree'
  );
  const errEl = container.querySelector('.ctx-ext-detect-box .ctx-ext-feedback.is-error');
  assert.ok(errEl, 'live DOM must display timeout error box');
  assert.match(errEl.textContent, /timed out/i);

  pending[1].resolve({
    ok: true,
    entries: [{ model: { id: 'late-stale-model', label: 'Late Stale' } }]
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    container.querySelectorAll('.ctx-ext-detect-item').length,
    0,
    'late response after timeout must be discarded'
  );

  getLiveDetectBtn().click();
  ctrl.render({ force: true });
  assert.equal(getLiveDetectBtn().getAttribute('data-action'), 'cancel-detect');
  getLiveDetectBtn().click();
  assert.equal(ctrl.getState().detectLoading, false);
  assert.equal(getLiveDetectBtn().getAttribute('data-action'), 'detect-models');
  pending[2].resolve({
    ok: true,
    entries: [{ model: { id: 'canceled-after-orphan', label: 'Canceled' } }]
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(container.querySelectorAll('.ctx-ext-detect-item').length, 0);

  ctrl.destroy();
});

test('Issue641-2: provider-catalog parses max_output_length, filters non-text output_modalities, infers SenseNova thinking levels, and preserves conventional models', async (t) => {
  const snEntry = providerCatalog.derive({
    id: 'sensenova-6.9-flash',
    context_length: 1000000,
    max_output_length: 393216,
    input_modalities: ['text', 'image'],
    output_modalities: ['text']
  });
  assert.ok(snEntry);
  assert.equal(snEntry.model.context, 1000000);
  assert.equal(snEntry.model.output, 393216);
  assert.equal(snEntry.model.vision, true);
  assert.deepEqual(snEntry.model.levels, ['none', 'low', 'medium', 'high', 'max']);
  assert.equal(snEntry.model.effort, 'high');

  const topProviderOut = providerCatalog.derive({
    id: 'sensenova/SenseNova-7.0-Pro',
    context_length: 512000,
    top_provider: { max_output_length: 131072 },
    output_modalities: ['TEXT', 'image']
  });
  assert.ok(topProviderOut);
  assert.equal(topProviderOut.model.output, 131072);
  assert.deepEqual(topProviderOut.model.levels, ['none', 'low', 'medium', 'high', 'max']);
  assert.equal(topProviderOut.model.effort, 'high');

  assert.deepEqual(providerCatalog.inferDefaultThinkingLevels('sensenova-6.9-flash'), {
    levels: ['none', 'low', 'medium', 'high', 'max'],
    effort: 'high'
  });
  assert.deepEqual(providerCatalog.inferDefaultThinkingLevels('sensenova_6-pro'), {
    levels: ['none', 'low', 'medium', 'high', 'max'],
    effort: 'high'
  });

  assert.equal(
    providerCatalog.derive({ id: 'sensenova-img-1', output_modalities: ['image'] }),
    undefined
  );
  assert.equal(
    providerCatalog.derive({ id: 'sensenova-json-ocr', output_modalities: ['json'] }),
    undefined
  );
  assert.equal(
    providerCatalog.derive({ id: 'sensenova-tts', output_modalities: ['audio'] }),
    undefined
  );
  assert.equal(
    providerCatalog.derive({ id: 'sensenova-vid', output_modalities: ['video'] }),
    undefined
  );
  assert.equal(
    providerCatalog.derive({
      id: 'sensenova-emb',
      architecture: { output_modalities: ['embedding'] }
    }),
    undefined
  );

  const conventional = providerCatalog.derive({
    id: 'deepseek-chat',
    context_length: 128000,
    max_output_tokens: 8192
  });
  assert.ok(conventional);
  assert.equal(conventional.model.context, 128000);
  assert.equal(conventional.model.output, 8192);

  const emptyModalities = providerCatalog.derive({
    id: 'custom-empty-mod',
    context_length: 64000,
    max_output_tokens: 4096,
    output_modalities: []
  });
  assert.ok(emptyModalities);
  assert.equal(emptyModalities.model.output, 4096);

  const stringEntry = providerCatalog.derive('gpt-5.4');
  assert.ok(stringEntry);
  assert.equal(stringEntry.model.id, 'gpt-5.4');

  const srv = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            {
              id: 'sensenova-6.9-flash',
              context_length: 1000000,
              max_output_length: 393216,
              input_modalities: ['text', 'image'],
              output_modalities: ['text']
            },
            { id: 'sensenova-image-v2', output_modalities: ['image'] },
            { id: 'sensenova-structured-json', output_modalities: ['json'] }
          ]
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => srv.close());

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-issue641-cat-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const cfgPath = path.join(tmpDir, 'models.json');

  const detected = await providerCatalog.detect(
    {
      id: 'sensenova_local',
      protocol: 'chat',
      baseUrl: `http://127.0.0.1:${srv.address().port}/v1`,
      apiKey: 'sk-test-local'
    },
    cfgPath
  );
  assert.equal(detected.length, 1, 'detect() must skip non-text output models');
  assert.equal(detected[0].model.id, 'sensenova-6.9-flash');
  assert.equal(detected[0].model.output, 393216);
  assert.deepEqual(detected[0].model.levels, ['none', 'low', 'medium', 'high', 'max']);

  const brandMeta = customModels.extractCustomModelBrandMeta({
    enabled: true,
    providers: [
      {
        id: 'sn',
        protocol: 'chat',
        baseUrl: 'https://token.sensenova.cn/v1',
        enabled: true,
        models: [{ slot: 1620, id: 'sensenova-6.9-flash', enabled: true }]
      }
    ]
  });
  assert.equal(brandMeta[0]?.supportsEffort, true);
});

test('Issue641-3: non-destructive Sync Existing Metadata updates context/output/vision and missing levels while preserving label, effort, enabled, pricing, and existing levels', async () => {
  const env = loadExtModelsControllerInVm({
    'extModels.detect.syncExisting': 'Sync Existing Metadata',
    'extModels.detect.syncedCount': 'Synced {count} existing model(s)',
    'extModels.detect.alreadyUpToDate': 'Existing models are already up to date'
  });
  const container = env.doc.createElement('div');
  env.body.appendChild(container);
  let savedPayload = null;

  const ctrl = env.createExternalModelsController({
    getContainer: () => container,
    callCustomModelsApi: async (req) => {
      if (req.detect) {
        return {
          ok: true,
          entries: [
            {
              model: {
                id: 'sensenova-6.9-flash',
                label: 'SenseNova 6.9 Flash Upstream',
                context: 1000000,
                output: 393216,
                vision: true,
                levels: ['none', 'low', 'medium', 'high', 'max'],
                effort: 'high'
              }
            },
            {
              model: {
                id: 'sensenova-6.9-pro',
                label: 'SenseNova 6.9 Pro Upstream',
                context: 512000,
                output: 131072,
                vision: false,
                levels: ['none', 'low', 'medium', 'high', 'max'],
                effort: 'high'
              }
            },
            {
              model: {
                id: 'sensenova-new-unadded',
                label: 'SenseNova New',
                context: 256000,
                output: 32768,
                vision: true
              }
            }
          ]
        };
      }
      if (req.save) {
        savedPayload = structuredClone(req.save);
        return {
          ok: true,
          config: {
            enabled: req.save.enabled,
            subagentRouting: req.save.subagentRouting,
            providers: req.save.providers
          },
          presets: [],
          prices: {},
          lsAttached: true,
          needsLsRestart: false
        };
      }
      return {
        ok: true,
        config: {
          enabled: true,
          providers: [
            {
              id: 'sensenova_main',
              name: 'SenseNova',
              protocol: 'chat',
              baseUrl: 'https://token.sensenova.cn/v1',
              enabled: true,
              models: [
                {
                  slot: 1625,
                  id: 'sensenova-6.9-flash',
                  label: 'My Custom Flash Label',
                  context: 128000,
                  output: 8192,
                  vision: false,
                  effort: 'medium',
                  enabled: false,
                  pricing: { input: 0.4, output: 1.6 }
                },
                {
                  slot: 1626,
                  id: 'sensenova-6.9-pro',
                  label: 'My Pro Alias',
                  context: 128000,
                  output: 8192,
                  vision: true,
                  effort: 'low',
                  levels: ['low', 'high'],
                  enabled: true
                }
              ]
            }
          ]
        },
        presets: [],
        prices: {}
      };
    }
  });

  await ctrl.load(true);
  container.querySelector('.ctx-ext-toolbar [data-action="detect-models"]').click();
  await new Promise((r) => setTimeout(r, 20));

  const syncBtn = container.querySelector('[data-action="sync-existing-metadata"]');
  assert.ok(
    syncBtn,
    'Sync Existing Metadata button must appear when detected models match already-added models'
  );
  assert.equal(ctrl.getState().isDirty, false);

  syncBtn.click();
  assert.equal(ctrl.getState().isDirty, true);
  const statusEl = container.querySelector('[data-detect-sync-status="true"]');
  assert.ok(statusEl && !statusEl.hidden);
  assert.equal(statusEl.textContent, 'Synced 2 existing model(s)');

  await ctrl.save();
  assert.ok(savedPayload);
  const savedModels = savedPayload.providers[0].models;
  const flash = savedModels.find((m) => m.id === 'sensenova-6.9-flash');
  assert.equal(flash.context, 1000000);
  assert.equal(flash.output, 393216);
  assert.equal(flash.vision, true);
  assert.deepEqual(flash.levels, ['none', 'low', 'medium', 'high', 'max']);
  assert.equal(flash.effort, 'medium', 'configured effort must not be overwritten');
  assert.equal(flash.enabled, false, 'configured enabled flag must not be overwritten');
  assert.equal(flash.label, 'My Custom Flash Label', 'custom label must not be overwritten');
  assert.deepEqual(flash.pricing, { input: 0.4, output: 1.6 });

  const pro = savedModels.find((m) => m.id === 'sensenova-6.9-pro');
  assert.equal(pro.context, 512000);
  assert.equal(pro.output, 131072);
  assert.equal(pro.vision, false);
  assert.deepEqual(
    pro.levels,
    ['low', 'high'],
    'existing configured levels must not be overwritten'
  );
  assert.equal(pro.effort, 'low', 'configured effort must not be overwritten');
  assert.equal(pro.label, 'My Pro Alias');
  assert.equal(pro.enabled, true);

  container.querySelector('.ctx-ext-toolbar [data-action="detect-models"]').click();
  await new Promise((r) => setTimeout(r, 20));
  const syncBtnAgain = container.querySelector('[data-action="sync-existing-metadata"]');
  syncBtnAgain.click();
  const statusAgain = container.querySelector('[data-detect-sync-status="true"]');
  assert.equal(statusAgain.textContent, 'Existing models are already up to date');
  assert.equal(ctrl.getState().isDirty, false);

  ctrl.destroy();
});

test('Issue161-1: model-icons dispatches cv:ensure-custom-models-bound even without refresh button, triggers onEnsureHydrated on cold menu open, and resets cvAutoRefreshed once custom rows appear', async () => {
  const createMiniDom = () => {
    const createNode = (tagName, nodeType = 1, textVal = '') => {
      const attrs = new Map();
      const classes = new Set();
      const listeners = new Map();
      const node = {
        tagName: nodeType === 1 ? String(tagName || 'div') : undefined,
        nodeName: nodeType === 1 ? String(tagName || 'div') : '#text',
        nodeType,
        children: [],
        childNodes: [],
        parentElement: null,
        parentNode: null,
        dataset: {},
        style: { cssText: '' },
        disabled: false,
        _text: nodeType === 3 ? String(textVal || '') : '',
        get id() {
          return attrs.get('id') || '';
        },
        set id(v) {
          node.setAttribute('id', v);
        },
        get className() {
          return Array.from(classes).join(' ');
        },
        set className(v) {
          classes.clear();
          String(v || '')
            .split(/\s+/)
            .filter(Boolean)
            .forEach((c) => classes.add(c));
          attrs.set('class', Array.from(classes).join(' '));
        },
        classList: {
          add(...cs) {
            cs.forEach((c) => classes.add(c));
          },
          remove(...cs) {
            cs.forEach((c) => classes.delete(c));
          },
          contains(c) {
            return classes.has(c);
          }
        },
        get attributes() {
          return Array.from(attrs.entries()).map(([name, value]) => ({
            name,
            value,
            namespaceURI: null
          }));
        },
        setAttribute(k, v) {
          attrs.set(String(k), String(v));
          if (k === 'class') {
            classes.clear();
            String(v)
              .split(/\s+/)
              .filter(Boolean)
              .forEach((c) => classes.add(c));
          }
          if (String(k).startsWith('data-')) {
            const camel = String(k)
              .slice(5)
              .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            node.dataset[camel] = String(v);
          }
        },
        getAttribute(k) {
          return attrs.has(String(k)) ? attrs.get(String(k)) : null;
        },
        hasAttribute(k) {
          return attrs.has(String(k));
        },
        removeAttribute(k) {
          attrs.delete(String(k));
        },
        get textContent() {
          if (node.nodeType === 3) return node._text;
          if (node.childNodes.length === 0) return node._text;
          return node.childNodes.map((c) => c.textContent || '').join('');
        },
        set textContent(v) {
          node._text = String(v ?? '');
          if (node.nodeType === 1) {
            node.children = [];
            node.childNodes = [];
          }
        },
        get firstChild() {
          return node.childNodes[0] || null;
        },
        get lastElementChild() {
          return node.children[node.children.length - 1] || null;
        },
        get previousElementSibling() {
          if (!node.parentElement) return null;
          const idx = node.parentElement.children.indexOf(node);
          return idx > 0 ? node.parentElement.children[idx - 1] : null;
        },
        get nextElementSibling() {
          if (!node.parentElement) return null;
          const idx = node.parentElement.children.indexOf(node);
          return idx >= 0 && idx + 1 < node.parentElement.children.length
            ? node.parentElement.children[idx + 1]
            : null;
        },
        get isConnected() {
          let cur = node;
          while (cur.parentElement) cur = cur.parentElement;
          return Boolean(
            cur.tagName && ['html', 'body', 'head'].includes(cur.tagName.toLowerCase())
          );
        },
        appendChild(ch) {
          if (!ch) return ch;
          if (ch.parentElement) ch.remove();
          ch.parentElement = node;
          ch.parentNode = node;
          node.childNodes.push(ch);
          if (ch.nodeType === 1) node.children.push(ch);
          return ch;
        },
        append(...items) {
          for (const it of items) node.appendChild(it);
        },
        prepend(ch) {
          if (!ch) return;
          if (ch.parentElement) ch.remove();
          ch.parentElement = node;
          ch.parentNode = node;
          node.childNodes.unshift(ch);
          if (ch.nodeType === 1) node.children.unshift(ch);
        },
        before(newNode) {
          if (!node.parentElement || !newNode) return;
          const p = node.parentElement;
          if (newNode.parentElement) newNode.remove();
          newNode.parentElement = p;
          newNode.parentNode = p;
          const ci = p.childNodes.indexOf(node);
          p.childNodes.splice(ci >= 0 ? ci : p.childNodes.length, 0, newNode);
          if (newNode.nodeType === 1) {
            const ei = p.children.indexOf(node);
            p.children.splice(ei >= 0 ? ei : p.children.length, 0, newNode);
          }
        },
        after(newNode) {
          if (!node.parentElement || !newNode) return;
          const p = node.parentElement;
          if (newNode.parentElement) newNode.remove();
          newNode.parentElement = p;
          newNode.parentNode = p;
          const ci = p.childNodes.indexOf(node);
          p.childNodes.splice(ci >= 0 ? ci + 1 : p.childNodes.length, 0, newNode);
          if (newNode.nodeType === 1) {
            const ei = p.children.indexOf(node);
            p.children.splice(ei >= 0 ? ei + 1 : p.children.length, 0, newNode);
          }
        },
        remove() {
          const p = node.parentElement;
          if (!p) return;
          const ci = p.childNodes.indexOf(node);
          if (ci >= 0) p.childNodes.splice(ci, 1);
          const ei = p.children.indexOf(node);
          if (ei >= 0) p.children.splice(ei, 1);
          node.parentElement = null;
          node.parentNode = null;
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        matches(sel) {
          return String(sel || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .some((part) => {
              if (node.nodeType !== 1) return false;
              let rest = part;
              if (rest.includes(':not(')) {
                const negs = [];
                rest = rest.replace(/:not\(([^)]+)\)/g, (_, inner) => {
                  negs.push(inner);
                  return '';
                });
                for (const n of negs) if (node.matches(n)) return false;
              }
              if (rest.endsWith(':empty')) {
                if (node.children.length > 0 || node.textContent.length > 0) return false;
                rest = rest.slice(0, -6);
              }
              const tagM = rest.match(/^([a-zA-Z0-9_-]+)/);
              if (tagM) {
                if (node.tagName.toLowerCase() !== tagM[1].toLowerCase()) return false;
                rest = rest.slice(tagM[1].length);
              }
              const idRe = /#([a-zA-Z0-9_-]+)/g;
              let m;
              while ((m = idRe.exec(rest)) !== null) if (node.id !== m[1]) return false;
              rest = rest.replace(idRe, '');
              const clsRe = /\.([a-zA-Z0-9_-]+)/g;
              while ((m = clsRe.exec(rest)) !== null)
                if (!node.classList.contains(m[1])) return false;
              rest = rest.replace(clsRe, '');
              const attrRe = /\[([^\]=]+)(?:="([^"]*)")?\]/g;
              while ((m = attrRe.exec(rest)) !== null) {
                const val = node.getAttribute(m[1]);
                if (m[2] !== undefined ? val !== m[2] : val === null) return false;
              }
              return true;
            });
        },
        closest(sel) {
          let cur = node;
          while (cur && cur.nodeType === 1) {
            if (cur.matches(sel)) return cur;
            cur = cur.parentElement;
          }
          return null;
        },
        querySelectorAll(sel) {
          const out = [];
          const walk = (n) => {
            for (const ch of n.children) {
              if (ch.matches(sel)) out.push(ch);
              walk(ch);
            }
          };
          walk(node);
          return out;
        },
        querySelector(sel) {
          return node.querySelectorAll(sel)[0] || null;
        },
        cloneDeep() {
          const cl = createNode(node.tagName, node.nodeType, node._text);
          for (const [k, v] of attrs.entries()) cl.setAttribute(k, v);
          for (const ch of node.childNodes) cl.appendChild(ch.cloneDeep());
          return cl;
        }
      };
      return node;
    };

    const documentElement = createNode('html', 1);
    const head = createNode('head', 1);
    const body = createNode('body', 1);
    documentElement.appendChild(head);
    documentElement.appendChild(body);
    const doc = {
      documentElement,
      head,
      body,
      createElement: (tag) => createNode(tag, 1),
      createElementNS: (_ns, tag) => createNode(tag, 1),
      createTextNode: (txt) => createNode('#text', 3, txt),
      importNode: (n) => n.cloneDeep(),
      getElementById: (id) => documentElement.querySelector(`[id="${id}"]`),
      querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
      querySelector: (sel) => documentElement.querySelector(sel),
      dispatchEvent() {}
    };
    const dispatched = [];
    const winListeners = new Map();
    const win = {
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = winListeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatchEvent(ev) {
        dispatched.push(ev.type);
        for (const fn of winListeners.get(ev.type) || []) fn(ev);
      }
    };
    class DOMParser {
      parseFromString() {
        const sym = createNode('symbol', 1);
        sym.setAttribute('id', 'cv-logo-deepseek');
        return { getElementById: () => sym };
      }
    }
    class MutationObserver {
      observe() {}
      disconnect() {}
    }
    class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    }
    const ctx = vm.createContext({
      document: doc,
      window: win,
      DOMParser,
      MutationObserver,
      CustomEvent,
      setTimeout,
      clearTimeout,
      Date
    });
    return { ctx, doc, win, body, createNode, dispatched };
  };

  const env = createMiniDom();
  const panel = env.createNode('div');
  panel.setAttribute('data-testid', 'model-selector-panel');
  const nativeRow = env.createNode('div');
  nativeRow.setAttribute('data-testid', 'model-selector-item');
  const nativeLbl = env.createNode('span');
  nativeLbl.setAttribute('data-testid', 'model-selector-row-label-text');
  nativeLbl.textContent = 'Gemini Pro';
  nativeRow.appendChild(nativeLbl);
  panel.appendChild(nativeRow);
  env.body.appendChild(panel);

  let hydrateCalls = 0;
  env.ctx.__sprite = modelIcons.MODEL_ICON_SPRITE;
  env.ctx.__labels = [];
  env.ctx.__opts = {
    onEnsureHydrated: () => {
      hydrateCalls += 1;
    }
  };
  const handle = vm.runInContext(
    `(${modelIcons.installModelIcons.toString()})(__sprite, () => __labels, __opts)`,
    env.ctx
  );

  assert.equal(
    hydrateCalls,
    1,
    'opening model picker before async hydration must trigger onEnsureHydrated'
  );
  assert.equal(env.dispatched.includes('cv:ensure-custom-models-bound'), false);

  env.ctx.__labels = [
    { label: 'DeepSeek-V4.1-Flash 1214', id: 'deepseek-flash', brand: 'deepseek', slot: 10 }
  ];
  env.win.dispatchEvent({ type: 'cv:models-updated', detail: env.ctx.__labels });

  assert.equal(
    env.dispatched.filter((e) => e === 'cv:ensure-custom-models-bound').length,
    1,
    'missing external models must dispatch cv:ensure-custom-models-bound even when no refresh button exists in popover'
  );
  assert.equal(panel.dataset.cvAutoRefreshed, '1');

  const dsRow = env.createNode('div');
  dsRow.setAttribute('data-testid', 'model-selector-item');
  const dsLbl = env.createNode('span');
  dsLbl.setAttribute('data-testid', 'model-selector-row-label-text');
  dsLbl.textContent = 'DeepSeek-V4.1-Flash 1214';
  dsRow.appendChild(dsLbl);
  panel.appendChild(dsRow);
  handle.repaint();
  assert.equal(
    panel.dataset.cvAutoRefreshed,
    undefined,
    'once custom model appears, cvAutoRefreshed resets for future portal reuse'
  );

  handle.dispose();
});

test('Issue161-2: meter-main handles ensureBound action and rebinds LS after restart when only customModelsEnabled is true', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-issue161-bind-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const cfgFile = path.join(tmpDir, 'context-viewer-models.json');

  customModels.saveConfig(
    {
      enabled: true,
      providers: [
        {
          id: 'official_deepseek',
          name: 'DeepSeek',
          preset: 'deepseek',
          protocol: 'chat',
          baseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'sk-test-issue161',
          enabled: true,
          models: [
            {
              slot: 1630,
              id: 'deepseek-flash',
              label: 'DeepSeek-V4.1-Flash 1214',
              effort: 'high',
              levels: ['none', 'low', 'high', 'max'],
              enabled: true
            }
          ]
        }
      ]
    },
    cfgFile
  );

  const boundRes = await meterMain.handleCustomModelsAction(
    { ensureBound: true },
    { customModelsFile: cfgFile }
  );
  t.after(async () => {
    try {
      await require(path.join(ROOT, 'lib', 'cloudcode-proxy.js'))
        .getSharedCloudCodeProxy()
        .stop({ restoreUpstream: false });
    } catch {}
  });
  assert.equal(boundRes.ok, true);
  assert.equal(boundRes.modelsEnabled, true);
  assert.ok(
    Array.isArray(boundRes.brandMeta) && boundRes.brandMeta.some((m) => m.id === 'deepseek-flash')
  );

  let customOnlyRebindCalls = 0;
  meterMain.resetLsWatchdogStateForTest();
  let curPid = 8101;
  const restartRes = await meterMain.restartCurrentHostLanguageServer({
    restartCooldownMs: 0,
    lsReadyTimeoutMs: 1000,
    lsReadyPollMs: 20,
    verifyRpcReady: false,
    languageServerModule: {
      getLsProcess: () => ({ pid: curPid, exitCode: null, signalCode: null }),
      getLsPort: () => 52345,
      setIntentionalTermination: () => {}
    },
    _terminateHostProc: async () => {
      curPid = 8102;
    },
    cloudCodeProxy: {
      getStatus: () => ({ enabled: false, customModelsEnabled: true }),
      ensureLanguageServerBound: async () => {
        customOnlyRebindCalls += 1;
      }
    }
  });
  assert.equal(restartRes.ok, true);
  assert.equal(
    customOnlyRebindCalls,
    1,
    'LS restart must rebind proxy when customModelsEnabled is true even if context override proxy is off'
  );
  meterMain.resetLsWatchdogStateForTest();

  const rendererMainSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'main.js'), 'utf8');
  assert.ok(rendererMainSrc.includes("addEventListener('cv:ensure-custom-models-bound'"));
  assert.ok(rendererMainSrc.includes("removeEventListener('cv:ensure-custom-models-bound'"));
  assert.ok(rendererMainSrc.includes('hostReduxMissingExpectedCustomModels'));
  assert.ok(rendererMainSrc.includes('ensureCustomModelsBoundAndRefreshHost'));
  assert.ok(rendererMainSrc.includes('onEnsureHydrated'));
});

test('Issue641-4: zero ordinary JS comments across all modified source files and this regression test', () => {
  const w56Src = fs.readFileSync(
    path.join(ROOT, 'tests', 'meter-w56-trace-requests-collab-collapse.test.js'),
    'utf8'
  );
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();

  const targets = [
    'lib/provider-catalog.js',
    'lib/custom-models.js',
    'lib/model-icons.js',
    'lib/live-host.js',
    'src/renderer/external-models-ui.js',
    'tests/meter-issue641-external-models-detect-and-sync.test.js'
  ];
  for (const rel of targets) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const hits = scanFn(code);
    assert.deepEqual(
      hits,
      [],
      `Unexpected ordinary comments in ${rel}: ${JSON.stringify(hits.slice(0, 5))}`
    );
  }
});
