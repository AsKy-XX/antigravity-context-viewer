'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const accountsMod = require('../lib/meter-accounts');
const collector = require('../lib/meter-collector');
const storage = require('../lib/meter-storage');
const safeGuard = require('../lib/safe-delete-guard');
const retention = require('../lib/storage-retention');
const { createIdeBridge } = require('../lib/ide-bridge');

function makeTempDir(t, prefix = 'acv-w72-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  if (t && typeof t.after === 'function') {
    t.after(() => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    });
  }
  return dir;
}

function findBrowserExecutable() {
  const envCandidates = [
    process.env.CHROME_PATH,
    process.env.EDGE_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH
  ].filter(Boolean);
  const winCandidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
        ]
      : [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/google-chrome'
        ];
  for (const cand of [...envCandidates, ...winCandidates]) {
    if (cand && fs.existsSync(cand)) return cand;
  }
  return '';
}

function countOrdinaryJsCommentsLexical(src) {
  let count = 0;
  let i = 0;
  const n = src.length;
  let prevNonWs = '';
  let lastWord = '';
  const regexPrevKeywords = new Set([
    'return',
    'case',
    'throw',
    'in',
    'instanceof',
    'typeof',
    'void',
    'delete',
    'new',
    'yield',
    'await',
    'of',
    'do',
    'else'
  ]);
  function canStartRegex() {
    if (!prevNonWs) return true;
    if ('([{=,:;!?&|+-*%^~<>'.includes(prevNonWs)) return true;
    if (regexPrevKeywords.has(lastWord)) return true;
    return false;
  }
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "'" || ch === '"') {
      const q = ch;
      i += 1;
      while (i < n) {
        const c = src[i];
        i += 1;
        if (c === '\\' && i < n) {
          i += 1;
          continue;
        }
        if (c === q) break;
      }
      prevNonWs = q;
      lastWord = '';
      continue;
    }
    if (ch === '`') {
      i += 1;
      const stack = [];
      while (i < n) {
        const c = src[i];
        if (stack.length === 0) {
          if (c === '\\' && i + 1 < n) {
            i += 2;
            continue;
          }
          if (c === '$' && src[i + 1] === '{') {
            i += 2;
            stack.push(1);
            continue;
          }
          i += 1;
          if (c === '`') break;
        } else {
          if (c === "'" || c === '"') {
            const q = c;
            i += 1;
            while (i < n) {
              const cc = src[i];
              i += 1;
              if (cc === '\\' && i < n) {
                i += 1;
                continue;
              }
              if (cc === q) break;
            }
            continue;
          }
          if (c === '{') {
            stack[stack.length - 1] += 1;
            i += 1;
            continue;
          }
          if (c === '}') {
            stack[stack.length - 1] -= 1;
            i += 1;
            if (stack[stack.length - 1] === 0) stack.pop();
            continue;
          }
          i += 1;
        }
      }
      prevNonWs = '`';
      lastWord = '';
      continue;
    }
    if (ch === '/' && next === '/') {
      const start = i;
      while (i < n && src[i] !== '\n') i += 1;
      const raw = src.slice(start, i);
      if (!/@ag-ide-exclude-(?:start|end):/.test(raw)) count += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      const raw = src.slice(start, i);
      if (!/@INSERT_|@ag-ide-exclude-/.test(raw)) count += 1;
      continue;
    }
    if (ch === '/' && canStartRegex()) {
      i += 1;
      let inClass = false;
      while (i < n) {
        const c = src[i];
        i += 1;
        if (c === '\\' && i < n) {
          i += 1;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) break;
      }
      while (i < n && /[a-z]/i.test(src[i])) i += 1;
      prevNonWs = '/';
      lastWord = '';
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let w = '';
      while (i < n && /[A-Za-z0-9_$]/.test(src[i])) {
        w += src[i];
        i += 1;
      }
      prevNonWs = w[w.length - 1];
      lastWord = w;
      continue;
    }
    if (!/\s/.test(ch)) {
      prevNonWs = ch;
      lastWord = '';
    }
    i += 1;
  }
  return count;
}

test('W72-P0-1: cross-process encrypted vault routing, Electron-to-native migration, and fail-closed pure Node guard', (t) => {
  const dir = makeTempDir(t, 'acv-w72-vault-');
  const stateDir = path.join(dir, 'state');
  const agDir = path.join(dir, 'ag');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(agDir, { recursive: true });

  const dpapiPrefix = 'DPAPI_MOCK_V1:';
  let dpapiProtectCalls = 0;
  let dpapiUnprotectCalls = 0;
  const mockDpapi = {
    dpapiProtect: (buf) => {
      dpapiProtectCalls += 1;
      return Buffer.from(dpapiPrefix + Buffer.from(buf).toString('base64'), 'utf8').toString(
        'base64'
      );
    },
    dpapiUnprotect: (b64) => {
      dpapiUnprotectCalls += 1;
      const decoded = Buffer.from(String(b64), 'base64').toString('utf8');
      if (!decoded.startsWith(dpapiPrefix)) {
        throw new Error('DPAPI_WRONG_BACKEND');
      }
      return Buffer.from(decoded.slice(dpapiPrefix.length), 'base64');
    }
  };

  const elecPrefix = 'ELEC_SAFE_V1:';
  const mockSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (str) => Buffer.from(elecPrefix + String(str), 'utf8'),
    decryptString: (buf) => {
      const s = Buffer.from(buf).toString('utf8');
      if (!s.startsWith(elecPrefix)) {
        throw new Error('SAFESTORAGE_WRONG_BACKEND');
      }
      return s.slice(elecPrefix.length);
    }
  };

  const creds = {
    'alice@example.com': {
      accessToken: 'ya29.a0W72_CROSS_PROCESS_ACCESS_TOKEN',
      refreshToken: '1//0gW72_CROSS_PROCESS_REFRESH_TOKEN',
      idToken: ''
    }
  };

  const dpapiEnv = accountsMod.encryptCredentialsVaultEnvelope(creds, {
    platform: 'win32',
    ...mockDpapi
  });
  assert.equal(dpapiEnv.backend, 'win32-dpapi');
  assert.equal(dpapiProtectCalls, 1);

  const decryptedInElectron = accountsMod.decryptCredentialsVaultEnvelope(dpapiEnv, {
    platform: 'win32',
    safeStorage: mockSafeStorage,
    ...mockDpapi
  });
  assert.equal(
    decryptedInElectron['alice@example.com'].refreshToken,
    '1//0gW72_CROSS_PROCESS_REFRESH_TOKEN'
  );
  assert.equal(dpapiUnprotectCalls, 1);

  const legacyElecEnv = accountsMod.encryptCredentialsVaultEnvelope(creds, {
    platform: 'win32',
    safeStorage: mockSafeStorage,
    ...mockDpapi
  });
  assert.equal(legacyElecEnv.backend, 'electron-safeStorage');

  assert.throws(
    () =>
      accountsMod.decryptCredentialsVaultEnvelope(legacyElecEnv, {
        platform: 'win32',
        ...mockDpapi
      }),
    (err) => err && err.code === accountsMod.ERR_VAULT_BACKEND_REQUIRES_ELECTRON
  );

  const vaultPath = path.join(stateDir, accountsMod.CREDENTIALS_VAULT_FILENAME);
  fs.writeFileSync(vaultPath, JSON.stringify(legacyElecEnv, null, 2), 'utf8');
  const legacyStorePath = path.join(stateDir, 'accounts_v1.json');
  fs.writeFileSync(
    legacyStorePath,
    JSON.stringify({
      version: 1,
      activeAccountEmail: 'alice@example.com',
      accounts: {
        'alice@example.com': {
          email: 'alice@example.com',
          accountScopeKey: accountsMod.buildAccountScopeKey('alice@example.com'),
          credential: { vaultBacked: true, hasAccessToken: true, hasRefreshToken: true }
        }
      }
    }),
    'utf8'
  );

  const nodeLockedMgr = accountsMod.createAccountsManager({
    stateDir,
    agDir,
    vaultPlatform: 'win32',
    ...mockDpapi
  });
  const lockedStore = nodeLockedMgr.loadStore();
  assert.equal(lockedStore._vaultDecryptFailed, true);
  nodeLockedMgr.saveStore(lockedStore);
  const preservedEnv = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
  assert.equal(preservedEnv.backend, 'electron-safeStorage');

  const electronMgr = accountsMod.createAccountsManager({
    stateDir,
    agDir,
    vaultPlatform: 'win32',
    safeStorage: mockSafeStorage,
    ...mockDpapi
  });
  const migratedStore = electronMgr.loadStore();
  assert.equal(
    migratedStore.accounts['alice@example.com'].credential.refreshToken,
    '1//0gW72_CROSS_PROCESS_REFRESH_TOKEN'
  );
  const migratedEnv = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
  assert.equal(migratedEnv.backend, 'win32-dpapi');

  const nodeAfterMigrationMgr = accountsMod.createAccountsManager({
    stateDir,
    agDir,
    vaultPlatform: 'win32',
    ...mockDpapi
  });
  const recoveredStore = nodeAfterMigrationMgr.loadStore();
  assert.equal(
    recoveredStore.accounts['alice@example.com'].credential.refreshToken,
    '1//0gW72_CROSS_PROCESS_REFRESH_TOKEN'
  );

  let keychainStored = '';
  const darwinEnv = accountsMod.encryptCredentialsVaultEnvelope(creds, {
    platform: 'darwin',
    keychainLookup: () => keychainStored,
    keychainStore: (k) => {
      keychainStored = k;
    }
  });
  assert.equal(darwinEnv.backend, 'darwin-keychain');
  const darwinDec = accountsMod.decryptCredentialsVaultEnvelope(darwinEnv, {
    platform: 'darwin',
    safeStorage: mockSafeStorage,
    keychainLookup: () => keychainStored
  });
  assert.equal(darwinDec['alice@example.com'].accessToken, 'ya29.a0W72_CROSS_PROCESS_ACCESS_TOKEN');

  let libsecretStored = '';
  const linuxEnv = accountsMod.encryptCredentialsVaultEnvelope(creds, {
    platform: 'linux',
    libsecretLookup: () => libsecretStored,
    libsecretStore: (k) => {
      libsecretStored = k;
    }
  });
  assert.equal(linuxEnv.backend, 'linux-libsecret');
  const linuxDec = accountsMod.decryptCredentialsVaultEnvelope(linuxEnv, {
    platform: 'linux',
    safeStorage: mockSafeStorage,
    libsecretLookup: () => libsecretStored
  });
  assert.equal(linuxDec['alice@example.com'].accessToken, 'ya29.a0W72_CROSS_PROCESS_ACCESS_TOKEN');
});

test('W72-P0-2: same-millisecond external mutation of accounts_v1.json is detected via _legacySync fingerprint', (t) => {
  const dir = makeTempDir(t, 'acv-w72-sync-');
  const stateDir = path.join(dir, 'state');
  const agDir = path.join(dir, 'ag');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(agDir, { recursive: true });

  const mgr = accountsMod.createAccountsManager({
    stateDir,
    agDir,
    vaultCrypto: {
      backend: 'mock-w72',
      wrapMasterKey: (buf) => Buffer.from(buf).toString('base64'),
      unwrapMasterKey: (b64) => Buffer.from(String(b64), 'base64')
    }
  });
  const st = mgr.loadStore();
  st.activeAccountEmail = 'u@example.com';
  st.accounts['u@example.com'] = {
    email: 'u@example.com',
    accountScopeKey: accountsMod.buildAccountScopeKey('u@example.com'),
    credential: {
      accessToken: 'ya29.a0W72_SAME_MS_TOKEN',
      refreshToken: '1//0gW72_SAME_MS_REFRESH',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      idToken: ''
    }
  };
  st.autoSwitch = {
    ...st.autoSwitch,
    enabled: true,
    poolKey: 'shared_gemini_main',
    windowKey: '5h',
    thresholdPct: 20
  };
  mgr.saveStore(st);

  const legacyPath = path.join(stateDir, 'accounts_v1.json');
  const statePath = path.join(stateDir, accountsMod.ACCOUNTS_STATE_FILENAME);
  const stateStatBefore = fs.statSync(statePath);

  const mutated = JSON.parse(fs.readFileSync(legacyPath, 'utf8'));
  mutated.autoSwitch.thresholdPct = 42;
  fs.writeFileSync(legacyPath, JSON.stringify(mutated), 'utf8');
  fs.utimesSync(legacyPath, stateStatBefore.atime, stateStatBefore.mtime);

  const reloaded = mgr.loadStore();
  assert.equal(reloaded.autoSwitch.thresholdPct, 42);
  assert.equal(
    reloaded.accounts['u@example.com'].credential.refreshToken,
    '1//0gW72_SAME_MS_REFRESH'
  );
});

test('W72-P0-3: Sidecar panel allowlist and VS Code IDE bridge expose all PR #609 and PR #607 routes', async (t) => {
  const sidecarUrl = pathToFileURL(path.join(ROOT, 'sidecars', 'panel', 'main.mjs')).href;
  const sidecarMod = await import(sidecarUrl);

  for (const route of [
    '/session-storage-preview-impact',
    '/ledger-details-page',
    '/ledger-claim-single-account',
    '/ls-health-alert-state',
    '/check-ls-health',
    '/verify-pending-send'
  ]) {
    assert.equal(
      sidecarMod.ALLOWED_SIDECAR_INVOKE_ROUTES.has(route),
      true,
      `ALLOWED_SIDECAR_INVOKE_ROUTES missing ${route}`
    );
  }
  assert.equal(sidecarMod.SIDECAR_READ_ONLY_INVOKE_ROUTES.has('/ledger-details-page'), true);
  assert.equal(
    sidecarMod.SIDECAR_READ_ONLY_INVOKE_ROUTES.has('/session-storage-preview-impact'),
    false
  );
  assert.equal(
    sidecarMod.SIDECAR_READ_ONLY_INVOKE_ROUTES.has('/ledger-claim-single-account'),
    false
  );

  const dir = makeTempDir(t, 'acv-w72-ide-');
  const agDir = path.join(dir, 'ag');
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(agDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const bridge = createIdeBridge({
    agDir,
    stateDir,
    queryLedgerDetailsPage: async (opts) => ({
      ok: true,
      kind: opts.kind,
      page: opts.page,
      items: [{ callId: 'ide-page-1' }],
      total: 1,
      complete: true
    }),
    claimSingleAccountUnattributedHistoryAsync: async (opts) => ({
      ok: true,
      eligible: true,
      dryRun: opts.dryRun,
      totalClaimableCount: 3,
      totalClaimableTokens: 900
    })
  });
  try {
    const pageRes = await bridge.dispatch('/ledger-details-page', {
      kind: 'speedRecords',
      page: 1,
      pageSize: 50
    });
    assert.equal(pageRes.ok, true);
    assert.equal(pageRes.kind, 'speedRecords');
    assert.equal(pageRes.items.length, 1);

    const claimDry = await bridge.dispatch('/ledger-claim-single-account', { dryRun: true });
    assert.equal(claimDry.ok, true);
    assert.equal(claimDry.dryRun, true);
    assert.equal(claimDry.totalClaimableCount, 3);
  } finally {
    bridge.dispose();
  }
});

test('W72-P1-1: single-account claim checks cold archive for foreign accounts, claims and rolls back both hot and cold archives asynchronously', async (t) => {
  const dir = makeTempDir(t, 'acv-w72-cold-claim-');
  const agDir = path.join(dir, 'ag');
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(agDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const soleEmail = 'sole@example.com';
  const soleScope = accountsMod.buildAccountScopeKey(soleEmail);
  const foreignScope = accountsMod.buildAccountScopeKey('other@example.com');
  const ledgerJsonPath = path.join(agDir, 'pricing_ledger_v1.json');
  const coldPath = storage.getPricingLedgerColdArchivePath(ledgerJsonPath);

  const singleStore = {
    version: 1,
    activeAccountEmail: soleEmail,
    accounts: {
      [soleEmail]: {
        email: soleEmail,
        accountScopeKey: soleScope
      }
    },
    deletedAccounts: {},
    accountSessions: [
      {
        email: soleEmail,
        accountScopeKey: soleScope,
        startAtMs: Date.parse('2026-10-01T00:00:00Z'),
        endAtMs: null,
        evidence: 'initial_detect'
      }
    ],
    accountTopology: {
      distinctRealEmails: [soleEmail],
      deletedScopeKeys: [],
      firstMultiAccountAtMs: null,
      switchEventCount: 0
    }
  };
  fs.writeFileSync(
    path.join(stateDir, 'accounts_state_v1.json'),
    JSON.stringify(singleStore),
    'utf8'
  );

  const hotRec = storage.upsertSqliteLedgerCallsSync(ledgerJsonPath, {
    upserts: [
      {
        key: 'hot-unattr-1',
        value: {
          callId: 'hot-unattr-1',
          responseId: 'resp-hot-1',
          cascadeId: 'cas-hot-1',
          source: 'desktop',
          model: 'gemini-4-neon',
          inputTokens: 100,
          outputTokens: 50,
          totalTokens: 150,
          date: '2026-12-20',
          timestamp: Date.parse('2026-12-20T10:00:00Z'),
          accountScopeKey: 'unattributed',
          accountAttributionConfidence: 'unattributed'
        }
      }
    ],
    deletes: []
  });
  assert.equal(hotRec.ok, true);

  const DatabaseSync = storage.resolveSqliteDatabaseSync();
  const coldDbSeed = new DatabaseSync(coldPath);
  try {
    coldDbSeed.exec(`
      CREATE TABLE IF NOT EXISTS ledger_meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS calls (
        call_key TEXT PRIMARY KEY,
        response_id TEXT,
        cascade_id_lower TEXT,
        step_index INTEGER,
        source TEXT,
        account_scope_key TEXT,
        date TEXT,
        timestamp INTEGER,
        model_exact_id TEXT,
        payload TEXT NOT NULL,
        input_tokens INTEGER,
        cache_read_tokens INTEGER,
        output_tokens INTEGER,
        cost_usd REAL,
        cache_saved_usd REAL,
        allow_stored_cost INTEGER,
        is_in_flight INTEGER,
        fast_eligible INTEGER,
        pricing_date TEXT
      );
      INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('schema_version', '2');
    `);
    const coldCall = {
      callId: 'cold-unattr-1',
      responseId: 'resp-cold-1',
      cascadeId: 'cas-cold-1',
      source: 'desktop',
      model: 'gemini-4-neon',
      inputTokens: 200,
      outputTokens: 100,
      totalTokens: 300,
      date: '2026-08-15',
      timestamp: Date.parse('2026-08-15T10:00:00Z'),
      accountScopeKey: 'unattributed',
      accountAttributionConfidence: 'unattributed'
    };
    const foreignCall = {
      callId: 'cold-foreign-1',
      responseId: 'resp-cold-foreign',
      cascadeId: 'cas-cold-2',
      source: 'desktop',
      model: 'gemini-4-neon',
      inputTokens: 50,
      outputTokens: 50,
      totalTokens: 100,
      date: '2026-08-16',
      timestamp: Date.parse('2026-08-16T10:00:00Z'),
      accountScopeKey: foreignScope,
      accountAttributionConfidence: 'explicit_account_email'
    };
    const ins = coldDbSeed.prepare(
      'INSERT INTO calls (call_key, response_id, source, account_scope_key, date, timestamp, payload, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    ins.run(
      'cold-unattr-1',
      'resp-cold-1',
      'desktop',
      'unattributed',
      '2026-08-15',
      coldCall.timestamp,
      JSON.stringify(coldCall),
      200,
      100
    );
    ins.run(
      'cold-foreign-1',
      'resp-cold-foreign',
      'desktop',
      foreignScope,
      '2026-08-16',
      foreignCall.timestamp,
      JSON.stringify(foreignCall),
      50,
      50
    );
  } finally {
    coldDbSeed.close();
  }

  const blockedElig = collector.evaluateSingleAccountClaimEligibility({
    store: singleStore,
    agDir,
    stateDir
  });
  assert.equal(blockedElig.eligible, false);
  assert.equal(
    blockedElig.failedChecks.some((c) =>
      c.includes('cold_archive_calls_table_contains_other_accounts')
    ),
    true
  );

  const coldDbClean = new DatabaseSync(coldPath);
  try {
    coldDbClean.prepare("DELETE FROM calls WHERE call_key = 'cold-foreign-1'").run();
  } finally {
    coldDbClean.close();
  }

  const claimRes = await collector.claimSingleAccountUnattributedHistoryAsync({
    store: singleStore,
    agDir,
    stateDir,
    dryRun: false
  });
  assert.equal(claimRes.ok, true, claimRes.error);
  assert.equal(claimRes.hotClaimableCount, 1);
  assert.equal(claimRes.coldClaimableCount, 1);
  assert.equal(claimRes.totalClaimableCount, 2);
  assert.equal(claimRes.totalClaimableTokens, 450);
  assert.ok(claimRes.deltaRollbackPath && fs.existsSync(claimRes.deltaRollbackPath));

  const coldAfterClaim = storage.lookupSqliteColdArchiveCallsSync(ledgerJsonPath, {
    keys: ['cold-unattr-1']
  });
  assert.equal(coldAfterClaim.calls['cold-unattr-1'].accountScopeKey, soleScope);

  const auditAfter = collector.auditLedgerIntegritySync({ agDir, stateDir });
  assert.equal(auditAfter.coldArchiveExists, true);
  assert.equal(auditAfter.coldArchiveQuickCheckOk, true);
  assert.equal(auditAfter.coldArchiveTotalCalls, 1);
  assert.equal(auditAfter.coldArchiveRollupParityOk, true);

  const rbRes = collector.rollbackLedgerRepairDelta(claimRes.deltaRollbackPath, { agDir });
  assert.equal(rbRes.ok, true, rbRes.error);
  assert.equal(rbRes.hotRestoredCount, 1);
  assert.equal(rbRes.coldRestoredCount, 1);
  assert.equal(rbRes.restoredCount, 2);

  const hotAfterRb = storage.lookupSqliteLedgerCallsSync(ledgerJsonPath, {
    keys: ['hot-unattr-1']
  });
  const coldAfterRb = storage.lookupSqliteColdArchiveCallsSync(ledgerJsonPath, {
    keys: ['cold-unattr-1']
  });
  assert.equal(hotAfterRb.calls['hot-unattr-1'].accountScopeKey, 'unattributed');
  assert.equal(coldAfterRb.calls['cold-unattr-1'].accountScopeKey, 'unattributed');
});

test('W72-P1-2: token_history_archive_v2.json and token_history_archive.json (+ .bak/.tmp) are permanently protected from GC and deletion', (t) => {
  const dir = makeTempDir(t, 'acv-w72-archive-guard-');
  const agDir = path.join(dir, 'ag');
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(agDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const protectedNames = [
    'token_history_archive_v2.json',
    'token_history_archive_v2.bak.json',
    'token_history_archive_v2.json.tmp',
    'token_history_archive.json',
    'token_history_archive.bak.json',
    'token_history_archive.json.tmp'
  ];
  for (const fn of protectedNames) {
    const abs = path.join(agDir, fn);
    fs.writeFileSync(abs, '{"version":2}', 'utf8');
    assert.throws(
      () => safeGuard.assertNotProtectedCoreAsset(abs),
      (err) => err && err.code === safeGuard.ERR_PROTECTED_ASSET_BLOCKED,
      `${fn} must throw ERR_PROTECTED_ASSET_BLOCKED`
    );
  }

  const scan = retention.scanRetentionCandidates({ agDir, stateDir });
  const protectedLabels = new Set(scan.protectedCoreAssets.map((a) => a.label));
  assert.equal(protectedLabels.has('token_history_archive_v2.json'), true);
  assert.equal(protectedLabels.has('token_history_archive.json'), true);

  for (const sub of Object.values(scan.subcategories)) {
    for (const item of sub.items) {
      assert.equal(
        /token_history_archive/i.test(item.name || ''),
        false,
        `Retention scanner must never propose deleting ${item.name}`
      );
    }
  }
});

test('W72-P1-3 & P2-1: real Chromium 6-palette 4-polarity contrast >= 4.5:1, standalone style injection, DOM ownership, focus trap and Escape focus restore', async (t) => {
  const browserExe = findBrowserExecutable();
  if (!browserExe) {
    t.skip('No local Chromium/Edge executable');
    return;
  }
  const userDataDir = makeTempDir(t, 'acv-w72-cdp-');
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><button id="opener-btn" type="button">Open</button><script src="/ui.js"></script><script src="/fb.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/ui.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'session-storage-ui.js'), 'utf8'));
      return;
    }
    if (req.url === '/fb.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      const fbSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'ui-feedback.js'), 'utf8');
      res.end(
        `window.__fbMod = { exports: {} }; (function(module, exports) {\n${fbSrc}\n})(window.__fbMod, window.__fbMod.exports);`
      );
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  let proc = null;
  let ws = null;
  try {
    proc = spawn(
      browserExe,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        `http://127.0.0.1:${port}/`
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('CDP startup timeout')), 15000);
      const onData = (chunk) => {
        buf += String(chunk);
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      };
      proc.stderr.on('data', onData);
      proc.stdout.on('data', onData);
    });
    const listUrl = wsUrl
      .replace(/^ws:\/\//, 'http://')
      .replace(/\/devtools\/browser\/.*$/, '/json/list');
    const targets = await new Promise((resolve, reject) => {
      http
        .get(listUrl, (r) => {
          let data = '';
          r.on('data', (c) => {
            data += c;
          });
          r.on('end', () => {
            try {
              resolve(JSON.parse(data));
            } catch (e) {
              reject(e);
            }
          });
        })
        .on('error', reject);
    });
    const pageTarget =
      targets.find((x) => x.type === 'page' && x.webSocketDebuggerUrl) || targets[0];
    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    let nextId = 1;
    const sendCdp = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        const onMsg = (ev) => {
          const msg = JSON.parse(String(ev.data));
          if (msg.id === id) {
            ws.removeEventListener('message', onMsg);
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result);
          }
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });

    await sendCdp('Runtime.enable');
    const evalRes = await sendCdp('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        for (let w = 0; w < 100 && (!window.__AGSessionStorageUi || typeof window.__fbMod?.exports?.showFeedbackToast !== 'function'); w += 1) {
          await new Promise((r) => setTimeout(r, 25));
        }
        const palettes = [
          { name: 'stock-dark', tone: 'dark', vars: { '--ag-panel-popover-bg': '#18191e', '--ag-panel-popover-fg': '#f4f4f6', '--ag-host-bg': '#18191e', '--ag-host-fg': '#f4f4f6', '--ag-host-border': 'rgba(255,255,255,0.14)', '--ag-panel-row-bg': '#242730' } },
          { name: 'nord-warm-dark', tone: 'dark', vars: { '--ag-panel-popover-bg': '#3b4252', '--ag-panel-popover-fg': '#eceff4', '--ag-host-bg': '#2e3440', '--ag-host-fg': '#eceff4', '--ag-host-border': 'rgba(236,239,244,0.18)', '--ag-panel-row-bg': '#434c5e' } },
          { name: 'boundary-mid-dark', tone: 'dark', vars: { '--ag-panel-popover-bg': '#4a5060', '--ag-panel-popover-fg': '#f8fafc', '--ag-host-bg': '#4a5060', '--ag-host-fg': '#f8fafc', '--ag-host-border': 'rgba(248,250,252,0.2)', '--ag-panel-row-bg': '#555c6e' } },
          { name: 'stock-light', tone: 'light', vars: { '--ag-panel-popover-bg': '#ffffff', '--ag-panel-popover-fg': '#18181b', '--ag-host-bg': '#ffffff', '--ag-host-fg': '#18181b', '--ag-host-border': 'rgba(15,23,42,0.14)', '--ag-panel-row-bg': '#f4f4f5' } },
          { name: 'solarized-warm-light', tone: 'light', vars: { '--ag-panel-popover-bg': '#fdf6e3', '--ag-panel-popover-fg': '#2e3c43', '--ag-host-bg': '#fdf6e3', '--ag-host-fg': '#2e3c43', '--ag-host-border': 'rgba(46,60,67,0.18)', '--ag-panel-row-bg': '#eee8d5' } },
          { name: 'boundary-mid-light', tone: 'light', vars: { '--ag-panel-popover-bg': '#d6d3d1', '--ag-panel-popover-fg': '#1c1917', '--ag-host-bg': '#d6d3d1', '--ag-host-fg': '#1c1917', '--ag-host-border': 'rgba(28,25,23,0.22)', '--ag-panel-row-bg': '#e7e5e4' } }
        ];
        const parseRgb = (str) => {
          const m = String(str || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/i);
          if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
          const sm = String(str || '').match(/color\\(srgb\\s+([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)/i);
          if (sm) return [Math.round(Number(sm[1]) * 255), Math.round(Number(sm[2]) * 255), Math.round(Number(sm[3]) * 255)];
          return null;
        };
        const relLum = ([r, g, b]) => {
          const f = (x) => { const s = x / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const contrast = (c1, c2) => {
          const a = parseRgb(c1), b = parseRgb(c2);
          if (!a || !b) return 0;
          const l1 = relLum(a), l2 = relLum(b);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };

        const openerBtn = document.getElementById('opener-btn');
        openerBtn.focus();

        let parentEscapeFired = false;
        const onParentEscape = (ev) => {
          if (ev.key === 'Escape') parentEscapeFired = true;
        };
        document.addEventListener('keydown', onParentEscape, false);

        const modalPromise = window.__AGSessionStorageUi.createSafeDeleteConfirmModal({
          document,
          window,
          lang: 'zh-CN',
          theme: 'dark',
          preview: {
            category: 'composerDrafts',
            mode: 'orphans',
            itemCount: 15,
            reclaimableBytes: 4096,
            requiresElevatedWarning: true,
            reversible: true,
            untouchedGuarantees: ['pricing_ledger_v1.sqlite', 'token_history_archive_v2.json']
          }
        });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const styleInjected = Boolean(document.getElementById(window.__AGSessionStorageUi.SAFE_DELETE_MODAL_STYLE_ID));
        const modalEl = document.getElementById('ag-safe-delete-confirm-modal');
        const ownership = {
          wsOwned: modalEl?.getAttribute('data-ag-ws-owned'),
          meterUi: modalEl?.getAttribute('data-ag-meter-ui'),
          pluginI18n: modalEl?.getAttribute('data-ag-plugin-i18n')
        };

        window.__fbMod.exports.showFeedbackToast('W72 Toast Check', { tone: 'ok', document, durationMs: 3000 });
        const toastEl = document.getElementById('ag-global-feedback-toast');
        const toastOwnership = {
          wsOwned: toastEl?.getAttribute('data-ag-ws-owned'),
          meterUi: toastEl?.getAttribute('data-ag-meter-ui')
        };

        const cancelBtn = document.getElementById('ag-safe-delete-cancel-btn');
        const confirmBtn = document.getElementById('ag-safe-delete-confirm-btn');
        confirmBtn.focus();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
        const trappedForwardId = document.activeElement?.id || '';
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
        const trappedBackwardId = document.activeElement?.id || '';

        const paletteResults = [];
        for (const p of palettes) {
          document.documentElement.setAttribute('data-ag-popover-tone', p.tone);
          for (const [k, v] of Object.entries(p.vars)) {
            document.documentElement.style.setProperty(k, v);
          }
          window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change', { detail: { tone: p.tone } }));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const dialog = modalEl.querySelector('.ag-sdm-dialog');
          const warn = modalEl.querySelector('[data-testid="ag-safe-delete-elevated-warn"]');
          const safeBox = modalEl.querySelector('.ag-sdm-safe-box');
          const dangerBtn = modalEl.querySelector('.ag-sdm-btn.is-danger');
          const dCs = getComputedStyle(dialog);
          const wCs = getComputedStyle(warn);
          const sCs = getComputedStyle(safeBox);
          const bCs = getComputedStyle(dangerBtn);
          paletteResults.push({
            name: p.name,
            modalTheme: modalEl.getAttribute('data-theme'),
            dialogBg: dCs.backgroundColor,
            dialogRatio: contrast(dCs.color, dCs.backgroundColor),
            warnRatio: contrast(wCs.color, wCs.backgroundColor),
            safeBoxRatio: contrast(sCs.color, sCs.backgroundColor),
            dangerBtnRatio: contrast(bCs.color, bCs.backgroundColor)
          });
        }

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        const modalOutcome = await modalPromise;
        const restoredFocusId = document.activeElement?.id || '';
        document.removeEventListener('keydown', onParentEscape, false);

        return {
          styleInjected,
          ownership,
          toastOwnership,
          trappedForwardId,
          trappedBackwardId,
          parentEscapeFired,
          modalOutcome,
          restoredFocusId,
          paletteResults
        };
      })()`
    });

    assert.equal(
      evalRes?.exceptionDetails,
      undefined,
      `Chromium eval exception: ${JSON.stringify(evalRes?.exceptionDetails || null)}`
    );
    const out = evalRes?.result?.value;
    assert.ok(out, 'Chromium evaluation must return results');
    assert.equal(out.styleInjected, true);
    assert.equal(out.ownership.wsOwned, 'true');
    assert.equal(out.ownership.meterUi, 'true');
    assert.equal(out.ownership.pluginI18n, 'true');
    assert.equal(out.toastOwnership.wsOwned, 'true');
    assert.equal(out.toastOwnership.meterUi, 'true');
    assert.equal(out.trappedForwardId, 'ag-safe-delete-cancel-btn');
    assert.equal(out.trappedBackwardId, 'ag-safe-delete-confirm-btn');
    assert.equal(out.parentEscapeFired, false);
    assert.equal(out.modalOutcome.reason, 'escape');
    assert.equal(out.restoredFocusId, 'opener-btn');
    assert.equal(out.paletteResults.length, 6);

    for (const r of out.paletteResults) {
      assert.ok(r.dialogRatio >= 4.5, `${r.name} dialog contrast ${r.dialogRatio}`);
      assert.ok(r.warnRatio >= 4.5, `${r.name} warn banner contrast ${r.warnRatio}`);
      assert.ok(r.safeBoxRatio >= 4.5, `${r.name} safe box contrast ${r.safeBoxRatio}`);
      assert.ok(r.dangerBtnRatio >= 4.5, `${r.name} danger btn contrast ${r.dangerBtnRatio}`);
    }
    const solarized = out.paletteResults.find((x) => x.name === 'solarized-warm-light');
    assert.equal(solarized.modalTheme, 'light');
    assert.notEqual(solarized.dialogBg, 'rgb(255, 255, 255)');
  } finally {
    try {
      ws?.close();
    } catch {}
    try {
      proc?.kill('SIGKILL');
    } catch {}
    try {
      server.close();
    } catch {}
  }
});

test('W72-P1-4: Windows ACL builder preserves SYSTEM and Administrators SIDs and rejects bare usernames', () => {
  const valid = accountsMod.buildWindowsOwnerOnlyAclArgs(
    'D:\\safe\\credentials_v1.vault',
    'S-1-5-21-1234567890-1234567890-1234567890-1001'
  );
  assert.deepEqual(valid, [
    'D:\\safe\\credentials_v1.vault',
    '/inheritance:r',
    '/grant:r',
    '*S-1-5-18:(F)',
    '*S-1-5-32-544:(F)',
    '*S-1-5-21-1234567890-1234567890-1234567890-1001:(F)'
  ]);
  assert.equal(
    accountsMod.buildWindowsOwnerOnlyAclArgs('D:\\safe\\credentials_v1.vault', 'elvis'),
    null
  );
  assert.equal(
    accountsMod.buildWindowsOwnerOnlyAclArgs('D:\\safe\\credentials_v1.vault', ''),
    null
  );
});

test('W72-P1-5: finite partitionSyncThrottleMs does not reactivate legacy account_ledgers mirrors and orphan draft cleanup respects vault:* active/TTL protection', async (t) => {
  const dir = makeTempDir(t, 'acv-w72-p15-');
  const agDir = path.join(dir, 'ag');
  fs.mkdirSync(agDir, { recursive: true });
  collector.resetSqlitePartitionSyncThrottleForTest();

  const scopeA = 'acct_0123456789abcdef';
  const rec = await collector.recordModelCallsLockedAsync(
    [
      {
        callId: 'w72-p15-1',
        cascadeId: 'cas-w72-p15',
        model: 'gemini-4-neon',
        inputTokens: 100,
        outputTokens: 40,
        totalTokens: 140,
        date: '2026-12-27',
        timestamp: 1766801000000,
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'explicit_account_email',
        accountEmail: 'a@example.com'
      }
    ],
    { agDir, useSqlite: true, partitionSyncThrottleMs: 0 }
  );
  assert.equal(rec.ok, true);
  assert.equal(fs.existsSync(path.join(agDir, 'account_ledgers', `${scopeA}.json`)), false);

  const draftsHome = path.join(dir, 'drafts-home');
  fs.mkdirSync(draftsHome, { recursive: true });
  const nowMs = Date.now();
  const activeCid = '11111111-1111-4111-8111-111111111111';
  const deletedCid = '22222222-2222-4222-8222-222222222222';
  const expiredCid = '33333333-3333-4333-8333-333333333333';

  const draftsPayload = {
    version: 1,
    entries: {
      [`vault:draft:session:${activeCid}`]: {
        text: 'pending send for active session',
        updatedAt: nowMs - 60 * 60 * 1000
      },
      [`vault:draft:session:${deletedCid}`]: {
        text: 'fresh pending send within 20m TTL',
        updatedAt: nowMs - 5 * 60 * 1000
      },
      [`vault:draft:session:${expiredCid}`]: {
        text: 'expired orphan pending send',
        updatedAt: nowMs - 40 * 60 * 1000
      }
    }
  };
  fs.writeFileSync(
    path.join(draftsHome, collector.COMPOSER_DRAFTS_FILE),
    JSON.stringify(draftsPayload),
    'utf8'
  );

  const inspected = collector.inspectComposerDraftsStorageSync({
    overridePathOrDir: draftsHome,
    activeSessionIds: new Set([activeCid]),
    nowMs,
    bypassCache: true
  });
  assert.deepEqual(inspected.orphanScopeKeys, [`vault:draft:session:${expiredCid}`]);

  const prep = collector.prepareComposerDraftReclaimSnapshotLocked({
    overridePathOrDir: draftsHome,
    mode: 'orphans',
    activeSessionIds: [activeCid],
    nowMs
  });
  assert.equal(prep.ok, true);
  assert.deepEqual(prep.targetKeys, [`vault:draft:session:${expiredCid}`]);
});

test('W72-P2-2, P2-3 & P3-1: SQLite v2 chunked backfill >2000 rows, valid colors.js badge tokens, 0 ordinary comments and Object.hasOwn compliance', (t) => {
  const dir = makeTempDir(t, 'acv-w72-chunk-');
  const ledgerJsonPath = path.join(dir, 'pricing_ledger_v1.json');
  const sqlitePath = storage.getPricingLedgerSqlitePath(ledgerJsonPath);
  const DatabaseSync = storage.resolveSqliteDatabaseSync();

  const db = new DatabaseSync(sqlitePath);
  try {
    db.exec(`
      CREATE TABLE ledger_meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE calls (
        call_key TEXT PRIMARY KEY,
        response_id TEXT,
        cascade_id_lower TEXT,
        step_index INTEGER,
        source TEXT,
        account_scope_key TEXT,
        date TEXT,
        timestamp INTEGER,
        model_exact_id TEXT,
        payload TEXT NOT NULL,
        input_tokens INTEGER,
        cache_read_tokens INTEGER,
        output_tokens INTEGER,
        cost_usd REAL,
        cache_saved_usd REAL,
        allow_stored_cost INTEGER,
        is_in_flight INTEGER,
        fast_eligible INTEGER,
        pricing_date TEXT
      );
      INSERT INTO ledger_meta (key, value) VALUES ('schema_version', '1');
    `);
    const ins = db.prepare(
      'INSERT INTO calls (call_key, response_id, source, date, timestamp, payload, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    db.exec('BEGIN IMMEDIATE');
    for (let i = 0; i < 2150; i += 1) {
      const key = `resp_chunk_${i}`;
      const payload = JSON.stringify({
        callId: key,
        source: 'desktop',
        date: '2026-12-27',
        timestamp: 1766800000000 + i,
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15
      });
      ins.run(key, '', 'desktop', '2026-12-27', 1766800000000 + i, payload, 10, 5);
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }

  const migRes = storage.ensureSqliteLedgerMigratedSync(ledgerJsonPath, { force: true });
  assert.equal(migRes.ok, true);
  assert.equal(migRes.v2SelfHealed, true);
  assert.equal(migRes.backfilledResponseIds, 2150);

  const insightsSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'insights-and-views.js'),
    'utf8'
  );
  const badgeIdx = insightsSrc.indexOf('ag-ci-unattributed-hint-badge');
  assert.ok(badgeIdx > 0);
  const badgeSlice = insightsSrc.slice(badgeIdx, badgeIdx + 900);
  assert.equal(badgeSlice.includes('--ag-host-border'), true);
  assert.equal(badgeSlice.includes('--ag-panel-surface'), true);
  assert.equal(badgeSlice.includes('--ag-host-fg-secondary'), true);
  assert.equal(badgeSlice.includes('--ag-border-subtle'), false);
  assert.equal(badgeSlice.includes('--ag-surface-subtle'), false);
  assert.equal(badgeSlice.includes('--ag-text-secondary'), false);
  assert.equal(insightsSrc.includes('data-ag-ci-claim-history'), true);

  const forbiddenOwnPropRe = new RegExp('hasOwn' + 'Property');
  const zeroCommentFiles = [
    'lib/safe-delete-guard.js',
    'lib/storage-guard.js',
    'lib/storage-retention.js',
    'tests/meter-hardening-ledger-security.test.js',
    'tests/meter-hardening-safe-delete-e2e.test.js',
    'tests/meter-hardening-scale-kpi.test.js',
    'tests/meter-w72-pr609-vault-ledger-gc-safety.test.js'
  ];
  for (const rel of zeroCommentFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(countOrdinaryJsCommentsLexical(src), 0, `${rel} must contain 0 ordinary comments`);
    assert.equal(forbiddenOwnPropRe.test(src), false, `${rel} must use Object.hasOwn`);
  }
});
