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
const { findBrowserExecutable, CdpClient } = require(
  path.join(ROOT, 'tests', 'host-settings-browser-fixture.js')
);

const readRepoFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function buildPr596Routes() {
  const w56Src = readRepoFile('tests/meter-w56-trace-requests-collab-collapse.test.js');
  const buildRoutesFn = new Function(
    'require',
    '__dirname',
    w56Src.slice(0, w56Src.indexOf('async function launchW56Browser')) +
      w56Src.slice(
        w56Src.indexOf('  const colorsSubsetScript ='),
        w56Src.indexOf('  const server = http.createServer')
      ) +
      ';return routes;'
  );
  const routes = buildRoutesFn(require, path.join(ROOT, 'tests'));
  routes['/'].body = routes['/'].body
    .replace(
      "const isHostReset = presetName === 'RESET_DARK';",
      "const isHostReset = presetName === 'RESET_DARK' || presetName === 'LIGHT';"
    )
    .replace('(isA || isHostReset)', "(isA || presetName === 'RESET_DARK')")
    .replace(
      'initialRecords: reqRecords,',
      'initialRecords: reqRecords, onReplayRequest:()=>window.rp.open({hydrated:{messages:[{role:"user",text:"hello"}]}}),'
    )
    .replace('const reqCtrl =', 'window.newRows=makeReqRecords;const reqCtrl=window.reqCtrl=');
  routes['/replay-drawer.js'] = {
    contentType: 'application/javascript; charset=utf-8',
    body: readRepoFile('src/renderer/request-replay-drawer.js')
  };
  return routes;
}

const KEY_DEFS = {
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 }
};

async function pressKey(cdp, combo) {
  const shift = combo.startsWith('Shift+');
  const k = shift ? combo.slice(6) : combo;
  const def = KEY_DEFS[k];
  const modifiers = shift ? 8 : 0;
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers, ...def });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, ...def });
}

test(
  'W62-1: Chromium DPR=2 verifies PR #596 controls >= 4.5:1 across 4 polarities, lite mode 0s transitions, focus rings, draft selection retention, and remote scope switching',
  { timeout: 90000 },
  async (t) => {
    const browserInfo = findBrowserExecutable();
    const browserExe = typeof browserInfo === 'string' ? browserInfo : browserInfo?.path;
    if (!browserExe) {
      t.skip('No local Chromium/Edge binary found');
      return;
    }

    const routes = buildPr596Routes();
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
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w62-pr596-ui-'));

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
        const timer = setTimeout(
          () => reject(new Error(`DevTools timeout: ${buf.slice(-300)}`)),
          18000
        );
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
      for (let i = 0; i < 40; i++) {
        const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const target = list.find(
          (x) => x.type === 'page' && String(x.url || '').includes(`127.0.0.1:${port}`)
        );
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

      for (let i = 0; i < 80; i++) {
        if (await cdp.evaluate('Boolean(window.__W56_READY)')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(await cdp.evaluate('Boolean(window.__W56_READY)'), true);

      await cdp.evaluate(`new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = '/replay-drawer.js';
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
      })`);

      const templateJson = JSON.stringify(readRepoFile('src/renderer/template.html'));
      await cdp.evaluate(`(async () => {
        const template = ${templateJson};
        const w = window.__W56;
        w.showSlot('requests');
        window.rt = document.querySelector('[data-ag-requests-table]').shadowRoot;
        window.rp = AGRequestReplayDrawer.createRequestReplayDrawer({
          mountRoot: document.body,
          lang: 'zh-CN',
          listModels: async () => ({
            ok: true,
            models: [{ slug: 'mock', id: 'mock', upstreamId: 'mock', label: 'mock' }]
          })
        });
        const h = document.querySelector('#ag-context-meter');
        window.mr = h.shadowRoot;
        const tmp = document.createElement('template');
        tmp.innerHTML = template;
        const wrap = document.createElement('div');
        wrap.style = 'display:flex;position:fixed;bottom:5px;left:5px;gap:6px;background:var(--ag-unified-bg);padding:8px';
        mr.appendChild(wrap);
        for (const id of ['req-live-search', 'btn-req-live-filters', 'btn-req-live-export-csv', 'req-live-filter-bar']) {
          wrap.appendChild(tmp.content.getElementById(id));
        }
        for (const id of ['req-live-filter-bar', 'req-live-filter-badge']) {
          mr.getElementById(id).style.display = 'flex';
        }
        rt.querySelector('[data-rt-action=toggle-filters]').click();
        const ds = rt.querySelectorAll('.rt-filter-select')[1];
        ds.value = '30d';
        ds.dispatchEvent(new Event('change'));
        await w.waitFrames(3);
        ds.value = 'all';
        ds.dispatchEvent(new Event('change'));
        await w.waitFrames(3);
        await w.expandFirstRequestRow();
        await w.waitFrames(3);

        window.snapshotContrast = () => {
          const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
          const rgb = (s) => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = s;
            ctx.fillRect(0, 0, 1, 1);
            return [...ctx.getImageData(0, 0, 1, 1).data];
          };
          const blend = (a, b) =>
            b.map((v, i) => Math.round((a[i] * a[3]) / 255 + v * (1 - a[3] / 255)));
          const lum = (c) =>
            c
              .slice(0, 3)
              .map((x) => x / 255)
              .reduce(
                (n, k, i) =>
                  n + [0.2126, 0.7152, 0.0722][i] * (k <= 0.04045 ? k / 12.92 : ((k + 0.055) / 1.055) ** 2.4),
                0.05
              );
          const out = {};
          const groups = [
            [
              rt,
              '.rt-search-input,.rt-filter-select,.rt-filter-badge,.rt-ann-head,.rt-ann-lbl,.rt-ann-btn,.rt-ann-chip,.rt-ann-note,.rt-ann-input,[data-rt-ann-save],[data-rt-replay-request],[data-rt-action=export],.rt-export-opt,.rt-search-kbd,.rt-num-wrap,.rt-filter-chip'
            ],
            [
              mr,
              '.req-live-search,.req-live-filter-badge,.req-live-filter-toggle-btn,.req-live-export-btn,.req-live-num-wrap,.req-live-select,.req-live-num-input'
            ],
            [
              document,
              '.ag-replay-title,.ag-replay-panel button,.ag-replay-panel textarea,.ag-replay-panel input,.ag-replay-panel select,.ag-replay-panel label,.ag-replay-panel summary,.ag-replay-panel .ag-replay-hint'
            ]
          ];
          for (const [root, selectors] of groups) {
            for (const sel of selectors.split(',')) {
              const e = root.querySelector(sel);
              if (!e || !e.getClientRects().length) continue;
              const chain = [];
              let el = e;
              while (el) {
                chain.push(el);
                el = el.parentElement || el.getRootNode()?.host;
              }
              let bg = [255, 255, 255];
              for (const anc of chain.reverse()) {
                bg = blend(rgb(getComputedStyle(anc).backgroundColor), bg);
              }
              for (const ph of e.placeholder ? [false, true] : [false]) {
                const cs = getComputedStyle(e, ph ? '::placeholder' : null);
                const c = rgb(cs.color);
                c[3] *= Number(cs.opacity);
                const fg = blend(c, bg);
                const q = lum(fg) / lum(bg);
                out[sel + (ph ? '::placeholder' : '')] = +Math.max(q, 1 / q).toFixed(3);
              }
            }
          }
          return out;
        };

        window.readActiveFocus = () => {
          let n = document.activeElement;
          while (n?.shadowRoot?.activeElement) n = n.shadowRoot.activeElement;
          const cs = n ? getComputedStyle(n) : null;
          return {
            tag: n?.tagName || '',
            id: n?.id || '',
            cls: n?.className || '',
            outlineStyle: cs?.outlineStyle || 'none',
            outlineWidth: cs?.outlineWidth || '0px'
          };
        };
      })()`);

      for (const preset of ['RESET_DARK', 'LIGHT', 'A', 'B']) {
        await cdp.evaluate(
          `(__W56.applyThemePreset(${JSON.stringify(preset)}), rt.querySelector('[data-rt-action=export]').click())`
        );
        await new Promise((r) => setTimeout(r, 200));
        const snap1 = await cdp.evaluate('snapshotContrast()');
        await cdp.evaluate(
          `(rt.querySelector('[data-rt-action=export]').click(), (() => { const el = rt.querySelector('[data-rt-replay-request]'); el.focus(); el.click(); })())`
        );
        await new Promise((r) => setTimeout(r, 120));
        const snap2 = await cdp.evaluate('snapshotContrast()');
        const combined = { ...snap1, ...snap2 };
        assert.ok(
          Object.keys(combined).length >= 30,
          `Expected >= 30 sampled controls in ${preset}`
        );
        const failing = Object.entries(combined).filter(([, ratio]) => ratio < 4.5);
        assert.deepEqual(
          failing,
          [],
          `Contrast violations in preset ${preset}: ${JSON.stringify(failing)}`
        );

        if (preset === 'B') {
          await cdp.evaluate('__W56.setLiteMode(true)');
          await new Promise((r) => setTimeout(r, 160));
          const liteCheck = await cdp.evaluate(`({
            drawerTransition: getComputedStyle(document.querySelector('.ag-replay-panel')).transitionDuration,
            rtBtnTransition: getComputedStyle(rt.querySelector('.rt-btn')).transitionDuration,
            liveExportTransition: getComputedStyle(mr.querySelector('.req-live-export-btn')).transitionDuration,
            animations: document.getAnimations().length
          })`);
          assert.equal(liteCheck.drawerTransition, '0s');
          assert.equal(liteCheck.rtBtnTransition, '0s');
          assert.equal(liteCheck.liveExportTransition, '0s');
          assert.equal(liteCheck.animations, 0);
          await cdp.evaluate('__W56.setLiteMode(false)');
        }

        await pressKey(cdp, 'Escape');
        await new Promise((r) => setTimeout(r, 60));
        const afterEsc = await cdp.evaluate('readActiveFocus()');
        assert.equal(
          afterEsc.cls.includes('rt-btn'),
          true,
          `Escape from replay drawer must return focus to trigger button (${preset})`
        );
      }

      await cdp.evaluate('mr.querySelector("#req-live-search").focus()');
      for (let step = 0; step < 5; step++) {
        await pressKey(cdp, 'Tab');
        const f = await cdp.evaluate('readActiveFocus()');
        assert.notEqual(
          f.outlineStyle,
          'none',
          `Live filter control ${f.id || f.cls} must render a visible focus ring`
        );
      }

      await cdp.evaluate('rt.querySelector("[data-rt-action=export]").focus()');
      await pressKey(cdp, 'Enter');
      await pressKey(cdp, 'ArrowDown');
      const onCsv = await cdp.evaluate('readActiveFocus()');
      assert.equal(onCsv.cls.includes('rt-export-opt'), true);
      assert.notEqual(onCsv.outlineStyle, 'none');
      await pressKey(cdp, 'Escape');
      const backToExport = await cdp.evaluate('readActiveFocus()');
      assert.equal(backToExport.cls.includes('rt-btn'), true);

      const draftCheck = await cdp.evaluate(`(async () => {
        const res = [];
        for (const force of [false, true]) {
          const el = rt.querySelector('.rt-ann-note');
          el.focus();
          el.value = 'draft testing';
          el.setSelectionRange(2, 8, 'backward');
          el.dispatchEvent(new Event('input'));
          reqCtrl.update({ records: newRows(force ? 900 : 850, force ? 24 : 22), force });
          await __W56.waitFrames(3);
          const cur = rt.querySelector('.rt-ann-note');
          res.push({
            value: cur?.value,
            focused: rt.activeElement === cur,
            sel: [cur?.selectionStart, cur?.selectionEnd, cur?.selectionDirection]
          });
        }
        return res;
      })()`);
      assert.deepEqual(draftCheck, [
        { value: 'draft testing', focused: true, sel: [2, 8, 'backward'] },
        { value: 'draft testing', focused: true, sel: [2, 8, 'backward'] }
      ]);

      const remoteCheck = await cdp.evaluate(`(async () => {
        const host = document.createElement('div');
        host.style = 'position:fixed;inset:0;z-index:9999';
        document.body.appendChild(host);
        const queries = [];
        const rows = newRows(520, 22);
        const inst = AGRequestsTable.createRequestsTable(host, {
          window,
          document,
          initialWidth: 1280,
          initialRecords: rows,
          onQueryLedger: async (q) => {
            queries.push(q.accountScopeKey + ':' + q.source);
            return {
              ok: true,
              records: [{ ...rows[0], callId: 'key-' + q.accountScopeKey + '-' + q.source }],
              totalCount: 1
            };
          }
        });
        await __W56.waitFrames(3);
        const readKey = () =>
          host.querySelector('[data-ag-requests-table]').shadowRoot.querySelector('tr.rt-row')?.getAttribute('data-rt-row-key');
        const first = readKey();
        inst.update({ records: newRows(850, 22), accountScope: 'updated', force: true });
        await __W56.waitFrames(3);
        const afterAccount = readKey();
        inst.update({ source: 'cli', accountScope: 'acct_b' });
        await __W56.waitFrames(3);
        const afterCli = readKey();
        inst.destroy();
        host.remove();
        return { first, afterAccount, afterCli, queries };
      })()`);
      assert.equal(remoteCheck.first, 'key-all-all');
      assert.equal(remoteCheck.afterAccount, 'key-updated-all');
      assert.equal(remoteCheck.afterCli, 'key-acct_b-cli');
      assert.deepEqual(remoteCheck.queries, ['all:all', 'updated:all', 'acct_b:cli']);
    } finally {
      try {
        cdp?.close();
      } catch {}
      try {
        proc?.kill();
      } catch {}
      try {
        server.closeAllConnections?.();
      } catch {}
      await new Promise((r) => server.close(r));
      try {
        fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    }
  }
);
