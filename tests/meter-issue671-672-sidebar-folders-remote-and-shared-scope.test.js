'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const SIDEBAR_FOLDERS_PATH = path.join(REPO_ROOT, 'src', 'renderer', 'sidebar-folders.js');
const BACKEND_FOLDERS_PATH = path.join(REPO_ROOT, 'lib', 'meter-sidebar-folders.js');
const EXISTING_FOLDERS_TEST_PATH = path.join(REPO_ROOT, 'tests', 'meter-sidebar-folders.test.js');
const THIS_TEST_PATH = __filename;

const foldersBackend = require(BACKEND_FOLDERS_PATH);
const foldersUi = require(SIDEBAR_FOLDERS_PATH);
const { auditUiThemeTokens, auditUiThemeDiff } = require(
  path.join(REPO_ROOT, 'scripts', 'check-ui-theme-tokens.js')
);

function findJsComments(source) {
  const hits = [];
  let state = 'code';
  let line = 1;
  let quote = '';
  let regexClass = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1] || '';
    if (ch === '\n') {
      line += 1;
      if (state === 'lineComment') state = 'code';
      continue;
    }
    if (state === 'lineComment') continue;
    if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        state = 'code';
        i += 1;
      }
      continue;
    }
    if (state === 'string') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) state = 'code';
      continue;
    }
    if (state === 'template') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '`') state = 'code';
      continue;
    }
    if (state === 'regex') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '[') regexClass = true;
      else if (ch === ']') regexClass = false;
      else if (ch === '/' && !regexClass) state = 'code';
      continue;
    }
    if (ch === "'" || ch === '"') {
      state = 'string';
      quote = ch;
      continue;
    }
    if (ch === '`') {
      state = 'template';
      continue;
    }
    if (ch === '/' && next === '/') {
      hits.push({ kind: 'line', line });
      state = 'lineComment';
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      hits.push({ kind: 'block', line });
      state = 'blockComment';
      i += 1;
      continue;
    }
    if (ch === '/') {
      let k = i - 1;
      while (k >= 0 && /\s/.test(source[k])) k -= 1;
      const prev = k >= 0 ? source[k] : '';
      if (!prev || '=(,:;[!&|?{}~+-*%^<>'.includes(prev)) {
        state = 'regex';
        regexClass = false;
      }
    }
  }
  return hits;
}

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-issue671-672-'));
  const stateDir = path.join(root, 'state');
  const projectsDir = path.join(root, 'projects');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });
  const env = { ...process.env, AG_METER_TEST_MODE: '1' };
  const cleanup = () => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {}
  };
  return { root, stateDir, projectsDir, env, cleanup };
}

function resolveChromiumBinary() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const dynamicPlaywrightBins = [];
  if (localAppData) {
    const pwRoot = path.join(localAppData, 'ms-playwright');
    if (fs.existsSync(pwRoot)) {
      for (const entry of fs.readdirSync(pwRoot)) {
        if (entry.startsWith('chromium_headless_shell-')) {
          dynamicPlaywrightBins.push(
            path.join(pwRoot, entry, 'chrome-headless-shell.exe'),
            path.join(pwRoot, entry, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
          );
        }
      }
    }
  }
  const candidates = [
    'C:\\Users\\elvis\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1260\\chrome-headless-shell.exe',
    'C:\\Users\\elvis\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1260\\chrome-headless-shell-win64\\chrome-headless-shell.exe',
    ...dynamicPlaywrightBins,
    process.env.CHROME_PATH,
    process.env.AG_TEST_BROWSER_PATH,
    process.env.EDGE_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome'
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
}

async function waitForDevToolsWsUrl(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  const endpoint = ['http:', '', `127.0.0.1:${port}`, 'json', 'list'].join('/');
  while (Date.now() < deadline) {
    try {
      const res = await fetch(endpoint, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const targets = await res.json();
        const pageTarget = Array.isArray(targets)
          ? targets.find((item) => item && item.type === 'page' && item.webSocketDebuggerUrl)
          : null;
        if (pageTarget) return pageTarget.webSocketDebuggerUrl;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out waiting for headless Chromium CDP target');
}

async function launchHeadlessChromium() {
  const bin = resolveChromiumBinary();
  assert.ok(bin, 'Chromium binary is required for #671/#672 headless E2E verification');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
    res.end('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const httpPort = server.address().port;
  const startUrl = `http://127.0.0.1:${httpPort}/`;
  const isHeadlessShell = path.basename(bin).toLowerCase().includes('headless-shell');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-i671-672-chrome-'));
  const args = [
    isHeadlessShell ? '--headless' : '--headless=new',
    '--disable-gpu',
    '--disable-extensions',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--window-size=1280,900',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    startUrl
  ];
  const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

  let stderrBuf = '';
  let port = 0;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out reading Chromium DevTools port: ${stderrBuf}`));
    }, 12000);
    const onData = (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        port = Number(m[1]);
        clearTimeout(timer);
        resolve();
      }
    };
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      if (!port) reject(new Error(`Chromium exited early (${code}): ${stderrBuf}`));
    });
  });

  const wsUrl = await waitForDevToolsWsUrl(port);
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', (err) => reject(err), { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data || '{}'));
    if (Object.hasOwn(msg, 'id') && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res && res.exceptionDetails) {
      const text =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        JSON.stringify(res.exceptionDetails);
      throw new Error(`Chromium eval failed: ${text}`);
    }
    return res?.result?.value;
  }

  async function close() {
    try {
      await send('Browser.close').catch(() => {});
    } catch {}
    try {
      ws.close();
    } catch {}
    if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill();
      } catch {}
      if (process.platform === 'win32') {
        try {
          spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true
          });
        } catch {}
      }
    }
    await new Promise((resolve) => {
      if (proc.exitCode !== null || proc.signalCode !== null) {
        resolve();
        return;
      }
      const t = setTimeout(resolve, 1200);
      proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    try {
      server.closeAllConnections?.();
    } catch {}
    await new Promise((resolve) => server.close(resolve));
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
    } catch {}
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false
  });
  for (let i = 0; i < 30; i += 1) {
    const ready = await evaluate(
      `document.readyState === 'complete' && location.origin.startsWith('http://127.0.0.1:')`
    );
    if (ready) break;
    await new Promise((r) => setTimeout(r, 40));
  }

  return { bin, send, evaluate, close };
}

test('Hygiene Gate: zero JS comments, Object.hasOwn, and UI theme token audit pass across owned files', () => {
  const foldersSrc = fs.readFileSync(SIDEBAR_FOLDERS_PATH, 'utf8');
  const existingTestSrc = fs.readFileSync(EXISTING_FOLDERS_TEST_PATH, 'utf8');
  const thisTestSrc = fs.readFileSync(THIS_TEST_PATH, 'utf8');
  const backendSrc = fs.readFileSync(BACKEND_FOLDERS_PATH, 'utf8');

  assert.deepEqual(findJsComments(foldersSrc), [], 'sidebar-folders.js must have zero JS comments');
  assert.deepEqual(
    findJsComments(existingTestSrc),
    [],
    'meter-sidebar-folders.test.js must have zero JS comments'
  );
  assert.deepEqual(
    findJsComments(thisTestSrc),
    [],
    'new #671/#672 test file must have zero JS comments'
  );

  const forbiddenHasOwn = ['.hasOwn', 'Property('].join('');
  assert.equal(foldersSrc.includes(forbiddenHasOwn), false);
  assert.equal(backendSrc.includes(forbiddenHasOwn), false);
  assert.equal(existingTestSrc.includes(forbiddenHasOwn), false);
  assert.equal(thisTestSrc.includes(forbiddenHasOwn), false);

  const themeReport = auditUiThemeTokens({ rootDir: REPO_ROOT, checkDocs: true });
  assert.equal(
    themeReport.ok,
    true,
    `UI theme token audit failed: ${JSON.stringify(themeReport.violations)}`
  );
  const diffReport = auditUiThemeDiff({ rootDir: REPO_ROOT, diffBase: 'HEAD' });
  assert.equal(
    diffReport.ok,
    true,
    `UI theme diff audit failed: ${JSON.stringify(diffReport.violations)}`
  );
});

test('#671: legacy v1 unconfigured hideFiledFromNativeList=true auto-heals to false while user-configured true persists, and rc~ remote cascade IDs work end-to-end', async () => {
  const tmp = makeTempEnv();
  try {
    const opts = {
      stateDir: tmp.stateDir,
      projectsConfigDir: tmp.projectsDir,
      env: tmp.env,
      profileKey: 'desktop',
      backendAccountScopeKey: 'acct-legacy'
    };
    const storePath = foldersBackend.resolveFoldersFilePath(opts);
    fs.writeFileSync(
      storePath,
      JSON.stringify(
        {
          schemaVersion: 1,
          scopes: {
            'desktop::acct-legacy': {
              sectionCollapsed: false,
              hideEmptyProjects: false,
              showUnassignedFolder: false,
              hideFiledFromNativeList: true,
              collapsedById: { 'outside-of-project': true },
              pinnedFolderIds: [],
              customFolders: [{ id: 'fld_legacy01', name: 'Remote Group', color: 'cyan' }],
              sessionFolderOverrides: {},
              updatedAt: 1700000000000
            }
          },
          updatedAt: 1700000000000
        },
        null,
        2
      ),
      'utf8'
    );

    const healedLoad = await foldersBackend.dispatchSidebarFoldersAction({ action: 'load' }, opts);
    assert.equal(healedLoad.ok, true);
    assert.equal(
      healedLoad.state.hideFiledFromNativeList,
      false,
      'legacy unconfigured hideFiledFromNativeList:true must auto-heal to false'
    );
    assert.equal(healedLoad.state.hideFiledUserConfigured, false);
    assert.equal(healedLoad.state.shareAcrossAccounts, true);

    const userEnable = await foldersBackend.dispatchSidebarFoldersAction(
      { action: 'save_state', hideFiledFromNativeList: true },
      opts
    );
    assert.equal(userEnable.ok, true);
    assert.equal(userEnable.state.hideFiledFromNativeList, true);
    assert.equal(userEnable.state.hideFiledUserConfigured, true);

    const reloadConfigured = await foldersBackend.dispatchSidebarFoldersAction(
      { action: 'load' },
      opts
    );
    assert.equal(reloadConfigured.ok, true);
    assert.equal(reloadConfigured.state.hideFiledFromNativeList, true);
    assert.equal(reloadConfigured.state.hideFiledUserConfigured, true);

    const rcId1 = 'rc~host1~11111111-2222-3333-4444-555555555555';
    const rcId2 = 'rc~host2~aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const assignRc = await foldersBackend.dispatchSidebarFoldersAction(
      { action: 'assign_session', cascadeId: rcId1, folderId: 'fld_legacy01' },
      opts
    );
    assert.equal(assignRc.ok, true);
    assert.equal(assignRc.state.sessionFolderOverrides[rcId1], 'fld_legacy01');

    const remapRc = await foldersBackend.dispatchSidebarFoldersAction(
      { action: 'remap_session', oldSessionId: rcId1, newSessionId: rcId2 },
      opts
    );
    assert.equal(remapRc.ok, true);
    assert.equal(remapRc.remapped, true);
    assert.equal(remapRc.state.sessionFolderOverrides[rcId2], 'fld_legacy01');
    assert.equal(remapRc.state.sessionFolderOverrides[rcId1], undefined);

    const unassignRc = await foldersBackend.dispatchSidebarFoldersAction(
      { action: 'unassign_session', cascadeId: rcId2 },
      opts
    );
    assert.equal(unassignRc.ok, true);
    assert.equal(unassignRc.state.sessionFolderOverrides[rcId2], undefined);

    assert.equal(
      foldersUi.resolveNativeRowSessionId({
        getAttribute: () => '',
        querySelector: () => ({ getAttribute: () => `/c/${rcId1}?tab=1` })
      }),
      rcId1
    );
    assert.equal(
      foldersUi.resolveNativeRowSessionId({
        getAttribute: () => '',
        querySelector: () => ({
          getAttribute: () => '/c/rc%7Ehost1%7E11111111-2222-3333-4444-555555555555'
        })
      }),
      rcId1
    );
  } finally {
    tmp.cleanup();
  }
});

test('#671: Remote SSH / unknown-project conversations are never added to filedSessionIds unless explicitly assigned to a rendered folder', () => {
  const rcId = 'rc~host1~11111111-2222-3333-4444-555555555555';
  const diskProjects = [
    { id: 'proj-local', name: 'Local Repo', isOutsideOfProject: false, rehomeEligible: true },
    {
      id: 'outside-of-project',
      name: 'Outside of project',
      isOutsideOfProject: true,
      rehomeEligible: true
    }
  ];
  const summaries = {
    'local-1': {
      projectId: 'proj-local',
      annotations: { title: 'Local Chat' },
      lastModifiedTime: 3000
    },
    [rcId]: {
      projectId: 'remote-ssh-project-xyz',
      annotations: { title: 'Remote SSH Chat' },
      lastModifiedTime: 2000
    },
    'free-1': {
      projectId: 'outside-of-project',
      annotations: { title: 'Unassigned Chat' },
      lastModifiedTime: 1000
    }
  };

  const groupedUnassigned = foldersUi.groupConversationsForFolders({
    projects: diskProjects,
    folderState: {
      hideFiledFromNativeList: true,
      customFolders: [{ id: 'fld_remote01', name: 'SSH Work', parentProjectId: '', color: 'blue' }],
      sessionFolderOverrides: {}
    },
    summaries
  });

  assert.equal(groupedUnassigned.filedSessionIds.has('local-1'), true);
  assert.equal(
    groupedUnassigned.filedSessionIds.has(rcId),
    false,
    'Remote SSH conversation not rendered in Project Folders must never be in filedSessionIds'
  );
  assert.equal(groupedUnassigned.filedSessionIds.has('free-1'), false);

  const groupedAssigned = foldersUi.groupConversationsForFolders({
    projects: diskProjects,
    folderState: {
      hideFiledFromNativeList: true,
      customFolders: [{ id: 'fld_remote01', name: 'SSH Work', parentProjectId: '', color: 'blue' }],
      sessionFolderOverrides: { [rcId]: 'fld_remote01' }
    },
    summaries
  });
  assert.equal(groupedAssigned.filedSessionIds.has(rcId), true);
  assert.deepEqual(
    groupedAssigned.topVirtualFolders[0].items.map((x) => x.id),
    [rcId]
  );
});

test('#672: lossless migration unions legacy per-account scopes deterministically and preserves data across true -> false -> true toggles', async () => {
  const tmp = makeTempEnv();
  try {
    const storePath = foldersBackend.resolveFoldersFilePath({
      stateDir: tmp.stateDir,
      env: tmp.env
    });
    fs.writeFileSync(
      storePath,
      JSON.stringify(
        {
          schemaVersion: 1,
          scopes: {
            'desktop::acct-a': {
              sectionCollapsed: false,
              hideEmptyProjects: true,
              showUnassignedFolder: false,
              hideFiledFromNativeList: true,
              hideFiledUserConfigured: true,
              collapsedById: { 'outside-of-project': true, 'proj-a': false, 'proj-shared': true },
              pinnedFolderIds: ['proj-a', 'fld_aaaaaa'],
              customFolders: [
                {
                  id: 'fld_aaaaaa',
                  name: 'Folder A',
                  parentProjectId: '',
                  color: 'blue',
                  order: 0,
                  createdAt: 1000,
                  updatedAt: 1000
                }
              ],
              sessionFolderOverrides: {
                'sess-a-1111': 'fld_aaaaaa',
                'sess-conflict': 'fld_aaaaaa'
              },
              updatedAt: 1000
            },
            'desktop::acct-b': {
              sectionCollapsed: false,
              hideEmptyProjects: false,
              showUnassignedFolder: false,
              hideFiledFromNativeList: false,
              hideFiledUserConfigured: true,
              collapsedById: { 'outside-of-project': true, 'proj-b': true, 'proj-shared': false },
              pinnedFolderIds: ['proj-b', 'fld_bbbbbb'],
              customFolders: [
                {
                  id: 'fld_bbbbbb',
                  name: 'Folder B',
                  parentProjectId: '',
                  color: 'green',
                  order: 0,
                  createdAt: 2000,
                  updatedAt: 2000
                }
              ],
              sessionFolderOverrides: {
                'sess-b-2222': 'fld_bbbbbb',
                'sess-conflict': 'fld_bbbbbb'
              },
              updatedAt: 2000
            }
          },
          updatedAt: 2000
        },
        null,
        2
      ),
      'utf8'
    );

    const optsA = {
      stateDir: tmp.stateDir,
      projectsConfigDir: tmp.projectsDir,
      env: tmp.env,
      profileKey: 'desktop',
      backendAccountScopeKey: 'acct-a'
    };
    const optsB = { ...optsA, backendAccountScopeKey: 'acct-b' };
    const optsC = { ...optsA, backendAccountScopeKey: 'acct-c' };

    const loadA = await foldersBackend.dispatchSidebarFoldersAction({ action: 'load' }, optsA);
    const loadB = await foldersBackend.dispatchSidebarFoldersAction({ action: 'load' }, optsB);
    assert.equal(loadA.ok, true);
    assert.equal(loadB.ok, true);
    assert.equal(loadA.scopeKey, 'desktop::shared');
    assert.equal(loadB.scopeKey, 'desktop::shared');
    assert.equal(loadA.state.shareAcrossAccounts, true);
    assert.deepEqual(loadA.state.pinnedFolderIds, ['proj-a', 'fld_aaaaaa', 'proj-b', 'fld_bbbbbb']);
    assert.deepEqual(
      loadA.state.customFolders.map((f) => f.id),
      ['fld_aaaaaa', 'fld_bbbbbb']
    );
    assert.equal(loadA.state.collapsedById['proj-a'], false);
    assert.equal(loadA.state.collapsedById['proj-b'], true);
    assert.equal(loadA.state.collapsedById['proj-shared'], false);
    assert.equal(loadA.state.sessionFolderOverrides['sess-a-1111'], 'fld_aaaaaa');
    assert.equal(loadA.state.sessionFolderOverrides['sess-b-2222'], 'fld_bbbbbb');
    assert.equal(loadA.state.sessionFolderOverrides['sess-conflict'], 'fld_bbbbbb');
    assert.equal(loadA.state.hideEmptyProjects, false);
    assert.equal(loadA.state.hideFiledFromNativeList, false);
    assert.deepEqual(loadA.state, loadB.state);

    const isolateOnC = await foldersBackend.dispatchSidebarFoldersAction(
      { action: 'save_state', shareAcrossAccounts: false },
      optsC
    );
    assert.equal(isolateOnC.ok, true);
    assert.equal(isolateOnC.scopeKey, 'desktop::acct-c');
    assert.equal(isolateOnC.state.shareAcrossAccounts, false);
    assert.deepEqual(
      isolateOnC.state.customFolders.map((f) => f.id),
      ['fld_aaaaaa', 'fld_bbbbbb'],
      'toggling true -> false must seed uninitialized account scope from shared state without blanking'
    );

    const createdOnC = await foldersBackend.dispatchSidebarFoldersAction(
      { action: 'upsert_custom_folder', name: 'Folder C', color: 'rose' },
      optsC
    );
    assert.equal(createdOnC.ok, true);

    const isolatedLoadA = await foldersBackend.dispatchSidebarFoldersAction(
      { action: 'load' },
      optsA
    );
    assert.equal(isolatedLoadA.ok, true);
    assert.equal(isolatedLoadA.scopeKey, 'desktop::acct-a');
    assert.deepEqual(
      isolatedLoadA.state.customFolders.map((f) => f.id),
      ['fld_aaaaaa']
    );

    const reshareFromC = await foldersBackend.dispatchSidebarFoldersAction(
      { action: 'save_state', shareAcrossAccounts: true },
      optsC
    );
    assert.equal(reshareFromC.ok, true);
    assert.equal(reshareFromC.scopeKey, 'desktop::shared');
    assert.equal(reshareFromC.state.shareAcrossAccounts, true);
    const sharedIds = reshareFromC.state.customFolders.map((f) => f.id);
    assert.equal(sharedIds.includes('fld_aaaaaa'), true);
    assert.equal(sharedIds.includes('fld_bbbbbb'), true);
    assert.equal(sharedIds.includes(createdOnC.folder.id), true);
  } finally {
    tmp.cleanup();
  }
});

test(
  '#671 + #672 Headless Chromium E2E: section collapse restores native rows, Remote SSH rows stay visible, and shareAcrossAccounts popover & smooth account switch work across themes',
  { timeout: 60000 },
  async (t) => {
    const tmp = makeTempEnv();
    const browser = await launchHeadlessChromium();
    t.after(async () => {
      await browser.close();
      tmp.cleanup();
    });

    fs.writeFileSync(
      path.join(tmp.projectsDir, 'proj-local.json'),
      JSON.stringify({ id: 'proj-local', name: '本地项目', projectResources: {} }),
      'utf8'
    );

    await browser.evaluate(fs.readFileSync(SIDEBAR_FOLDERS_PATH, 'utf8'));

    const rcId = 'rc~host1~11111111-2222-3333-4444-555555555555';
    const result = await browser.evaluate(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const hostStyle = document.createElement('style');
      hostStyle.textContent = [
        ':root {',
        '  --ag-host-bg: #18181b;',
        '  --ag-host-fg: #f4f4f5;',
        '  --ag-host-fg-secondary: #a1a1aa;',
        '  --ag-host-fg-muted: #71717a;',
        '  --ag-host-border: rgba(255, 255, 255, 0.09);',
        '  --ag-host-control-border: #8b8b8b;',
        '  --ag-host-accent: #10b981;',
        '  --ag-host-accent-border: #34d399;',
        '  --ag-host-accent-soft-bg: rgba(16, 185, 129, 0.16);',
        '  --ag-host-accent-on-soft: #d1fae5;',
        '  --ag-panel-popover-bg: #323232;',
        '  --ag-panel-popover-fg: #f4f4f5;',
        '  --ag-panel-popover-fg-secondary: #b8bcc6;',
        '  --ag-panel-row-bg: #26262a;',
        '  --ag-panel-inset: #1f1f23;',
        '}',
        ':root[data-host-theme="light"] {',
        '  --ag-host-bg: #f8fafc;',
        '  --ag-host-fg: #18181b;',
        '  --ag-host-fg-secondary: #52525b;',
        '  --ag-host-fg-muted: #71717a;',
        '  --ag-host-border: rgba(15, 23, 42, 0.10);',
        '  --ag-host-control-border: #94a3b8;',
        '  --ag-panel-popover-bg: #ffffff;',
        '  --ag-panel-popover-fg: #18181b;',
        '  --ag-panel-popover-fg-secondary: #52525b;',
        '  --ag-panel-row-bg: #f1f5f9;',
        '  --ag-panel-inset: #e2e8f0;',
        '}',
        'body { margin: 0; background: var(--ag-host-bg); color: var(--ag-host-fg); font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; }',
        '.sidebar-shell { width: 268px; height: 760px; padding: 8px 6px; background: var(--ag-host-bg); display: flex; flex-direction: column; box-sizing: border-box; }',
        '[data-testid="conversation-row-sidebar"] { display: flex; height: 32px; align-items: center; padding: 0 8px; }'
      ].join('\\n');
      document.head.appendChild(hostStyle);

      const shell = document.createElement('aside');
      shell.className = 'sidebar-shell';
      shell.setAttribute('data-testid', 'left-sidebar');
      const nativeList = document.createElement('div');
      nativeList.setAttribute('data-testid', 'conversation-list-sidebar');

      const makeNativeRow = (id, href, title) => {
        const row = document.createElement('div');
        row.setAttribute('data-testid', 'conversation-row-sidebar');
        if (!href) row.setAttribute('data-cascade-id', id);
        const link = document.createElement('a');
        link.href = href || ('/c/' + id);
        link.textContent = title;
        row.appendChild(link);
        nativeList.appendChild(row);
        return row;
      };

      const rcId = ${JSON.stringify(rcId)};
      const rowLocal = makeNativeRow('local-1', '', '本地任务会话');
      const rowRemote = makeNativeRow(rcId, '/c/rc%7Ehost1%7E11111111-2222-3333-4444-555555555555', '远端 SSH 会话');
      const rowFree = makeNativeRow('free-1', '', '未归类会话');

      shell.appendChild(nativeList);
      document.body.appendChild(shell);

      const diskProjects = [
        { id: 'proj-local', name: '本地项目', isOutsideOfProject: false, isCliProject: false, rehomeEligible: true },
        { id: 'outside-of-project', name: 'Outside of project', isOutsideOfProject: true, isCliProject: false, rehomeEligible: true }
      ];
      const summaries = {
        'local-1': { id: 'local-1', projectId: 'proj-local', annotations: { title: '本地任务会话' }, lastModifiedTime: Date.now() - 1000 },
        [rcId]: { id: rcId, projectId: 'remote-ssh-only-proj', annotations: { title: '远端 SSH 会话' }, lastModifiedTime: Date.now() - 2000 },
        'free-1': { id: 'free-1', projectId: 'outside-of-project', annotations: { title: '未归类会话' }, lastModifiedTime: Date.now() - 3000 }
      };

      let currentTheme = 'dark';
      let currentAccount = 'acct-a';
      let shareAcrossAccounts = true;
      const scopes = {
        shared: {
          sectionCollapsed: false,
          hideEmptyProjects: false,
          hideFiledFromNativeList: false,
          collapsedById: { 'outside-of-project': true },
          pinnedFolderIds: ['proj-local'],
          customFolders: [{ id: 'fld_shared01', name: '跨账号常用分组', parentProjectId: '', color: 'green' }],
          sessionFolderOverrides: {}
        },
        'acct-a': {
          sectionCollapsed: false,
          hideEmptyProjects: false,
          hideFiledFromNativeList: false,
          collapsedById: { 'outside-of-project': true },
          pinnedFolderIds: ['proj-local'],
          customFolders: [{ id: 'fld_only_a01', name: '账号A独有', parentProjectId: '', color: 'blue' }],
          sessionFolderOverrides: {}
        },
        'acct-b': {
          sectionCollapsed: false,
          hideEmptyProjects: false,
          hideFiledFromNativeList: false,
          collapsedById: { 'outside-of-project': true },
          pinnedFolderIds: [],
          customFolders: [{ id: 'fld_only_b01', name: '账号B独有', parentProjectId: '', color: 'amber' }],
          sessionFolderOverrides: {}
        }
      };

      const readScope = (acct) => {
        const key = shareAcrossAccounts ? 'shared' : (acct || 'acct-a');
        return { ...JSON.parse(JSON.stringify(scopes[key])), shareAcrossAccounts };
      };

      const ctrl = window.AGSidebarFolders.createSidebarFoldersController({
        document,
        window,
        getTheme: () => currentTheme,
        getLang: () => 'zh-CN',
        getAccountScopeKey: () => currentAccount,
        readSummaries: () => summaries,
        invokeAction: async (req) => {
          const acct = req.accountScopeKey || currentAccount;
          if (req.action === 'load') {
            await sleep(15);
            return { ok: true, projects: diskProjects, state: readScope(acct) };
          }
          if (req.action === 'save_state') {
            if (typeof req.shareAcrossAccounts === 'boolean') {
              shareAcrossAccounts = req.shareAcrossAccounts;
            }
            const key = shareAcrossAccounts ? 'shared' : (acct || 'acct-a');
            const st = scopes[key];
            if (typeof req.sectionCollapsed === 'boolean') st.sectionCollapsed = req.sectionCollapsed;
            if (typeof req.hideEmptyProjects === 'boolean') st.hideEmptyProjects = req.hideEmptyProjects;
            if (typeof req.hideFiledFromNativeList === 'boolean') st.hideFiledFromNativeList = req.hideFiledFromNativeList;
            return { ok: true, state: readScope(acct) };
          }
          return { ok: true, state: readScope(acct) };
        }
      });

      const readRowVis = (el) => ({
        attr: el.getAttribute('data-ag-sf-filed'),
        display: getComputedStyle(el).display
      });

      const countLines = (el) => {
        const range = document.createRange();
        range.selectNodeContents(el.firstChild);
        const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
        const ys = [];
        for (const r of rects) {
          if (!ys.some((y) => Math.abs(y - r.top) < 4)) ys.push(r.top);
        }
        return ys.length;
      };

      ctrl.mount();
      await sleep(50);

      const defaultVis = {
        local: readRowVis(rowLocal),
        remote: readRowVis(rowRemote),
        free: readRowVis(rowFree)
      };

      document.querySelector('[data-ag-sf-options="true"]').click();
      await sleep(40);
      const menu = document.querySelector('[data-testid="ag-sidebar-folders-menu"]');
      const rows = Array.from(menu.querySelectorAll('[role="menuitemcheckbox"]'));
      const darkMenuMetrics = {
        count: rows.length,
        overflowX: menu.scrollWidth > menu.clientWidth + 1,
        labels: rows.map((r) => r.querySelector('.ag-sf-menu-item-label').textContent),
        lineCounts: rows.map((r) => countLines(r.querySelector('.ag-sf-menu-item-label'))),
        checked: rows.map((r) => r.getAttribute('aria-checked')),
        theme: menu.getAttribute('data-theme')
      };

      currentTheme = 'light';
      document.documentElement.setAttribute('data-host-theme', 'light');
      window.dispatchEvent(new Event('ag-host-theme-palette-change'));
      await sleep(10);
      const lightMenuMetrics = {
        theme: menu.getAttribute('data-theme'),
        overflowX: menu.scrollWidth > menu.clientWidth + 1,
        lineCounts: rows.map((r) => countLines(r.querySelector('.ag-sf-menu-item-label')))
      };

      currentTheme = 'dark';
      document.documentElement.removeAttribute('data-host-theme');
      window.dispatchEvent(new Event('ag-host-theme-palette-change'));

      rows[0].click();
      await sleep(40);
      const afterEnableHideVis = {
        local: readRowVis(rowLocal),
        remote: readRowVis(rowRemote),
        free: readRowVis(rowFree)
      };

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await sleep(20);

      const headerToggle = document.querySelector('.ag-sf-header-toggle');
      headerToggle.click();
      const immediatelyAfterCollapseVis = {
        local: readRowVis(rowLocal),
        remote: readRowVis(rowRemote),
        free: readRowVis(rowFree)
      };

      headerToggle.click();
      const immediatelyAfterExpandVis = {
        local: readRowVis(rowLocal),
        remote: readRowVis(rowRemote),
        free: readRowVis(rowFree)
      };

      currentAccount = 'acct-b';
      ctrl.setAccountScopeKey('acct-b');
      const immediateDuringSharedSwitch = {
        hasSharedFolderImmediately: Boolean(document.querySelector('[data-ag-folder-row="fld_shared01"]')),
        hasPinnedProjectImmediately: Boolean(document.querySelector('[data-ag-folder-row="proj-local"] .ag-sf-pin-mark'))
      };
      await sleep(50);
      const afterSharedSwitchLoad = {
        hasSharedFolder: Boolean(document.querySelector('[data-ag-folder-row="fld_shared01"]')),
        hasPinnedProject: Boolean(document.querySelector('[data-ag-folder-row="proj-local"] .ag-sf-pin-mark'))
      };

      document.querySelector('[data-ag-sf-options="true"]').click();
      await sleep(30);
      const shareSwitchBtn = document.querySelector('[data-ag-sf-option="share-accounts"]');
      shareSwitchBtn.click();
      await sleep(50);
      const afterIsolateOnB = {
        checked: shareSwitchBtn.getAttribute('aria-checked'),
        hasFolderB: Boolean(document.querySelector('[data-ag-folder-row="fld_only_b01"]')),
        hasFolderA: Boolean(document.querySelector('[data-ag-folder-row="fld_only_a01"]'))
      };

      currentAccount = 'acct-a';
      ctrl.setAccountScopeKey('acct-a');
      await sleep(50);
      const afterIsolatedSwitchToA = {
        hasFolderA: Boolean(document.querySelector('[data-ag-folder-row="fld_only_a01"]')),
        hasFolderB: Boolean(document.querySelector('[data-ag-folder-row="fld_only_b01"]'))
      };

      shareSwitchBtn.click();
      await sleep(50);
      const afterReEnableShare = {
        checked: shareSwitchBtn.getAttribute('aria-checked'),
        hasSharedFolder: Boolean(document.querySelector('[data-ag-folder-row="fld_shared01"]'))
      };

      ctrl.dispose();
      return {
        defaultVis,
        darkMenuMetrics,
        lightMenuMetrics,
        afterEnableHideVis,
        immediatelyAfterCollapseVis,
        immediatelyAfterExpandVis,
        immediateDuringSharedSwitch,
        afterSharedSwitchLoad,
        afterIsolateOnB,
        afterIsolatedSwitchToA,
        afterReEnableShare
      };
    })()`);

    assert.equal(result.defaultVis.local.attr, null);
    assert.notEqual(result.defaultVis.local.display, 'none');
    assert.equal(result.defaultVis.remote.attr, null);
    assert.notEqual(result.defaultVis.remote.display, 'none');
    assert.equal(result.defaultVis.free.attr, null);
    assert.notEqual(result.defaultVis.free.display, 'none');

    assert.equal(result.darkMenuMetrics.count, 3);
    assert.equal(result.darkMenuMetrics.overflowX, false);
    assert.deepEqual(result.darkMenuMetrics.lineCounts, [1, 1, 1]);
    assert.deepEqual(result.darkMenuMetrics.checked, ['false', 'false', 'true']);
    assert.equal(result.darkMenuMetrics.labels[2], '跨账号共享置顶与文件夹布局');
    assert.equal(result.lightMenuMetrics.theme, 'light');
    assert.equal(result.lightMenuMetrics.overflowX, false);
    assert.deepEqual(result.lightMenuMetrics.lineCounts, [1, 1, 1]);

    assert.equal(result.afterEnableHideVis.local.attr, 'true');
    assert.equal(result.afterEnableHideVis.local.display, 'none');
    assert.equal(result.afterEnableHideVis.remote.attr, null);
    assert.notEqual(result.afterEnableHideVis.remote.display, 'none');
    assert.equal(result.afterEnableHideVis.free.attr, null);
    assert.notEqual(result.afterEnableHideVis.free.display, 'none');

    assert.equal(
      result.immediatelyAfterCollapseVis.local.attr,
      null,
      'Collapsing Project Folders must immediately unhide native rows on the same click'
    );
    assert.notEqual(result.immediatelyAfterCollapseVis.local.display, 'none');
    assert.notEqual(result.immediatelyAfterCollapseVis.remote.display, 'none');

    assert.equal(result.immediatelyAfterExpandVis.local.attr, 'true');
    assert.equal(result.immediatelyAfterExpandVis.local.display, 'none');
    assert.equal(result.immediatelyAfterExpandVis.remote.attr, null);
    assert.notEqual(result.immediatelyAfterExpandVis.remote.display, 'none');

    assert.equal(result.immediateDuringSharedSwitch.hasSharedFolderImmediately, true);
    assert.equal(result.immediateDuringSharedSwitch.hasPinnedProjectImmediately, true);
    assert.equal(result.afterSharedSwitchLoad.hasSharedFolder, true);
    assert.equal(result.afterSharedSwitchLoad.hasPinnedProject, true);

    assert.equal(result.afterIsolateOnB.checked, 'false');
    assert.equal(result.afterIsolateOnB.hasFolderB, true);
    assert.equal(result.afterIsolateOnB.hasFolderA, false);

    assert.equal(result.afterIsolatedSwitchToA.hasFolderA, true);
    assert.equal(result.afterIsolatedSwitchToA.hasFolderB, false);

    assert.equal(result.afterReEnableShare.checked, 'true');
    assert.equal(result.afterReEnableShare.hasSharedFolder, true);

    t.diagnostic(
      JSON.stringify({
        defaultAllVisible: true,
        darkSwitchLines: result.darkMenuMetrics.lineCounts,
        lightSwitchLines: result.lightMenuMetrics.lineCounts,
        darkMenuOverflowX: result.darkMenuMetrics.overflowX,
        lightMenuOverflowX: result.lightMenuMetrics.overflowX,
        remoteVisibleWhenHideFiledOn: result.afterEnableHideVis.remote.display !== 'none',
        nativeRestoredOnSameClickCollapse:
          result.immediatelyAfterCollapseVis.local.display !== 'none',
        nativeRehiddenOnSameClickExpand: result.immediatelyAfterExpandVis.local.display === 'none',
        sharedSwitchZeroFlash: result.immediateDuringSharedSwitch.hasSharedFolderImmediately
      })
    );
  }
);
