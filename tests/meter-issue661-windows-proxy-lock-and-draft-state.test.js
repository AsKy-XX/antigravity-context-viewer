'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const ROOT_DIR = path.resolve(__dirname, '..');
const { install } = require('../lib/install');
const { loadAsarEngine } = require('../lib/asar-engine');
const {
  PROJECT_VERSION,
  inspectDiskModules,
  loadModulesConfig,
  saveModulesConfig
} = require('../lib/modules-config');
const {
  readValidPendingAsarUpdate,
  clearPendingAsarUpdate,
  stagePendingAsarUpdate
} = require('../lib/meter-collector');
const meterMain = require('../lib/meter-main');
const { buildRenderer } = require('../scripts/build-renderer');
const { validateAllLocales } = require('../scripts/check-locales');
const { auditUiThemeTokens } = require('../scripts/check-ui-theme-tokens');
const {
  findBrowserExecutable,
  CdpClient,
  createHostFixtureHtml,
  waitForPageReady
} = require('./host-settings-browser-fixture');

const asar = loadAsarEngine();

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
}

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
    } catch {}
  });
  return dir;
}

async function createMockHostAsar(baseDir, hostVersion = '2.42.0') {
  const srcDir = path.join(baseDir, `mock-host-src-${hostVersion}-${Date.now()}`);
  fs.mkdirSync(path.join(srcDir, 'dist'), { recursive: true });
  fs.writeFileSync(
    path.join(srcDir, 'package.json'),
    JSON.stringify({ name: 'antigravity', version: hostVersion, main: 'dist/main.js' }, null, 2)
  );
  fs.writeFileSync(
    path.join(srcDir, 'dist', 'utils.js'),
    [
      '"use strict";',
      'function setupNodeWrapper(env) {',
      '}',
      'function createWindow(url, storageManager, options) {',
      '  void win.loadURL(url);',
      '}'
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(srcDir, 'dist', 'preload.js'),
    'const electron_1 = require("electron");\n',
    'utf8'
  );
  const outAsar = path.join(baseDir, `host-${hostVersion}.asar`);
  await asar.createPackage(srcDir, outAsar);
  fs.rmSync(srcDir, { recursive: true, force: true });
  return outAsar;
}

test('Issue661-0: lexical comment, Object.hasOwn, i18n, and theme-token hygiene gate', () => {
  const w56Src = readRepoFile('tests/meter-w56-trace-requests-collab-collapse.test.js');
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();

  const targets = [
    'src/renderer/main.js',
    'src/renderer/context-settings-ui.js',
    'tests/meter-issue661-windows-proxy-lock-and-draft-state.test.js'
  ];

  for (const rel of targets) {
    const code = readRepoFile(rel);
    const hits = scanFn(code).filter((h) => h && h.kind !== 'string_css');
    assert.deepEqual(
      hits,
      [],
      `Unexpected ordinary JS comments in ${rel}: ${JSON.stringify(hits.slice(0, 5))}`
    );
    assert.equal(
      /\bObject\.prototype\.hasOwnProperty\.call\b|\.hasOwnProperty\(/.test(code),
      false,
      `Legacy hasOwnProperty found in ${rel}`
    );
  }

  const localeReport = validateAllLocales();
  assert.equal(
    localeReport.ok,
    true,
    `Locale validation failed: ${JSON.stringify(localeReport.packedLocales)}`
  );

  const themeReport = auditUiThemeTokens({ rootDir: ROOT_DIR, checkDocs: true });
  assert.equal(
    themeReport.ok,
    true,
    `UI theme token audit failed: ${JSON.stringify(themeReport.violations)}`
  );
});

test('Issue661-1: handleToggleModule validates before install, stages same-version deferred ASAR patch on Windows lock, and keeps non-lock install_failed', async (t) => {
  const tmpDir = makeTempDir(t, 'ag-issue661-backend-');
  const stateDir = path.join(tmpDir, 'state');
  const mockInstallerDir = path.join(tmpDir, 'mock-installer');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(mockInstallerDir, { recursive: true });
  fs.writeFileSync(
    path.join(mockInstallerDir, 'package.json'),
    JSON.stringify({ name: 'antigravity-context-viewer', version: PROJECT_VERSION }, null, 2)
  );
  fs.writeFileSync(path.join(mockInstallerDir, 'cli.js'), 'process.exit(0);\n', 'utf8');
  fs.writeFileSync(
    path.join(mockInstallerDir, 'install.js'),
    'module.exports = { install: async () => {} };\n',
    'utf8'
  );

  const prevStateDir = process.env.AG_METER_STATE_DIR;
  process.env.AG_METER_STATE_DIR = stateDir;
  t.after(() => {
    if (prevStateDir === undefined) delete process.env.AG_METER_STATE_DIR;
    else process.env.AG_METER_STATE_DIR = prevStateDir;
  });

  const targetAsar = path.join(tmpDir, 'app.asar');
  const cleanHost = await createMockHostAsar(tmpDir, '2.42.0');
  fs.copyFileSync(cleanHost, targetAsar);

  await install({
    path: targetAsar,
    noHotInject: true,
    modules: {
      meter: { enabled: true },
      chinese: { enabled: false },
      proxy: { enabled: false }
    }
  });

  const diskBefore = inspectDiskModules(targetAsar, { forceRefresh: true });
  assert.equal(diskBefore.meterReady, true);
  assert.equal(diskBefore.proxyReady, false);

  const seedCfg = loadModulesConfig({ bypassCache: true });
  seedCfg.modules.proxy.enabled = false;
  seedCfg.modules.proxy.proxyUrl = 'http://127.0.0.1:7890';
  saveModulesConfig(seedCfg);

  const localEvent = { senderFrame: { url: 'http://127.0.0.1:41234/' } };

  let execInstallCalls = 0;
  const deadRes = await meterMain.handleToggleModule(localEvent, 'proxy', true, {
    asarPath: targetAsar,
    stateDir,
    proxyUrl: 'http://127.0.0.1:7890',
    _installerDir: mockInstallerDir,
    _testProxyHealth: async (url) => ({
      configValid: true,
      proxyReachable: false,
      authFailed: false,
      errorCode: 'proxy_port_unreachable',
      endpoint: '127.0.0.1:7890',
      normalizedProxyUrl: url,
      suggestedProxyUrl: 'http://127.0.0.1:17890',
      detectedSystemProxy: 'http://127.0.0.1:17890',
      error: '本地代理端口 (127.0.0.1:7890) 无法连接'
    }),
    _execOptionalInstall: async () => {
      execInstallCalls += 1;
    }
  });

  assert.equal(deadRes.ok, false);
  assert.equal(deadRes.errorCode, 'proxy_port_unreachable');
  assert.equal(deadRes.suggestedProxyUrl, 'http://127.0.0.1:17890');
  assert.equal(deadRes.detectedSystemProxy, 'http://127.0.0.1:17890');
  assert.equal(execInstallCalls, 0);
  assert.equal(loadModulesConfig({ bypassCache: true }).modules.proxy.enabled, false);

  const emptyRes = await meterMain.handleToggleModule(localEvent, 'proxy', true, {
    asarPath: targetAsar,
    stateDir,
    proxyUrl: '',
    _installerDir: mockInstallerDir,
    _execOptionalInstall: async () => {
      execInstallCalls += 1;
    }
  });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.errorCode, 'proxy_url_empty');
  assert.equal(execInstallCalls, 0);

  const nonLockRes = await meterMain.handleToggleModule(localEvent, 'proxy', true, {
    asarPath: targetAsar,
    stateDir,
    proxyUrl: 'http://127.0.0.1:17890',
    _installerDir: mockInstallerDir,
    _testProxyHealth: async (url) => ({
      configValid: true,
      proxyReachable: true,
      internetReachable: true,
      authFailed: false,
      endpoint: '127.0.0.1:17890',
      normalizedProxyUrl: url
    }),
    _execOptionalInstall: async () => {
      execInstallCalls += 1;
      throw new Error('磁盘校验未找到可选模块');
    }
  });
  assert.equal(nonLockRes.ok, false);
  assert.equal(nonLockRes.status, 'install_failed');
  assert.equal(nonLockRes.restartRequired, false);
  assert.equal(execInstallCalls, 1);
  assert.equal(loadModulesConfig({ bypassCache: true }).modules.proxy.enabled, false);

  const lockedRes = await meterMain.handleToggleModule(localEvent, 'proxy', true, {
    asarPath: targetAsar,
    stateDir,
    proxyUrl: 'http://127.0.0.1:17890',
    _installerDir: mockInstallerDir,
    _testProxyHealth: async (url) => ({
      configValid: true,
      proxyReachable: true,
      internetReachable: true,
      authFailed: false,
      endpoint: '127.0.0.1:17890',
      normalizedProxyUrl: url
    }),
    _execOptionalInstall: async () => {
      execInstallCalls += 1;
      throw new Error('无法写入目标文件 (app.asar)：检测到运行中的 Antigravity 正在占用宿主文件');
    }
  });

  assert.equal(
    lockedRes.ok,
    true,
    `Expected locked ASAR deferred save to succeed: ${JSON.stringify(lockedRes)}`
  );
  assert.equal(lockedRes.status, 'config_toggled');
  assert.equal(lockedRes.deferredAsarPatch, true);
  assert.equal(lockedRes.restartRequired, true);
  assert.equal(lockedRes.runtime?.proxyNeedsRestart, true);
  assert.equal(lockedRes.runtime?.proxyDeferredAsarPatch, true);
  assert.equal(lockedRes.messageCode, 'proxy_enabled_deferred_asar_restart');
  assert.equal(execInstallCalls, 2);

  const savedCfg = loadModulesConfig({ bypassCache: true });
  assert.equal(savedCfg.modules.proxy.enabled, true);
  assert.equal(savedCfg.modules.proxy.proxyUrl, 'http://127.0.0.1:17890');

  const staged = readValidPendingAsarUpdate({
    stateDir,
    currentVersion: PROJECT_VERSION,
    diskVersion: PROJECT_VERSION
  });
  assert.ok(staged, 'Same-version pending ASAR patch must survive readValidPendingAsarUpdate');
  assert.equal(staged.allowSameVersion, true);
  assert.equal(staged.targetVersion, PROJECT_VERSION);
  assert.equal(path.resolve(staged.targetAsarPath), path.resolve(targetAsar));

  const spawnCalls = [];
  const restartRes = await meterMain.handleRestartHost(localEvent, {
    appOverride: {
      relaunch() {
        throw new Error('relaunch must not run when deferred ASAR patch is staged');
      },
      quit() {}
    },
    stateDir,
    currentVersion: PROJECT_VERSION,
    delayMs: 0,
    _spawn: (bin, args, opts) => {
      spawnCalls.push({ bin, args, opts });
      return { pid: 55123, unref() {} };
    }
  });
  assert.equal(restartRes.ok, true);
  assert.equal(restartRes.deferredUpdateApplying, true);
  assert.equal(spawnCalls.length, 1);
  assert.ok(spawnCalls[0].args.includes('--relaunch=1'));

  const obsoleteCheck = readValidPendingAsarUpdate({
    stateDir,
    currentVersion: '99.0.0',
    diskVersion: PROJECT_VERSION
  });
  assert.equal(obsoleteCheck, null);

  const normalStateDir = path.join(tmpDir, 'state-normal');
  fs.mkdirSync(normalStateDir, { recursive: true });
  stagePendingAsarUpdate({
    extractRoot: mockInstallerDir,
    targetVersion: PROJECT_VERSION,
    currentVersion: PROJECT_VERSION,
    targetAsarPath: targetAsar,
    options: { stateDir: normalStateDir }
  });
  assert.equal(
    readValidPendingAsarUpdate({
      stateDir: normalStateDir,
      currentVersion: PROJECT_VERSION,
      diskVersion: PROJECT_VERSION
    }),
    null
  );
  clearPendingAsarUpdate({ stateDir });
});

test(
  'Issue661-2: Real headless Chromium E2E verifies draft preservation on error, unified feedback, immediate stale-state clearing, empty-input guards, and 1-click system proxy fill',
  { timeout: 60000 },
  async (t) => {
    const browserInfo = findBrowserExecutable();
    if (!browserInfo || !browserInfo.path) {
      t.skip('No local Chromium browser available');
      return;
    }

    const tmpDir = makeTempDir(t, 'ag-issue661-e2e-');
    const tempBundlePath = path.join(tmpDir, 'meter-renderer-issue661.js');
    buildRenderer({ targetFile: tempBundlePath, inlineAllLocales: true });

    const coreJs = fs.readFileSync(path.join(ROOT_DIR, 'lib', 'meter-core.js'), 'utf8');
    const rendererJs = fs.readFileSync(tempBundlePath, 'utf8');

    const setupMockBridge = () => {
      window.__issue661Errors = [];
      window.addEventListener('error', (ev) => {
        window.__issue661Errors.push(String(ev?.message || ev?.error || 'error'));
      });
      window.addEventListener('unhandledrejection', (ev) => {
        window.__issue661Errors.push(
          String(ev?.reason?.message || ev?.reason || 'unhandledrejection')
        );
      });
      window.__issue661State = {
        proxyEnabled: false,
        savedProxyUrl: 'http://127.0.0.1:7890',
        detectedSystemProxy: 'http://127.0.0.1:17890',
        proxyReady: false,
        proxyDeferredAsarPatch: false,
        nextToggleMode: 'fail',
        toggleCalls: [],
        testCalls: []
      };
      const origApi = window.contextMeterAPI || {};
      window.contextMeterAPI = Object.assign({}, origApi, {
        getModulesStatus: async function () {
          const st = window.__issue661State;
          return {
            ok: true,
            data: {
              modules: {
                chinese: { enabled: true, language: 'zh-CN', brandTitle: 'english' },
                proxy: {
                  enabled: st.proxyEnabled,
                  proxyUrl: st.savedProxyUrl,
                  bypassList: 'localhost,127.0.0.1'
                }
              }
            },
            disk: {
              meterReady: true,
              chineseReady: true,
              proxyReady: st.proxyReady
            },
            runtime: {
              chineseActive: true,
              proxyActive: false,
              proxyNeedsRestart: st.proxyEnabled,
              proxyDeferredAsarPatch: st.proxyDeferredAsarPatch,
              detectedSystemProxy: st.detectedSystemProxy
            }
          };
        },
        testProxy: async function (url) {
          const st = window.__issue661State;
          st.testCalls.push(String(url ?? ''));
          if (String(url || '').trim() === 'http://127.0.0.1:17890') {
            return {
              ok: true,
              data: {
                configValid: true,
                proxyReachable: true,
                internetReachable: true,
                authFailed: false,
                endpoint: '127.0.0.1:17890',
                normalizedProxyUrl: 'http://127.0.0.1:17890',
                detectedSystemProxy: st.detectedSystemProxy
              }
            };
          }
          return {
            ok: true,
            data: {
              configValid: true,
              proxyReachable: false,
              internetReachable: false,
              authFailed: false,
              errorCode: 'proxy_port_unreachable',
              endpoint: String(url || ''),
              suggestedProxyUrl: st.detectedSystemProxy,
              detectedSystemProxy: st.detectedSystemProxy,
              error: '本地代理端口无法连接'
            }
          };
        },
        toggleModule: async function (name, enable, opts) {
          const st = window.__issue661State;
          const sentUrl = opts && Object.hasOwn(opts, 'proxyUrl') ? opts.proxyUrl : undefined;
          st.toggleCalls.push({ name, enable: Boolean(enable), proxyUrl: sentUrl });
          if (name !== 'proxy') {
            return { ok: true, status: 'config_toggled', restartRequired: false };
          }
          if (enable && !String(sentUrl || '').trim()) {
            return {
              ok: false,
              status: 'invalid_config',
              errorCode: 'proxy_url_empty',
              messageCode: 'proxy_url_empty',
              error: '开启免 TUN 前请填写有效的本地代理地址',
              detectedSystemProxy: st.detectedSystemProxy
            };
          }
          if (st.nextToggleMode === 'fail') {
            return {
              ok: false,
              status: 'install_failed',
              error: '模拟 app.asar 写入失败',
              detectedSystemProxy: st.detectedSystemProxy,
              restartRequired: false
            };
          }
          st.proxyEnabled = Boolean(enable);
          if (enable && sentUrl) {
            st.savedProxyUrl = String(sentUrl).trim();
            st.proxyDeferredAsarPatch = true;
          } else if (!enable) {
            st.proxyDeferredAsarPatch = false;
          }
          return {
            ok: true,
            status: 'config_toggled',
            deferredAsarPatch: Boolean(enable),
            messageCode: enable ? 'proxy_enabled_deferred_asar_restart' : 'proxy_disabled_active',
            messageParams: { url: st.savedProxyUrl },
            restartRequired: Boolean(enable),
            data: {
              modules: {
                chinese: { enabled: true, language: 'zh-CN', brandTitle: 'english' },
                proxy: {
                  enabled: st.proxyEnabled,
                  proxyUrl: st.savedProxyUrl,
                  bypassList: 'localhost,127.0.0.1'
                }
              }
            },
            disk: { meterReady: true, chineseReady: true, proxyReady: false },
            runtime: {
              chineseActive: true,
              proxyActive: false,
              proxyNeedsRestart: Boolean(enable),
              proxyDeferredAsarPatch: Boolean(enable),
              detectedSystemProxy: st.detectedSystemProxy
            }
          };
        }
      });
    };

    const html = createHostFixtureHtml()
      .replace('<body>', '<body data-fixture="ready">')
      .replace(
        '<script src="/meter-renderer.js">',
        () => `<script>(${setupMockBridge.toString()})()</script><script src="/meter-renderer.js">`
      );

    const server = http.createServer((req, res) => {
      if (req.url === '/meter-core.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(coreJs);
        return;
      }
      if (req.url === '/meter-renderer.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(rendererJs);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });

    const origin = `http://127.0.0.1:${server.address().port}`;
    const profileDir = fs.mkdtempSync(path.join(tmpDir, 'browser-'));
    const proc = spawn(
      browserInfo.path,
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
        `--user-data-dir=${profileDir}`,
        '--window-size=1280,860',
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
    const waitForShutdown = async (promise, ms) => {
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
    };

    t.after(async () => {
      if (cdp) {
        await waitForShutdown(
          Promise.race([closed, cdp.send('Browser.close').catch(() => {})]),
          500
        );
        cdp.close();
        await waitForShutdown(closed, 1000);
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
        await waitForShutdown(closed, 1000);
      }
      proc.unref();
    });

    const deadline = Date.now() + 15000;
    while (!cdp && Date.now() < deadline) {
      if (launchError) throw launchError;
      await delay(75);
      try {
        const portLine = fs
          .readFileSync(path.join(profileDir, 'DevToolsActivePort'), 'utf8')
          .split('\n')[0];
        const dbgPort = Number(portLine);
        if (!dbgPort) continue;
        const tabs = await (
          await fetch(`http://127.0.0.1:${dbgPort}/json/list`, {
            signal: AbortSignal.timeout(1500)
          })
        ).json();
        const tab = tabs.find((entry) => entry.type === 'page' && entry.url === `${origin}/`);
        if (tab) cdp = new CdpClient(tab.webSocketDebuggerUrl);
      } catch {}
    }
    assert.ok(cdp, 'Chromium CDP connection failed');

    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    const srExpr = `document.getElementById('ag-cm-host-settings-page')?.shadowRoot`;

    await waitForPageReady(
      cdp,
      `Boolean(document.getElementById('ag-cm-host-settings-nav') && ${srExpr})`,
      12000
    );

    await cdp.evaluate(`(() => {
      document.getElementById('ag-cm-host-settings-nav').click();
    })()`);
    await waitForPageReady(
      cdp,
      `!document.getElementById('ag-cm-host-settings-page').hidden`,
      8000
    );

    await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      sr.getElementById('ag-ns-flat-tab-network').click();
    })()`);
    await waitForPageReady(
      cdp,
      `(() => {
        const sr = ${srExpr};
        const sec = sr?.getElementById('ag-ns-sec-proxy');
        const inp = sr?.getElementById('ag-ns-input-proxyUrl');
        return Boolean(sec && !sec.hidden && inp && inp.value === 'http://127.0.0.1:7890');
      })()`,
      8000
    );

    const initialState = await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      const fillBtn = sr.getElementById('ag-ns-btn-fill-system-proxy');
      return {
        inputVal: sr.getElementById('ag-ns-input-proxyUrl').value,
        fillHidden: fillBtn.hidden,
        fillSuggested: fillBtn.dataset.suggestedProxyUrl || ''
      };
    })()`);
    assert.equal(initialState.inputVal, 'http://127.0.0.1:7890');
    assert.equal(initialState.fillHidden, false);
    assert.equal(initialState.fillSuggested, 'http://127.0.0.1:17890');

    await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      const inp = sr.getElementById('ag-ns-input-proxyUrl');
      inp.focus();
      inp.value = 'http://127.0.0.1:17890';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      sr.getElementById('ag-ns-btn-test-proxy').click();
    })()`);

    await waitForPageReady(
      cdp,
      `(() => {
        const sr = ${srExpr};
        const fb = sr?.getElementById('ag-ns-proxy-feedback');
        return Boolean(fb && !fb.hidden && fb.getAttribute('data-tone') === 'ok');
      })()`,
      8000
    );

    const afterTest = await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      return {
        inputVal: sr.getElementById('ag-ns-input-proxyUrl').value,
        fbText: sr.getElementById('ag-ns-proxy-feedback').textContent,
        fbTone: sr.getElementById('ag-ns-proxy-feedback').getAttribute('data-tone'),
        descText: sr.getElementById('ag-ns-proxy-desc').textContent,
        fillHidden: sr.getElementById('ag-ns-btn-fill-system-proxy').hidden
      };
    })()`);
    assert.equal(afterTest.inputVal, 'http://127.0.0.1:17890');
    assert.equal(afterTest.fbTone, 'ok');
    assert.equal(afterTest.fillHidden, true);
    assert.equal(afterTest.descText, afterTest.fbText);

    await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      const btn = sr.getElementById('ag-ns-btn-apply-proxy');
      btn.focus();
      btn.click();
    })()`);

    await waitForPageReady(
      cdp,
      `(() => {
        const sr = ${srExpr};
        const fb = sr?.getElementById('ag-ns-proxy-feedback');
        return Boolean(fb && !fb.hidden && fb.textContent.includes('模拟 app.asar 写入失败'));
      })()`,
      8000
    );

    const afterFailedApply = await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      const applyBtn = sr.getElementById('ag-ns-btn-apply-proxy');
      const fb = sr.getElementById('ag-ns-proxy-feedback');
      return {
        inputVal: sr.getElementById('ag-ns-input-proxyUrl').value,
        descText: sr.getElementById('ag-ns-proxy-desc').textContent,
        fbText: fb.textContent,
        fbTone: fb.getAttribute('data-tone'),
        fbHasErrorClass: fb.classList.contains('is-error'),
        applyState: applyBtn.getAttribute('data-apply-state'),
        applyDisabled: applyBtn.disabled,
        applyIsApplied: applyBtn.classList.contains('is-applied')
      };
    })()`);

    assert.equal(afterFailedApply.inputVal, 'http://127.0.0.1:17890');
    assert.match(afterFailedApply.descText, /模拟 app\.asar 写入失败/);
    assert.match(afterFailedApply.fbText, /模拟 app\.asar 写入失败/);
    assert.equal(afterFailedApply.descText, afterFailedApply.fbText);
    assert.equal(afterFailedApply.fbTone, 'danger');
    assert.equal(afterFailedApply.fbHasErrorClass, true);
    assert.equal(afterFailedApply.applyState, 'error');
    assert.equal(afterFailedApply.applyDisabled, false);
    assert.equal(afterFailedApply.applyIsApplied, false);

    await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      const inp = sr.getElementById('ag-ns-input-proxyUrl');
      inp.focus();
      inp.value = 'http://127.0.0.1:17891';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);

    const afterEdit = await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      const fb = sr.getElementById('ag-ns-proxy-feedback');
      const desc = sr.getElementById('ag-ns-proxy-desc');
      const applyBtn = sr.getElementById('ag-ns-btn-apply-proxy');
      const fillBtn = sr.getElementById('ag-ns-btn-fill-system-proxy');
      return {
        inputVal: sr.getElementById('ag-ns-input-proxyUrl').value,
        fbHidden: fb.hidden,
        fbText: fb.textContent,
        descText: desc.textContent,
        applyState: applyBtn.getAttribute('data-apply-state'),
        fillHidden: fillBtn.hidden
      };
    })()`);
    assert.equal(afterEdit.inputVal, 'http://127.0.0.1:17891');
    assert.equal(afterEdit.fbHidden, true);
    assert.equal(afterEdit.fbText, '');
    assert.doesNotMatch(afterEdit.descText, /模拟 app\.asar 写入失败/);
    assert.doesNotMatch(afterEdit.descText, /可连接|连接正常|Reachable/);
    assert.equal(afterEdit.applyState, 'dirty');
    assert.equal(afterEdit.fillHidden, false);

    await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      const inp = sr.getElementById('ag-ns-input-proxyUrl');
      inp.focus();
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);

    const afterClear = await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      return {
        inputVal: sr.getElementById('ag-ns-input-proxyUrl').value,
        testDisabled: sr.getElementById('ag-ns-btn-test-proxy').disabled,
        applyDisabled: sr.getElementById('ag-ns-btn-apply-proxy').disabled,
        applyState: sr.getElementById('ag-ns-btn-apply-proxy').getAttribute('data-apply-state'),
        switchDisabled: sr.getElementById('ag-ns-sw-proxyEnabled').disabled,
        fillHidden: sr.getElementById('ag-ns-btn-fill-system-proxy').hidden,
        fillDisabled: sr.getElementById('ag-ns-btn-fill-system-proxy').disabled
      };
    })()`);
    assert.equal(afterClear.inputVal, '');
    assert.equal(afterClear.testDisabled, true);
    assert.equal(afterClear.applyDisabled, true);
    assert.equal(afterClear.applyState, 'empty');
    assert.equal(afterClear.switchDisabled, true);
    assert.equal(afterClear.fillHidden, false);
    assert.equal(afterClear.fillDisabled, false);

    await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      const legacyBtn = document.getElementById('ag-cm-host')?.shadowRoot?.getElementById('btn-toggle-proxy-module');
      if (legacyBtn) legacyBtn.click();
    })()`);
    await delay(180);

    const toggleCallsAfterEmpty = await cdp.evaluate(`window.__issue661State.toggleCalls.slice()`);
    for (const c of toggleCallsAfterEmpty) {
      assert.notEqual(c.proxyUrl, 'http://127.0.0.1:7890');
    }

    await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      sr.getElementById('ag-ns-btn-fill-system-proxy').click();
    })()`);

    const afterFill = await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      return {
        inputVal: sr.getElementById('ag-ns-input-proxyUrl').value,
        testDisabled: sr.getElementById('ag-ns-btn-test-proxy').disabled,
        applyDisabled: sr.getElementById('ag-ns-btn-apply-proxy').disabled,
        applyState: sr.getElementById('ag-ns-btn-apply-proxy').getAttribute('data-apply-state'),
        switchDisabled: sr.getElementById('ag-ns-sw-proxyEnabled').disabled,
        fillHidden: sr.getElementById('ag-ns-btn-fill-system-proxy').hidden
      };
    })()`);
    assert.equal(afterFill.inputVal, 'http://127.0.0.1:17890');
    assert.equal(afterFill.testDisabled, false);
    assert.equal(afterFill.applyDisabled, false);
    assert.equal(afterFill.applyState, 'dirty');
    assert.equal(afterFill.switchDisabled, false);
    assert.equal(afterFill.fillHidden, true);

    await cdp.evaluate(`(() => {
      window.__issue661State.nextToggleMode = 'ok';
      const sr = ${srExpr};
      sr.getElementById('ag-ns-btn-apply-proxy').click();
    })()`);

    await waitForPageReady(
      cdp,
      `(() => {
        const sr = ${srExpr};
        const sw = sr?.getElementById('ag-ns-sw-proxyEnabled');
        const restartBtn = sr?.getElementById('ag-ns-btn-proxy-restart-client');
        return Boolean(sw && sw.getAttribute('aria-checked') === 'true' && restartBtn && !restartBtn.hidden);
      })()`,
      8000
    );

    await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      const inp = sr.getElementById('ag-ns-input-proxyUrl');
      inp.focus();
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);

    const switchWhenEnabledAndCleared = await cdp.evaluate(`(() => {
      const sr = ${srExpr};
      return {
        switchDisabled: sr.getElementById('ag-ns-sw-proxyEnabled').disabled,
        switchChecked: sr.getElementById('ag-ns-sw-proxyEnabled').getAttribute('aria-checked')
      };
    })()`);
    assert.equal(switchWhenEnabledAndCleared.switchChecked, 'true');
    assert.equal(switchWhenEnabledAndCleared.switchDisabled, false);
    const pageErrors = await cdp.evaluate(`window.__issue661Errors.slice()`);
    assert.deepEqual(pageErrors, []);
  }
);
