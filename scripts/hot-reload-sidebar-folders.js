'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

function readCdpPort() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const dtpPath =
    process.platform === 'win32'
      ? path.join(appData, 'Antigravity', 'DevToolsActivePort')
      : process.platform === 'darwin'
        ? path.join(
            os.homedir(),
            'Library',
            'Application Support',
            'Antigravity',
            'DevToolsActivePort'
          )
        : path.join(
            process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
            'Antigravity',
            'DevToolsActivePort'
          );
  const lines = fs.readFileSync(dtpPath, 'utf8').trim().split(/\r?\n/);
  const port = Number(lines[0]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid DevToolsActivePort value in ${dtpPath}`);
  }
  return port;
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = '';
        res.on('data', (c) => {
          body += c;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
      })
      .on('error', reject);
  });
}

function evalInPage(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      reject(new Error('CDP eval timed out'));
    }, 8000);
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true }
        })
      );
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.result?.exceptionDetails) {
        reject(
          new Error(
            msg.result.exceptionDetails.exception?.description ||
              msg.result.exceptionDetails.text ||
              'Eval exception'
          )
        );
        return;
      }
      resolve(msg.result?.result?.value);
    };
    ws.onerror = (err) => {
      clearTimeout(timer);
      reject(new Error(err?.message || 'CDP WebSocket error'));
    };
  });
}

async function main() {
  const startedAt = Date.now();
  const srcPath = path.resolve(__dirname, '..', 'src', 'renderer', 'sidebar-folders.js');
  const sfCode = fs.readFileSync(srcPath, 'utf8');
  const port = readCdpPort();
  const pages = await getJson(`http://127.0.0.1:${port}/json/list`);
  const targets = pages.filter(
    (p) =>
      p.type === 'page' &&
      /^https?:\/\/127\.0\.0\.1:/i.test(String(p.url || '')) &&
      p.webSocketDebuggerUrl
  );
  if (targets.length === 0) {
    throw new Error(`No Antigravity renderer window found on CDP port ${port}`);
  }

  const expr = `(() => {
    try { window.__agSidebarFoldersCtrl?.dispose?.(); } catch {}
    document.querySelectorAll('#ag-sidebar-folders-styles, [data-testid="ag-sidebar-folders-section"], [data-testid="ag-sidebar-folders-menu"], [data-testid="ag-sidebar-folders-dialog"]').forEach(n => { try { n.remove(); } catch {} });
    ${sfCode}
    const savedOpts = window.__agSidebarFoldersOptions || null;
    const opts = savedOpts ? { ...savedOpts } : {
      document,
      window,
      getTheme: () => {
        const dt = document.documentElement.getAttribute('data-theme') || document.body?.getAttribute('data-theme');
        if (dt === 'light' || dt === 'dark') return dt;
        return document.documentElement.classList.contains('light') ? 'light' : 'dark';
      },
      getLang: () => (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en',
      enabled: true,
      getCurrentSessionId: () => {
        const m = String(location.pathname || '').match(/\\/c\\/([^/?#]+)/i);
        return m ? decodeURIComponent(m[1]) : '';
      },
      invokeAction: async (payload = {}) => {
        if (window.contextMeterAPI && typeof window.contextMeterAPI.sidebarFoldersAction === 'function') {
          return await window.contextMeterAPI.sidebarFoldersAction(payload);
        }
        if (globalThis.__AGContextMeterHostTransport && typeof globalThis.__AGContextMeterHostTransport.invoke === 'function') {
          return await globalThis.__AGContextMeterHostTransport.invoke('/sidebar-folders-action', payload);
        }
        return { ok: false, error: 'backend_unavailable' };
      },
      onOpenRehome: (sid, _title, rehomeOpts) => {
        if (window.__agSessionRehomeCtrl && typeof window.__agSessionRehomeCtrl.openRehomeModal === 'function') {
          return window.__agSessionRehomeCtrl.openRehomeModal(sid, rehomeOpts || {});
        }
        return null;
      }
    };
    window.__agSidebarFoldersOptions = opts;
    const ctrl = window.AGSidebarFolders.createSidebarFoldersController(opts);
    if (typeof window.__agSetSidebarFoldersCtrl === 'function') {
      window.__agSetSidebarFoldersCtrl(ctrl);
    } else {
      window.__agSidebarFoldersCtrl = ctrl;
    }
    ctrl.mount();
    const st = ctrl.getState();
    const root = document.querySelector('[data-testid="ag-sidebar-folders-section"]');
    return {
      ok: true,
      mounted: st.mounted,
      hasRoot: Boolean(root),
      nativeDraggableBound: document.querySelectorAll('[data-testid="conversation-row-sidebar"][draggable="true"]').length,
      url: location.pathname
    };
  })()`;

  const results = [];
  for (const t of targets) {
    const r = await evalInPage(t.webSocketDebuggerUrl, expr);
    results.push({ id: t.id, title: t.title, result: r });
  }
  console.log(
    JSON.stringify({ ok: true, cdpPort: port, elapsedMs: Date.now() - startedAt, results }, null, 2)
  );
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  process.exit(1);
});
