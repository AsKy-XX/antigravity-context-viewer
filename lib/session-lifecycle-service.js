'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_CLIENT_POOL_TTL_MS = 45 * 1000;
const DEFAULT_ARCHIVED_INDEX_TTL_MS = 30 * 1000;
const DEFAULT_MAX_LIST_PAGES = 500;
const QUARANTINE_STATE_FILENAME = 'session_quarantine_v1.json';

function normalizeId(raw) {
  return String(raw || '').trim();
}

function normalizeIdList(rawIds) {
  const arr = Array.isArray(rawIds) ? rawIds : rawIds ? [rawIds] : [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const clean = normalizeId(item);
    if (!clean) continue;
    const low = clean.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(clean);
  }
  return out;
}

function extractAnnotationsFromConversationPayload(data) {
  if (!data || typeof data !== 'object') return null;
  const candidate =
    (data.conversation && typeof data.conversation === 'object' && data.conversation.annotations) ||
    data.annotations ||
    null;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  return { ...candidate };
}

const READ_ONLY_CONV_RPC_METHODS = new Set([
  'ListConversations',
  'GetConversation',
  'GetUserStatus',
  'RetrieveUserQuotaSummary'
]);

function createNativeConversationClientPool(options = {}) {
  const getLocalApi = () => options.localApi || require('./local-api');
  const connectOptions =
    options.connectOptions && typeof options.connectOptions === 'object'
      ? { ...options.connectOptions }
      : {};
  const clientTtlMs = Number.isFinite(Number(options.clientTtlMs))
    ? Math.max(1000, Number(options.clientTtlMs))
    : DEFAULT_CLIENT_POOL_TTL_MS;
  const archivedIndexTtlMs = Number.isFinite(Number(options.archivedIndexTtlMs))
    ? Math.max(1000, Number(options.archivedIndexTtlMs))
    : DEFAULT_ARCHIVED_INDEX_TTL_MS;
  const maxListPages = Number.isFinite(Number(options.maxListPages))
    ? Math.max(1, Math.floor(Number(options.maxListPages)))
    : DEFAULT_MAX_LIST_PAGES;

  let cachedClient = null;
  let cachedClientAtMs = 0;
  let connectInFlight = null;

  const archivedIndex = {
    idsLower: new Set(),
    idByLower: new Map(),
    fetchedAtMs: 0,
    authoritative: false,
    inFlight: null
  };

  function invalidateClient() {
    cachedClient = null;
    cachedClientAtMs = 0;
  }

  async function getClient(opts = {}) {
    if (
      process.env.AG_METER_TEST_MODE === '1' &&
      opts.forceInTest !== true &&
      options.forceInTest !== true
    ) {
      return { ok: false, skipped: true, reason: 'test_mode', client: null };
    }
    const now = Date.now();
    if (cachedClient && now - cachedClientAtMs < clientTtlMs && opts.forceReconnect !== true) {
      return { ok: true, client: cachedClient };
    }
    if (connectInFlight && opts.forceReconnect !== true) {
      return connectInFlight;
    }
    let task = null;
    task = (async () => {
      try {
        const localApiMod = getLocalApi();
        const client = await localApiMod.connect({
          ...connectOptions,
          timeoutMs: Number(opts.timeoutMs) || 4500
        });
        if (
          !client ||
          (typeof client.callConversationService !== 'function' &&
            typeof client.callConversationRead !== 'function')
        ) {
          invalidateClient();
          return { ok: false, reason: 'conversation_service_unavailable', client: null };
        }
        cachedClient = client;
        cachedClientAtMs = Date.now();
        return { ok: true, client };
      } catch (err) {
        invalidateClient();
        return {
          ok: false,
          reason: err?.message || 'native_connect_failed',
          status: Number(err?.status) || 0,
          client: null
        };
      } finally {
        if (connectInFlight === task) connectInFlight = null;
      }
    })();
    connectInFlight = task;
    return task;
  }

  async function invokeRpc(method, body = {}, opts = {}) {
    const conn = await getClient(opts);
    if (!conn.ok || !conn.client) {
      return {
        ok: false,
        skipped: Boolean(conn.skipped),
        reason: conn.reason || 'conversation_service_unavailable',
        status: Number(conn.status) || 0
      };
    }
    const timeoutMs = Number(opts.timeoutMs) || 6000;
    try {
      const isReadMethod = READ_ONLY_CONV_RPC_METHODS.has(method);
      const rpcFn =
        isReadMethod && typeof conn.client.callConversationRead === 'function'
          ? conn.client.callConversationRead
          : conn.client.callConversationService;
      if (typeof rpcFn !== 'function') {
        return { ok: false, reason: 'conversation_service_unavailable', status: 0 };
      }
      const data = await rpcFn(method, body, timeoutMs);
      return { ok: true, data };
    } catch (err) {
      const status = Number(err?.status) || 0;
      if (status === 401 || status === 403 || status === 0) {
        invalidateClient();
      }
      return {
        ok: false,
        reason: err?.message || 'native_conversation_rpc_failed',
        status
      };
    }
  }

  async function safeUpdateConversationAnnotations(conversationId, patch = {}, opts = {}) {
    const cid = normalizeId(conversationId);
    if (!cid) return { ok: false, reason: 'invalid_conversation_id' };
    const cleanPatch =
      patch && typeof patch === 'object' && !Array.isArray(patch) ? { ...patch } : {};
    let existingAnnotations = null;
    try {
      const getRes = await invokeRpc(
        'GetConversation',
        { conversationId: cid },
        { ...opts, timeoutMs: Number(opts.getTimeoutMs) || 4000 }
      );
      if (getRes.ok && getRes.data) {
        existingAnnotations = extractAnnotationsFromConversationPayload(getRes.data);
      }
    } catch {}

    const mergedAnnotations = existingAnnotations
      ? { ...existingAnnotations, ...cleanPatch }
      : { ...cleanPatch };
    const updRes = await invokeRpc(
      'UpdateConversation',
      {
        conversationId: cid,
        annotations: mergedAnnotations
      },
      opts
    );
    if (updRes.ok && typeof cleanPatch.archived === 'boolean') {
      markArchivedLocally([cid], cleanPatch.archived);
    }
    return {
      ...updRes,
      conversationId: cid,
      prevAnnotations: existingAnnotations || {},
      mergedAnnotations
    };
  }

  async function deleteConversation(conversationId, opts = {}) {
    const cid = normalizeId(conversationId);
    if (!cid) return { ok: false, reason: 'invalid_conversation_id' };
    const res = await invokeRpc('DeleteConversation', { conversationId: cid }, opts);
    if (res.ok) {
      removeIdsLocally([cid]);
    }
    return { ...res, conversationId: cid };
  }

  function markArchivedLocally(sessionIds = [], archived = true) {
    for (const cid of normalizeIdList(sessionIds)) {
      const low = cid.toLowerCase();
      if (archived) {
        archivedIndex.idsLower.add(low);
        archivedIndex.idByLower.set(low, cid);
      } else {
        archivedIndex.idsLower.delete(low);
        archivedIndex.idByLower.delete(low);
      }
    }
  }

  function removeIdsLocally(sessionIds = []) {
    for (const cid of normalizeIdList(sessionIds)) {
      const low = cid.toLowerCase();
      archivedIndex.idsLower.delete(low);
      archivedIndex.idByLower.delete(low);
    }
  }

  function getCachedArchivedList() {
    return Array.from(archivedIndex.idByLower.values());
  }

  async function refreshArchivedIndexNow(opts = {}) {
    if (archivedIndex.inFlight) return archivedIndex.inFlight;
    const task = (async () => {
      const nextLower = new Set();
      const nextByLower = new Map();
      const seenPageTokens = new Set();
      let pageToken = '';
      let completedAllPages = false;
      let anySuccess = false;

      for (let page = 0; page < maxListPages; page += 1) {
        const res = await invokeRpc(
          'ListConversations',
          { pageSize: 100, includeArchived: true, ...(pageToken ? { pageToken } : {}) },
          opts
        );
        if (!res.ok || !res.data) {
          if (res.skipped)
            return { ok: false, skipped: true, archivedIds: [], authoritative: false };
          break;
        }
        anySuccess = true;
        const items = Array.isArray(res.data.conversations) ? res.data.conversations : [];
        for (const item of items) {
          const rawItemId = item?.id || item?.conversationId || item?.cascadeId;
          if (item?.annotations?.archived === true && rawItemId) {
            const cid = normalizeId(rawItemId);
            const low = cid.toLowerCase();
            if (cid && !nextLower.has(low)) {
              nextLower.add(low);
              nextByLower.set(low, cid);
            }
          }
        }
        const nextTok =
          typeof res.data.nextPageToken === 'string' ? res.data.nextPageToken.trim() : '';
        if (!nextTok || items.length === 0 || seenPageTokens.has(nextTok)) {
          completedAllPages = true;
          break;
        }
        seenPageTokens.add(nextTok);
        pageToken = nextTok;
      }

      if (anySuccess && completedAllPages) {
        archivedIndex.idsLower = nextLower;
        archivedIndex.idByLower = nextByLower;
        archivedIndex.fetchedAtMs = Date.now();
        archivedIndex.authoritative = true;
      }
      return {
        ok: anySuccess,
        archivedIds: anySuccess ? Array.from(nextByLower.values()) : getCachedArchivedList(),
        authoritative: anySuccess && completedAllPages
      };
    })().finally(() => {
      if (archivedIndex.inFlight === task) archivedIndex.inFlight = null;
    });
    archivedIndex.inFlight = task;
    return task;
  }

  async function listNativeArchivedIds(opts = {}) {
    if (
      process.env.AG_METER_TEST_MODE === '1' &&
      opts.forceInTest !== true &&
      options.forceInTest !== true
    ) {
      return { ok: false, skipped: true, archivedIds: [], authoritative: false };
    }
    const now = Date.now();
    const hasWarmCache = archivedIndex.fetchedAtMs > 0;
    const isFresh = hasWarmCache && now - archivedIndex.fetchedAtMs < archivedIndexTtlMs;
    if (isFresh && opts.forceRefresh !== true) {
      return {
        ok: true,
        cached: true,
        archivedIds: getCachedArchivedList(),
        authoritative: archivedIndex.authoritative
      };
    }
    if (hasWarmCache && opts.allowStale !== false && opts.forceRefresh !== true) {
      void refreshArchivedIndexNow(opts).catch(() => {});
      return {
        ok: true,
        stale: true,
        archivedIds: getCachedArchivedList(),
        authoritative: archivedIndex.authoritative
      };
    }
    return refreshArchivedIndexNow(opts);
  }

  return {
    getClient,
    invalidateClient,
    invokeRpc,
    safeUpdateConversationAnnotations,
    deleteConversation,
    listNativeArchivedIds,
    markArchivedLocally,
    removeIdsLocally,
    isArchivedLocally: (cid) => archivedIndex.idsLower.has(normalizeId(cid).toLowerCase()),
    getCacheSnapshot: () => ({
      fetchedAtMs: archivedIndex.fetchedAtMs,
      authoritative: archivedIndex.authoritative,
      count: archivedIndex.idsLower.size
    })
  };
}

function createSessionLifecycleService(options = {}) {
  const getStorageMod = () => options.storageMod || require('./meter-session-storage-stats');
  const getBatchMod = () => options.batchMod || require('./meter-session-batch');
  const fsImpl = options.fs || fs;
  const pool =
    options.clientPool ||
    createNativeConversationClientPool({
      localApi: options.localApi,
      connectOptions: options.connectOptions,
      forceInTest: options.forceInTest === true,
      clientTtlMs: options.clientTtlMs,
      archivedIndexTtlMs: options.archivedIndexTtlMs,
      maxListPages: options.maxListPages
    });

  function resolveUnifiedBatchStateDir(req = {}) {
    const batchMod = getBatchMod();
    try {
      return batchMod.resolveBatchStateDir({
        ...(req.stateDir ? { stateDir: req.stateDir } : {}),
        ...(req.batchStateDir ? { stateDir: req.batchStateDir } : {}),
        ...(req.homeDir ? { homeDir: req.homeDir } : {}),
        fs: fsImpl
      });
    } catch {
      return '';
    }
  }

  function resolveQuarantineFilePath(req = {}) {
    const storageMod = getStorageMod();
    const dirs =
      typeof storageMod.resolveAppDataDirs === 'function' ? storageMod.resolveAppDataDirs(req) : [];
    const stateRoot =
      typeof storageMod.resolveCacheFilePath === 'function'
        ? path.dirname(storageMod.resolveCacheFilePath(req, dirs[0] || ''))
        : resolveUnifiedBatchStateDir(req);
    return stateRoot ? path.join(stateRoot, QUARANTINE_STATE_FILENAME) : '';
  }

  const quarantineMapCacheByPath = new Map();

  function setQuarantineCache(fp, mtimeMs, size, mapObj) {
    if (!fp) return;
    quarantineMapCacheByPath.set(fp, { mtimeMs, size, map: mapObj });
    if (quarantineMapCacheByPath.size > 16) {
      const firstKey = quarantineMapCacheByPath.keys().next().value;
      if (firstKey !== undefined) quarantineMapCacheByPath.delete(firstKey);
    }
  }

  function readQuarantineMapSync(req = {}) {
    const fp = resolveQuarantineFilePath(req);
    if (!fp) return {};
    try {
      const st = fsImpl.statSync(fp);
      const cached = quarantineMapCacheByPath.get(fp);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        return { ...cached.map };
      }
      const parsed = JSON.parse(fsImpl.readFileSync(fp, 'utf8'));
      const clean = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      setQuarantineCache(fp, st.mtimeMs, st.size, clean);
      return { ...clean };
    } catch {
      quarantineMapCacheByPath.delete(fp);
      return {};
    }
  }

  function writeQuarantineMapSync(req = {}, mapObj = {}) {
    const fp = resolveQuarantineFilePath(req);
    if (!fp) return;
    try {
      fsImpl.mkdirSync(path.dirname(fp), { recursive: true });
      const tmp = `${fp}.${process.pid}.${Date.now()}.tmp`;
      const serialized = JSON.stringify(mapObj || {}, null, 2);
      fsImpl.writeFileSync(tmp, serialized, 'utf8');
      fsImpl.renameSync(tmp, fp);
      quarantineMapCacheByPath.delete(fp);
    } catch {}
  }

  async function readQuarantineMapAsync(req = {}) {
    const fp = resolveQuarantineFilePath(req);
    if (!fp) return {};
    const fsp = fsImpl.promises || fs.promises;
    if (!fsp || typeof fsp.stat !== 'function' || typeof fsp.readFile !== 'function') {
      return readQuarantineMapSync(req);
    }
    try {
      const st = await fsp.stat(fp);
      const cached = quarantineMapCacheByPath.get(fp);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        return { ...cached.map };
      }
      const parsed = JSON.parse(await fsp.readFile(fp, 'utf8'));
      const clean = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      setQuarantineCache(fp, st.mtimeMs, st.size, clean);
      return { ...clean };
    } catch {
      quarantineMapCacheByPath.delete(fp);
      return {};
    }
  }

  async function writeQuarantineMapAsync(req = {}, mapObj = {}) {
    const fp = resolveQuarantineFilePath(req);
    if (!fp) return;
    const fsp = fsImpl.promises || fs.promises;
    if (!fsp || typeof fsp.writeFile !== 'function' || typeof fsp.rename !== 'function') {
      return writeQuarantineMapSync(req, mapObj);
    }
    try {
      if (typeof fsp.mkdir === 'function') {
        await fsp.mkdir(path.dirname(fp), { recursive: true });
      }
      const tmp = `${fp}.${process.pid}.${Date.now()}.tmp`;
      const serialized = JSON.stringify(mapObj || {}, null, 2);
      await fsp.writeFile(tmp, serialized, 'utf8');
      try {
        await fsp.rename(tmp, fp);
      } catch (renErr) {
        try { await fsp.unlink?.(tmp); } catch {}
        throw renErr;
      }
      quarantineMapCacheByPath.delete(fp);
    } catch {}
  }

  function extractQuarantinedIdsFromMap(qMap) {
    const out = [];
    const seen = new Set();
    for (const rec of Object.values(qMap || {})) {
      if (rec && rec.sessionId && !rec.restoredAt && !rec.purgedAt) {
        const cid = normalizeId(rec.sessionId);
        if (!isSafeConversationId(cid)) continue;
        const low = cid.toLowerCase();
        if (seen.has(low)) continue;
        seen.add(low);
        out.push(cid);
      }
    }
    return out;
  }

  async function getQuarantinedSessionIdsAsync(req = {}) {
    return extractQuarantinedIdsFromMap(await readQuarantineMapAsync(req));
  }

  async function recordQuarantinedSessionsAsync(req = {}, entries = []) {
    if (!Array.isArray(entries) || entries.length === 0) return;
    const qMap = await readQuarantineMapAsync(req);
    const now = Date.now();
    let mutated = false;
    for (const item of entries) {
      const cid = normalizeId(item?.sessionId);
      if (!isSafeConversationId(cid)) continue;
      qMap[cid.toLowerCase()] = {
        sessionId: cid,
        txId: String(item.txId || ''),
        prevAnnotations:
          item.prevAnnotations && typeof item.prevAnnotations === 'object'
            ? item.prevAnnotations
            : {},
        quarantinedAt: now,
        restoredAt: null,
        purgedAt: null
      };
      mutated = true;
    }
    if (mutated) await writeQuarantineMapAsync(req, qMap);
  }

  async function clearQuarantinedSessionsAsync(req = {}, sessionIds = []) {
    const ids = normalizeIdList(sessionIds).filter((cid) => isSafeConversationId(cid));
    if (ids.length === 0) return {};
    const qMap = await readQuarantineMapAsync(req);
    const prevById = {};
    let mutated = false;
    for (const cid of ids) {
      const low = cid.toLowerCase();
      if (Object.hasOwn(qMap, low) && qMap[low]) {
        prevById[cid] = qMap[low].prevAnnotations || {};
        delete qMap[low];
        mutated = true;
      }
    }
    if (mutated) await writeQuarantineMapAsync(req, qMap);
    return prevById;
  }

  function isSafeConversationId(raw) {
    const cid = normalizeId(raw);
    if (!cid) return false;
    const batchMod = getBatchMod();
    if (typeof batchMod?.isValidConversationId === 'function') {
      return Boolean(batchMod.isValidConversationId(cid));
    }
    return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(cid);
  }

  function readLocalArchivedHintSync(cid, req = {}) {
    if (!isSafeConversationId(cid)) return false;
    try {
      const cachedArchived = pool.getCacheSnapshot?.();
      if (
        cachedArchived &&
        cachedArchived.count > 0 &&
        typeof pool.isArchivedLocally === 'function'
      ) {
        if (pool.isArchivedLocally(cid)) return true;
      }
    } catch {}
    try {
      const storageMod = getStorageMod();
      const dirs =
        typeof storageMod.resolveAppDataDirs === 'function'
          ? storageMod.resolveAppDataDirs(req)
          : [];
      for (const appDir of dirs) {
        const annPath = path.join(path.resolve(appDir), 'annotations', `${cid}.pbtxt`);
        if (fsImpl.existsSync(annPath)) {
          const st = fsImpl.lstatSync(annPath);
          if (st && st.isFile() && !st.isSymbolicLink()) {
            const raw = fsImpl.readFileSync(annPath, 'utf8');
            if (/^\s*archived\s*:\s*true\b/m.test(raw)) return true;
          }
        }
      }
    } catch {}
    return false;
  }

  function resolvePrevAnnotationsWithFallback(cid, rawPrev, req = {}) {
    const base =
      rawPrev && typeof rawPrev === 'object' && !Array.isArray(rawPrev) ? { ...rawPrev } : {};
    if (typeof base.archived !== 'boolean') {
      base.archived = readLocalArchivedHintSync(cid, req);
    }
    return base;
  }

  function getQuarantinedSessionIdsSync(req = {}) {
    const qMap = readQuarantineMapSync(req);
    const out = [];
    const seen = new Set();
    for (const rec of Object.values(qMap)) {
      if (rec && rec.sessionId && !rec.restoredAt && !rec.purgedAt) {
        const cid = normalizeId(rec.sessionId);
        if (!isSafeConversationId(cid)) continue;
        const low = cid.toLowerCase();
        if (seen.has(low)) continue;
        seen.add(low);
        out.push(cid);
      }
    }
    return out;
  }

  function recordQuarantinedSessionsSync(req = {}, entries = []) {
    if (!Array.isArray(entries) || entries.length === 0) return;
    const qMap = readQuarantineMapSync(req);
    const now = Date.now();
    let mutated = false;
    for (const item of entries) {
      const cid = normalizeId(item?.sessionId);
      if (!isSafeConversationId(cid)) continue;
      qMap[cid.toLowerCase()] = {
        sessionId: cid,
        txId: String(item.txId || ''),
        prevAnnotations:
          item.prevAnnotations && typeof item.prevAnnotations === 'object'
            ? item.prevAnnotations
            : {},
        quarantinedAt: now,
        restoredAt: null,
        purgedAt: null
      };
      mutated = true;
    }
    if (mutated) writeQuarantineMapSync(req, qMap);
  }

  function clearQuarantinedSessionsSync(req = {}, sessionIds = []) {
    const ids = normalizeIdList(sessionIds).filter((cid) => isSafeConversationId(cid));
    if (ids.length === 0) return {};
    const qMap = readQuarantineMapSync(req);
    const prevById = {};
    let mutated = false;
    for (const cid of ids) {
      const low = cid.toLowerCase();
      if (Object.hasOwn(qMap, low) && qMap[low]) {
        prevById[cid] = qMap[low].prevAnnotations || {};
        delete qMap[low];
        mutated = true;
      }
    }
    if (mutated) writeQuarantineMapSync(req, qMap);
    return prevById;
  }

  function emitDelta(delta, ctx = {}) {
    if (!delta || typeof delta !== 'object') return;
    const payload = { ...delta, timestamp: Date.now() };
    try {
      if (typeof ctx.onLifecycleDelta === 'function') ctx.onLifecycleDelta(payload);
      else if (typeof options.onLifecycleDelta === 'function') options.onLifecycleDelta(payload);
    } catch {}
  }

  function notifySideEffects(out, ctx = {}) {
    if (!out || out.ok === false) return;
    if (out.draftsChanged === true || out.bookmarksChanged === true) {
      try {
        if (typeof ctx.onConfigChanged === 'function') ctx.onConfigChanged(out);
        else if (typeof options.onConfigChanged === 'function') options.onConfigChanged(out);
      } catch {}
      if (out.bookmarksChanged === true) {
        try {
          if (typeof ctx.onBookmarksChanged === 'function') ctx.onBookmarksChanged(out);
          else if (typeof options.onBookmarksChanged === 'function')
            options.onBookmarksChanged(out);
        } catch {}
      }
    }
  }

  async function purgeConversationsViaLsThenDisk(sessionIds, req = {}, opts = {}) {
    const ids = normalizeIdList(sessionIds);
    if (ids.length === 0) return { nativeDeletedIds: [], nativeErrors: [] };
    const nativeDeletedIds = [];
    const nativeErrors = [];
    if (
      process.env.AG_METER_TEST_MODE !== '1' ||
      opts.forceInTest === true ||
      options.forceInTest === true
    ) {
      for (const cid of ids) {
        const delRes = await pool.deleteConversation(cid, opts);
        if (delRes.ok) {
          nativeDeletedIds.push(cid);
        } else if (!delRes.skipped) {
          nativeErrors.push({ conversationId: cid, error: delRes.reason, status: delRes.status });
        }
      }
      if (nativeDeletedIds.length > 0 && opts.skipWait !== true) {
        await new Promise((r) => setTimeout(r, 60));
      }
    }
    return { nativeDeletedIds, nativeErrors };
  }

  async function cleanupResidualCompanionFilesWithRetry(sessionIds, req = {}, opts = {}) {
    const rawIds = normalizeIdList(sessionIds);
    const rejectedIds = [];
    const rejectedPaths = [];
    if (rawIds.length === 0) return { cleanedPaths: [], rejectedIds, rejectedPaths };
    const storageMod = getStorageMod();
    const batchMod = getBatchMod();
    const fsp = fsImpl.promises || fs.promises;
    const dirs =
      typeof storageMod.resolveAppDataDirs === 'function' ? storageMod.resolveAppDataDirs(req) : [];
    const cleanedPaths = [];
    const allowedQuarantineSet =
      opts.requireStillQuarantined === true
        ? new Set((await getQuarantinedSessionIdsAsync(req)).map((id) => id.toLowerCase()))
        : null;

    const lstatSafeAsync = async (p) => {
      try {
        if (fsp && typeof fsp.lstat === 'function') return await fsp.lstat(p);
        return fsImpl.lstatSync(p);
      } catch {
        return null;
      }
    };

    for (const cid of rawIds) {
      if (!isSafeConversationId(cid)) {
        rejectedIds.push({ id: cid, reason: 'INVALID_CONVERSATION_ID' });
        continue;
      }
      if (allowedQuarantineSet && !allowedQuarantineSet.has(cid.toLowerCase())) {
        rejectedIds.push({ id: cid, reason: 'NOT_QUARANTINED' });
        continue;
      }
      for (const appDir of dirs) {
        const resolvedApp = path.resolve(appDir);
        const brainRoot = path.join(resolvedApp, 'brain');
        const brainDir = path.resolve(brainRoot, cid);
        const relBrain = path.relative(brainRoot, brainDir);
        const brainRelValid = Boolean(
          relBrain &&
            relBrain !== '.' &&
            !relBrain.startsWith('..') &&
            !path.isAbsolute(relBrain) &&
            !relBrain.includes('/') &&
            !relBrain.includes('\\')
        );
        if (!brainRelValid) {
          rejectedPaths.push({ id: cid, path: brainDir, reason: 'PATH_ESCAPE_BLOCKED' });
          continue;
        }

        const brainStat = await lstatSafeAsync(brainDir);
        if (brainStat) {
          let chainSafe = true;
          try {
            if (typeof batchMod.assertNoSymlinkChainSync === 'function') {
              batchMod.assertNoSymlinkChainSync(
                resolvedApp,
                brainDir,
                fsImpl,
                'quarantineBrainDir'
              );
            }
          } catch {
            chainSafe = false;
          }
          if (!chainSafe || brainStat.isSymbolicLink() || !brainStat.isDirectory()) {
            rejectedPaths.push({ id: cid, path: brainDir, reason: 'SYMLINK_BLOCKED' });
          } else {
            for (let attempt = 0; attempt < 3; attempt += 1) {
              try {
                if (fsp && typeof fsp.rm === 'function') {
                  await fsp.rm(brainDir, { recursive: true, force: false });
                } else {
                  fsImpl.rmSync(brainDir, { recursive: true, force: false });
                }
                cleanedPaths.push(brainDir);
                break;
              } catch (err) {
                if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) break;
                await new Promise((r) => setTimeout(r, 35 * (attempt + 1)));
              }
            }
          }
        }

        const companions =
          typeof batchMod.collectSessionCompanionFilesSync === 'function'
            ? batchMod.collectSessionCompanionFilesSync(cid, resolvedApp, fsImpl)
            : [];
        for (const comp of companions) {
          let targetFile = '';
          try {
            targetFile =
              typeof batchMod.assertAuthorizedCompanionOriginalPath === 'function'
                ? batchMod.assertAuthorizedCompanionOriginalPath(
                    resolvedApp,
                    comp.relPath,
                    comp.originalPath,
                    { appDataDirs: dirs },
                    fsImpl
                  )
                : '';
          } catch {
            targetFile = '';
          }
          if (!targetFile) {
            rejectedPaths.push({
              id: cid,
              path: comp.originalPath || comp.relPath,
              reason: 'COMPANION_PATH_BLOCKED'
            });
            continue;
          }
          const compStat = await lstatSafeAsync(targetFile);
          if (!compStat) continue;
          if (compStat.isSymbolicLink() || !compStat.isFile()) {
            rejectedPaths.push({ id: cid, path: targetFile, reason: 'SYMLINK_BLOCKED' });
            continue;
          }
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              if (fsp && typeof fsp.unlink === 'function') {
                await fsp.unlink(targetFile);
              } else {
                fsImpl.unlinkSync(targetFile);
              }
              cleanedPaths.push(targetFile);
              break;
            } catch (err) {
              if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) break;
              await new Promise((r) => setTimeout(r, 35 * (attempt + 1)));
            }
          }
        }
      }
    }
    return { cleanedPaths, rejectedIds, rejectedPaths };
  }

  async function handleSessionStorageStats(rawPayload = {}, ctx = {}) {
    const storageMod = getStorageMod();
    const allowTestOverrides =
      ctx.allowTestOverrides === true || process.env.AG_METER_TEST_MODE === '1';
    const reqBody =
      typeof storageMod.sanitizeStorageRequestPayload === 'function'
        ? storageMod.sanitizeStorageRequestPayload(rawPayload, { allowTestOverrides })
        : { ...(rawPayload && typeof rawPayload === 'object' ? rawPayload : {}) };

    const isSingleOnly = Boolean(reqBody.conversationId && reqBody.singleOnly === true);
    if (!reqBody.batchStateDir && !allowTestOverrides) {
      const unifiedBatchDir = resolveUnifiedBatchStateDir(reqBody);
      if (unifiedBatchDir) reqBody.batchStateDir = unifiedBatchDir;
    }

    let quarantinedIds = [];
    if (!isSingleOnly) {
      quarantinedIds = await getQuarantinedSessionIdsAsync(reqBody);
      if (quarantinedIds.length > 0) {
        reqBody.quarantinedSessionIds = quarantinedIds;
      }
      if (
        (process.env.AG_METER_TEST_MODE !== '1' || options.forceInTest === true) &&
        !reqBody.nativeArchivedIds
      ) {
        try {
          const liveIdx = await pool.listNativeArchivedIds({
            allowStale: reqBody.forceRefresh !== true,
            forceRefresh: reqBody.forceRefresh === true
          });
          if (liveIdx.ok) {
            reqBody.nativeArchivedIds = liveIdx.archivedIds;
            reqBody.nativeArchivedAuthoritative = Boolean(liveIdx.authoritative);
          }
        } catch {}
      }
    }

    let out;
    if (typeof storageMod.querySessionStorageStats === 'function') {
      out = await storageMod.querySessionStorageStats(reqBody);
    } else if (isSingleOnly && typeof storageMod.scanSessionStorage === 'function') {
      out = await storageMod.scanSessionStorage(reqBody.conversationId, reqBody);
    } else if (typeof storageMod.scanAllSessionsStorage === 'function') {
      out = await storageMod.scanAllSessionsStorage(reqBody);
    } else {
      out = { ok: false, error: 'session_storage_stats_unavailable' };
    }

    if (!isSingleOnly && out && out.ok !== false) {
      out.quarantinedSessionIds = quarantinedIds;
    }

    const stripReclaimCandidates = reqBody.includeCandidates === false;
    return typeof storageMod.sanitizeStorageResponseForClient === 'function'
      ? storageMod.sanitizeStorageResponseForClient(out, {
          fallbackError: 'session_storage_stats_failed',
          stripReclaimCandidates
        })
      : out;
  }

  async function handleSessionStorageReclaim(rawPayload = {}, ctx = {}) {
    const storageMod = getStorageMod();
    const batchMod = getBatchMod();
    const allowTestOverrides =
      ctx.allowTestOverrides === true || process.env.AG_METER_TEST_MODE === '1';
    const reqBody =
      typeof storageMod.sanitizeStorageRequestPayload === 'function'
        ? storageMod.sanitizeStorageRequestPayload(rawPayload, {
            allowTestOverrides,
            clampVaultBackupMax: true
          })
        : { ...(rawPayload && typeof rawPayload === 'object' ? rawPayload : {}) };

    if (ctx.senderKey) reqBody.senderKey = String(ctx.senderKey);
    if (!reqBody.batchStateDir && !allowTestOverrides) {
      const unifiedBatchDir = resolveUnifiedBatchStateDir(reqBody);
      if (unifiedBatchDir) reqBody.batchStateDir = unifiedBatchDir;
    }

    const actName = String(reqBody.action || '').trim();
    const canSyncNative =
      (process.env.AG_METER_TEST_MODE !== '1' || options.forceInTest === true) &&
      reqBody.syncNative !== false;

    let out = null;

    if (actName === 'deleteSessions') {
      const mode =
        String(reqBody.mode || 'vault')
          .trim()
          .toLowerCase() === 'permanent'
          ? 'permanent'
          : 'vault';

      const beforeDiskDelete = async ({ eligibleIds, mode: effMode }) => {
        if (effMode === 'permanent') {
          const lsPurge =
            canSyncNative && eligibleIds.length > 0
              ? await purgeConversationsViaLsThenDisk(eligibleIds, reqBody)
              : { nativeDeletedIds: [], nativeErrors: [] };
          return {
            nativeHandled: true,
            nativeSyncedCount: lsPurge.nativeDeletedIds.length,
            nativeSyncErrors: lsPurge.nativeErrors,
            allowMissing: lsPurge.nativeDeletedIds.length > 0,
            skipFingerprintCheck: lsPurge.nativeDeletedIds.length > 0
          };
        }

        const prevAnnotationsById = {};
        const lsQuarantinedIds = [];
        const companionBackupIds = [];
        const allowCompanions = reqBody.includeCompanionFiles !== false;
        let lsQuarantineSynced = 0;
        if (canSyncNative && eligibleIds.length > 0) {
          for (const cid of eligibleIds) {
            const upd = await pool.safeUpdateConversationAnnotations(cid, { archived: true });
            if (upd.ok) {
              lsQuarantineSynced += 1;
              lsQuarantinedIds.push(cid);
              prevAnnotationsById[cid] = resolvePrevAnnotationsWithFallback(
                cid,
                upd.prevAnnotations,
                reqBody
              );
            } else if (allowCompanions) {
              companionBackupIds.push(cid);
            }
          }
        } else if (allowCompanions) {
          companionBackupIds.push(...eligibleIds);
        }
        const lsAvailableForQuarantine = lsQuarantinedIds.length > 0;
        return {
          nativeHandled: true,
          nativeSyncedCount: lsQuarantineSynced,
          includeCompanionFiles: companionBackupIds.length > 0,
          companionSessionIds: companionBackupIds,
          lsQuarantinedIds,
          prevAnnotationsById,
          quarantined: lsAvailableForQuarantine
        };
      };

      const onDiskDeleteRollback = async ({ prevAnnotationsById, hookRes }) => {
        if (
          hookRes?.quarantined &&
          prevAnnotationsById &&
          Object.keys(prevAnnotationsById).length > 0
        ) {
          for (const [cid, prevAnn] of Object.entries(prevAnnotationsById)) {
            await pool
              .safeUpdateConversationAnnotations(cid, { archived: Boolean(prevAnn?.archived) })
              .catch(() => {});
          }
        }
      };

      const afterDiskDeleteInLock = async ({
        mode: effMode,
        deletedIds: delIds,
        txId,
        quarantined,
        lsQuarantinedIds,
        prevAnnotationsById: prevMap
      }) => {
        if (effMode === 'permanent') {
          await clearQuarantinedSessionsAsync(reqBody, delIds);
          pool.removeIdsLocally(delIds);
        } else if (quarantined && Array.isArray(delIds) && delIds.length > 0) {
          const qSet =
            Array.isArray(lsQuarantinedIds) && lsQuarantinedIds.length > 0
              ? new Set(lsQuarantinedIds.map((x) => x.toLowerCase()))
              : null;
          const toRecord = qSet ? delIds.filter((cid) => qSet.has(cid.toLowerCase())) : delIds;
          await recordQuarantinedSessionsAsync(
            reqBody,
            toRecord.map((cid) => ({
              sessionId: cid,
              txId: txId || '',
              prevAnnotations: resolvePrevAnnotationsWithFallback(cid, prevMap?.[cid], reqBody)
            }))
          );
        }
      };

      out = await storageMod.dispatchStorageCleanupAction(
        { ...reqBody, mode },
        {
          _beforeDiskDelete: beforeDiskDelete,
          _onDiskDeleteRollback: onDiskDeleteRollback,
          _afterDiskDeleteInLock: afterDiskDeleteInLock
        }
      );

      if (out && out.ok !== false) {
        const delIds = Array.isArray(out.deletedIds) ? out.deletedIds : [];
        out.nativeSyncRequired = false;
        out.lifecycleDelta = {
          type: 'delete',
          mode,
          ...(mode === 'vault'
            ? { quarantined: Boolean(out.quarantined), txId: out.txId || '' }
            : {}),
          sessionIds: delIds
        };
        emitDelta(out.lifecycleDelta, ctx);
      }
    } else if (actName === 'restoreDeletedSessions') {
      out = await storageMod.dispatchStorageCleanupAction(reqBody, {
        _afterRestoreInLock: async ({ restoredIds }) => {
          const prevById = await clearQuarantinedSessionsAsync(reqBody, restoredIds);
          return { prevById };
        }
      });
      if (out && out.ok !== false) {
        const restoredIds = Array.isArray(out.restoredIds) ? out.restoredIds : [];
        const mergedRestoredAnn = out.restoredAnnotationsById || {};
        let nativeRestoredCount = 0;
        if (canSyncNative && restoredIds.length > 0) {
          for (const cid of restoredIds) {
            const prevAnn = mergedRestoredAnn[cid] || { archived: false };
            const patch = {
              archived: Boolean(prevAnn?.archived),
              ...(typeof prevAnn?.pinned === 'boolean' ? { pinned: prevAnn.pinned } : {})
            };
            const r = await pool.safeUpdateConversationAnnotations(cid, patch);
            if (r.ok) nativeRestoredCount += 1;
          }
        }
        out.restoredAnnotationsById = mergedRestoredAnn;
        out.nativeSyncedCount = nativeRestoredCount;
        out.lifecycleDelta = {
          type: 'restore',
          sessionIds: restoredIds,
          annotationsById: mergedRestoredAnn
        };
        emitDelta(out.lifecycleDelta, ctx);
      }
    } else if (actName === 'previewEmptyVault') {
      out = await storageMod.dispatchStorageCleanupAction(reqBody, {
        _readQuarantinedSessionIds: () => getQuarantinedSessionIdsSync(reqBody)
      });
    } else if (actName === 'emptyVault') {
      let lsPurgedDuringHook = [];
      out = await storageMod.dispatchStorageCleanupAction(reqBody, {
        _readQuarantinedSessionIds: () => getQuarantinedSessionIdsSync(reqBody),
        _beforeEmptyVaultDiskPurge: async ({ purgedQuarantinedSessionIds }) => {
          if (
            !canSyncNative ||
            !Array.isArray(purgedQuarantinedSessionIds) ||
            purgedQuarantinedSessionIds.length === 0
          ) {
            return { nativePurgedCount: 0, nativeErrors: [] };
          }
          const safePurgeIds = purgedQuarantinedSessionIds.filter((cid) =>
            isSafeConversationId(cid)
          );
          const lsPurge = await purgeConversationsViaLsThenDisk(safePurgeIds, reqBody);
          lsPurgedDuringHook = lsPurge.nativeDeletedIds;
          return {
            nativePurgedCount: lsPurge.nativeDeletedIds.length,
            nativeErrors: lsPurge.nativeErrors
          };
        },
        _afterEmptyVaultDiskPurge: async ({ purgedQuarantinedSessionIds }) => {
          const safeQIds = normalizeIdList(purgedQuarantinedSessionIds).filter((cid) =>
            isSafeConversationId(cid)
          );
          if (safeQIds.length > 0) {
            await cleanupResidualCompanionFilesWithRetry(safeQIds, reqBody);
            await clearQuarantinedSessionsAsync(reqBody, safeQIds);
            pool.removeIdsLocally(safeQIds);
          }
        }
      });
      if (out && out.ok !== false) {
        const qIds = normalizeIdList(out.purgedQuarantinedSessionIds || []).filter((cid) =>
          isSafeConversationId(cid)
        );
        if (qIds.length > 0) {
          if (lsPurgedDuringHook.length > 0) out.nativePurgedCount = lsPurgedDuringHook.length;
          out.purgedQuarantinedSessionIds = qIds;
          out.lifecycleDelta = {
            type: 'delete',
            mode: 'permanent',
            action: 'emptyVault',
            sessionIds: qIds
          };
          emitDelta(out.lifecycleDelta, ctx);
        } else {
          out.purgedQuarantinedSessionIds = [];
          out.lifecycleDelta = {
            type: 'emptyVault',
            mode: 'permanent',
            action: 'emptyVault',
            sessionIds: []
          };
          emitDelta(out.lifecycleDelta, ctx);
        }
      }
    } else if (typeof storageMod.dispatchStorageCleanupAction === 'function') {
      out = await storageMod.dispatchStorageCleanupAction(reqBody);
      if (
        out &&
        out.ok !== false &&
        (actName === 'archiveSessions' || actName === 'unarchiveSessions')
      ) {
        const archived = actName === 'archiveSessions';
        const ids = normalizeIdList(out.sessionIds || reqBody.conversationIds || []);
        let syncedCount = 0;
        const syncErrors = [];
        if (canSyncNative && ids.length > 0) {
          for (const cid of ids) {
            const r = await pool.safeUpdateConversationAnnotations(cid, { archived });
            if (r.ok) syncedCount += 1;
            else if (!r.skipped) syncErrors.push({ conversationId: cid, error: r.reason });
          }
        }
        out.nativeSyncedCount = syncedCount;
        if (syncErrors.length > 0) out.nativeSyncErrors = syncErrors;
        out.nativeSyncRequired = false;
        out.lifecycleDelta = { type: 'annotations', sessionIds: ids, patch: { archived } };
        emitDelta(out.lifecycleDelta, ctx);
      }
    } else if (
      typeof storageMod.dispatchStorageCleanupAction === 'function' &&
      actName &&
      actName !== 'restore' &&
      actName !== 'listTransactions'
    ) {
      out = await storageMod.dispatchStorageCleanupAction(reqBody);
    } else if (actName === 'restore' && typeof storageMod.restoreReclaimedStorage === 'function') {
      out = await storageMod.restoreReclaimedStorage(reqBody.txId, reqBody);
    } else if (
      actName === 'listTransactions' &&
      typeof storageMod.listReclaimTransactions === 'function'
    ) {
      const txs = await storageMod.listReclaimTransactions(reqBody);
      out = { ok: true, transactions: txs };
    } else if (typeof storageMod.dispatchStorageCleanupAction === 'function') {
      out = await storageMod.dispatchStorageCleanupAction(reqBody);
    } else if (typeof storageMod.reclaimSessionTempStorage === 'function') {
      out = await storageMod.reclaimSessionTempStorage(reqBody);
    } else {
      out = { ok: false, error: 'session_storage_reclaim_unavailable' };
    }

    notifySideEffects(out, ctx);
    return typeof storageMod.sanitizeStorageResponseForClient === 'function'
      ? storageMod.sanitizeStorageResponseForClient(out, {
          fallbackError: 'session_storage_reclaim_failed'
        })
      : out;
  }

  async function handleSessionBatchAction(rawPayload = {}, ctx = {}) {
    const batchMod = getBatchMod();
    const storageMod = getStorageMod();
    const allowTestOverrides =
      ctx.allowTestOverrides === true || process.env.AG_METER_TEST_MODE === '1';
    const rawObj =
      rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload) ? rawPayload : {};
    const reqPayload =
      typeof storageMod.sanitizeStorageRequestPayload === 'function'
        ? storageMod.sanitizeStorageRequestPayload(rawObj, { allowTestOverrides })
        : { ...rawObj };
    const forceNativeInTest = allowTestOverrides && rawObj.forceNativeInTest === true;
    if (ctx.senderKey) reqPayload.senderKey = String(ctx.senderKey);
    const act = String(reqPayload.action || '')
      .trim()
      .toLowerCase();
    const canSyncNative =
      (process.env.AG_METER_TEST_MODE !== '1' ||
        forceNativeInTest ||
        options.forceInTest === true) &&
      reqPayload.syncNative !== false;

    if (act === 'list_quarantined') {
      return { ok: true, quarantinedSessionIds: await getQuarantinedSessionIdsAsync(reqPayload) };
    }

    if (act === 'list_archived_native') {
      const res = await pool.listNativeArchivedIds({
        forceRefresh: reqPayload.forceRefresh === true,
        forceInTest: forceNativeInTest
      });
      const quarantinedIds = await getQuarantinedSessionIdsAsync(reqPayload);
      const qLower = new Set(quarantinedIds.map((id) => id.toLowerCase()));
      const visibleArchivedIds = (res.archivedIds || []).filter(
        (id) =>
          !qLower.has(
            String(id || '')
              .trim()
              .toLowerCase()
          )
      );
      return {
        ok: true,
        archivedIds: visibleArchivedIds,
        quarantinedSessionIds: quarantinedIds,
        authoritative: Boolean(res.authoritative)
      };
    }

    if (act === 'native_archive' || act === 'native_unarchive') {
      const ids = normalizeIdList(
        reqPayload.sessionIds || reqPayload.conversationIds || reqPayload.conversationId
      );
      const archived = act === 'native_archive';
      const synced = [];
      const errors = [];
      for (const cid of ids) {
        const r = await pool.safeUpdateConversationAnnotations(
          cid,
          { archived },
          {
            forceInTest: forceNativeInTest
          }
        );
        if (r.ok) synced.push(cid);
        else errors.push({ conversationId: cid, error: r.reason });
      }
      if (synced.length > 0) {
        try {
          for (const cid of synced) storageMod.invalidateStorageStatsCache?.(cid);
        } catch {}
        emitDelta({ type: 'annotations', sessionIds: synced, patch: { archived } }, ctx);
      }
      return {
        ok: synced.length > 0 || errors.length === 0,
        archived,
        updatedIds: synced,
        ...(errors.length > 0 ? { errors } : {})
      };
    }

    const dispatchFn = batchMod.dispatchSessionBatchAction || batchMod.handleSessionBatchAction;
    if (typeof dispatchFn !== 'function') {
      return { ok: false, error: 'session_batch_dispatcher_unavailable' };
    }

    const unifiedBatchDir = resolveUnifiedBatchStateDir(reqPayload);
    const dispatchOpts = {
      ...(ctx.senderKey ? { senderKey: String(ctx.senderKey) } : {}),
      ...(unifiedBatchDir && !reqPayload.stateDir ? { stateDir: unifiedBatchDir } : {}),
      ...(reqPayload.skipBackup === true ? { requirePermanentPhrase: true } : {}),
      ...(!allowTestOverrides ? { allowIssueTokenAction: false } : {})
    };
    const isBatchDelete = act === 'delete' || act === 'delete_sessions' || act === 'batch_delete';
    const isPermanentDelete =
      isBatchDelete && reqPayload.skipBackup === true && reqPayload.permanentConfirmed === true;
    const isBatchUndo = act === 'undo' || act === 'undo_transaction' || act === 'restore';

    const executeBatchCore = async (vaultLockHeld = false) => {
      let lsQuarantinePrevById = {};
      let lsQuarantineUsed = false;
      let lsPermanentPurgeRes = null;

      if (isBatchDelete && canSyncNative) {
        const ids = normalizeIdList(reqPayload.sessionIds || reqPayload.conversationIds || []);
        const runningLower = new Set(
          normalizeIdList(reqPayload.runningSessionIds || []).map((x) => x.toLowerCase())
        );
        let appDirsForCheck = [];
        try {
          appDirsForCheck =
            typeof storageMod.resolveAppDataDirs === 'function'
              ? storageMod.resolveAppDataDirs(reqPayload)
              : typeof batchMod.resolveBatchAppDataDirs === 'function'
                ? batchMod.resolveBatchAppDataDirs(dispatchOpts)
                : [];
        } catch {
          appDirsForCheck = [];
        }
        if (
          reqPayload.skipActiveWriteCheck !== true &&
          typeof storageMod.detectRecentlyModifiedSessionsAsync === 'function' &&
          appDirsForCheck.length > 0 &&
          ids.length > 0
        ) {
          try {
            const recentIds = await storageMod.detectRecentlyModifiedSessionsAsync(
              ids,
              appDirsForCheck,
              Date.now()
            );
            for (const rcid of recentIds) runningLower.add(String(rcid || '').toLowerCase());
          } catch {}
        }
        const blockedIds = ids.filter((id) => runningLower.has(id.toLowerCase()));
        const eligibleIds = ids.filter((id) => !runningLower.has(id.toLowerCase()));
        if (blockedIds.length > 0 && reqPayload.skipRunning !== true) {
          return {
            ok: false,
            code: 'RUNNING_SESSION_LOCKED',
            error: `检测到 ${blockedIds.length} 个正在运行中的会话，已拦截删除以防损坏正在写入的对话账本`,
            blockedRunningIds: blockedIds
          };
        }
        if (eligibleIds.length === 0 && ids.length > 0) {
          return {
            ok: false,
            code: 'ALL_TARGETS_RUNNING_LOCKED',
            error: '所选会话均正在运行中，已全部拦截保护',
            blockedRunningIds: blockedIds
          };
        }
        if (blockedIds.length > 0) {
          reqPayload.runningSessionIds = Array.from(
            new Set([
              ...(Array.isArray(reqPayload.runningSessionIds) ? reqPayload.runningSessionIds : []),
              ...blockedIds
            ])
          );
        }
        const liveFingerprints =
          reqPayload.skipFingerprintCheck === true || appDirsForCheck.length === 0
            ? null
            : typeof batchMod.computeSessionCoreFingerprintsSync === 'function'
              ? batchMod.computeSessionCoreFingerprintsSync(eligibleIds, appDirsForCheck, fsImpl)
              : null;
        const preSpec = {
          action: isPermanentDelete ? 'delete_permanent' : 'delete_vault',
          mode: isPermanentDelete ? 'permanent' : 'vault',
          senderKey: reqPayload.senderKey || '',
          strictSender: Boolean(ctx.senderKey),
          requireStateful: Boolean(ctx.senderKey || isPermanentDelete),
          currentFingerprints: liveFingerprints,
          consume: false
        };
        let preCheck = { ok: false };
        if (reqPayload.confirmed === true && eligibleIds.length > 0) {
          preCheck = batchMod.verifyBatchConfirmation(reqPayload, {
            ...preSpec,
            sessionIds: eligibleIds
          });
          if (!preCheck.ok && blockedIds.length > 0 && reqPayload.skipRunning === true) {
            preCheck = batchMod.verifyBatchConfirmation(reqPayload, {
              ...preSpec,
              sessionIds: ids
            });
          } else if (!preCheck.ok && blockedIds.length === 0) {
            preCheck = batchMod.verifyBatchConfirmation(reqPayload, {
              ...preSpec,
              sessionIds: ids
            });
          }
        }

        if (preCheck.ok && isPermanentDelete) {
          if (
            String(reqPayload.permanentPhrase || '')
              .trim()
              .toUpperCase() === 'DELETE'
          ) {
            lsPermanentPurgeRes = await purgeConversationsViaLsThenDisk(eligibleIds, reqPayload, {
              forceInTest: forceNativeInTest
            });
            if (lsPermanentPurgeRes.nativeDeletedIds.length > 0) {
              reqPayload.allowMissing = true;
              reqPayload.skipFingerprintCheck = true;
            }
          }
        } else if (preCheck.ok && !isPermanentDelete) {
          const companionBackupIds = [];
          const allowCompanions = reqPayload.includeCompanionFiles !== false;
          for (const cid of eligibleIds) {
            const upd = await pool.safeUpdateConversationAnnotations(
              cid,
              { archived: true },
              {
                forceInTest: forceNativeInTest
              }
            );
            if (upd.ok) {
              lsQuarantineUsed = true;
              lsQuarantinePrevById[cid] = resolvePrevAnnotationsWithFallback(
                cid,
                upd.prevAnnotations,
                reqPayload
              );
            } else if (allowCompanions) {
              companionBackupIds.push(cid);
            }
          }
          if (lsQuarantineUsed && reqPayload.includeCompanionFiles === undefined) {
            reqPayload.includeCompanionFiles = companionBackupIds.length > 0;
            reqPayload.companionSessionIds = companionBackupIds;
          }
        }
      }

      const out = await dispatchFn(reqPayload, dispatchOpts);
      if (!out || out.ok === false) {
        if (lsQuarantineUsed && Object.keys(lsQuarantinePrevById).length > 0) {
          for (const [cid, prevAnn] of Object.entries(lsQuarantinePrevById)) {
            await pool
              .safeUpdateConversationAnnotations(
                cid,
                { archived: Boolean(prevAnn?.archived) },
                {
                  forceInTest: forceNativeInTest
                }
              )
              .catch(() => {});
          }
        }
        return out;
      }

      const nativeSyncedIds = [];
      const nativeErrors = [];

      if (
        act === 'archive' ||
        act === 'set_archived' ||
        act === 'batch_archive' ||
        act === 'unarchive' ||
        act === 'batch_unarchive' ||
        act === 'archive_cleanup' ||
        act === 'batch_archive_cleanup'
      ) {
        const archived =
          act === 'unarchive' || act === 'batch_unarchive' ? false : reqPayload.archived !== false;
        const ids = normalizeIdList(out.updatedIds || reqPayload.sessionIds || []);
        if (canSyncNative) {
          for (const cid of ids) {
            const patch = { archived };
            if (archived && reqPayload.unpinOnArchive === true) patch.pinned = false;
            const r = await pool.safeUpdateConversationAnnotations(cid, patch, {
              forceInTest: forceNativeInTest
            });
            if (r.ok) nativeSyncedIds.push(cid);
            else if (!r.skipped) nativeErrors.push({ conversationId: cid, error: r.reason });
          }
        }
        for (const cid of ids) storageMod.invalidateStorageStatsCache?.(cid);
        emitDelta({ type: 'annotations', sessionIds: ids, patch: { archived } }, ctx);
      } else if (
        act === 'pin' ||
        act === 'set_pinned' ||
        act === 'batch_pin' ||
        act === 'unpin' ||
        act === 'batch_unpin'
      ) {
        const pinned =
          act === 'unpin' || act === 'batch_unpin' ? false : reqPayload.pinned !== false;
        const ids = normalizeIdList(out.updatedIds || reqPayload.sessionIds || []);
        if (canSyncNative) {
          for (const cid of ids) {
            const r = await pool.safeUpdateConversationAnnotations(
              cid,
              { pinned },
              { forceInTest: forceNativeInTest }
            );
            if (r.ok) nativeSyncedIds.push(cid);
            else if (!r.skipped) nativeErrors.push({ conversationId: cid, error: r.reason });
          }
        }
        for (const cid of ids) storageMod.invalidateStorageStatsCache?.(cid);
        emitDelta({ type: 'annotations', sessionIds: ids, patch: { pinned } }, ctx);
      } else if (isBatchDelete) {
        const ids = normalizeIdList(out.deletedIds || []);
        const effectiveMode = out.permanent ? 'permanent' : 'vault';
        const effectiveQuarantined = Boolean(!out.permanent && lsQuarantineUsed);
        out.mode = effectiveMode;
        out.quarantined = effectiveQuarantined;
        if (lsPermanentPurgeRes) {
          nativeSyncedIds.push(...lsPermanentPurgeRes.nativeDeletedIds);
          nativeErrors.push(...lsPermanentPurgeRes.nativeErrors);
          await clearQuarantinedSessionsAsync(reqPayload, ids);
          pool.removeIdsLocally(ids);
        } else if (lsQuarantineUsed && ids.length > 0) {
          const quarantinedOnlyIds = ids.filter((cid) => Object.hasOwn(lsQuarantinePrevById, cid));
          nativeSyncedIds.push(...quarantinedOnlyIds);
          await recordQuarantinedSessionsAsync(
            reqPayload,
            quarantinedOnlyIds.map((cid) => ({
              sessionId: cid,
              txId: out.txId || '',
              prevAnnotations: resolvePrevAnnotationsWithFallback(
                cid,
                lsQuarantinePrevById[cid],
                reqPayload
              )
            }))
          );
        }
        if (ids.length > 0) {
          let draftReclaimRes = null;
          try {
            if (typeof storageMod?.reclaimComposerDrafts === 'function') {
              draftReclaimRes = await storageMod.reclaimComposerDrafts({
                ...(reqPayload.appDataDir ? { appDataDir: reqPayload.appDataDir } : {}),
                ...(Array.isArray(reqPayload.appDataDirs)
                  ? { appDataDirs: reqPayload.appDataDirs }
                  : {}),
                ...(reqPayload.stateDir ? { stateDir: reqPayload.stateDir } : {}),
                ...(reqPayload.draftsHome ? { draftsHome: reqPayload.draftsHome } : {}),
                ...(reqPayload.agDir ? { agDir: reqPayload.agDir } : {}),
                mode: 'sessions',
                conversationIds: ids,
                sessionIds: ids,
                confirmed: true,
                skipVault: Boolean(out.permanent),
                _vaultLockAlreadyHeld: vaultLockHeld
              });
            }
          } catch {}
          if (
            !out.permanent &&
            out.txId &&
            typeof storageMod?.recordDeleteLinkAsync === 'function'
          ) {
            try {
              await storageMod.recordDeleteLinkAsync(
                out.txId,
                {
                  batchStateDir:
                    dispatchOpts.stateDir || reqPayload.stateDir || unifiedBatchDir || '',
                  deletedIds: ids,
                  createdAt: Date.now(),
                  totalBytes: Number(out.totalBytes) || 0,
                  totalFiles: Number(out.totalFiles) || 0,
                  companionFileCount: Number(out.companionFileCount) || 0,
                  draftReclaimTxId: draftReclaimRes?.txId || null,
                  bookmarkReclaimTxId: null,
                  prevAnnotationsById: lsQuarantinePrevById,
                  quarantined: lsQuarantineUsed,
                  undoneAt: null
                },
                reqPayload
              );
            } catch {}
          }
          for (const cid of ids) storageMod.invalidateStorageStatsCache?.(cid);
          if (draftReclaimRes && draftReclaimRes.draftsChanged) {
            out.draftsChanged = true;
            out.draftReclaimTxId = draftReclaimRes.txId || null;
          }
          if (Number(out.removedBookmarkCount) > 0) {
            out.bookmarksChanged = true;
          }
          notifySideEffects(out, ctx);
          emitDelta(
            {
              type: 'delete',
              mode: out.permanent ? 'permanent' : 'vault',
              quarantined: lsQuarantineUsed,
              sessionIds: ids,
              txId: out.txId || ''
            },
            ctx
          );
        }
      } else if (isBatchUndo) {
        const undoneAct = String(out.action || '')
          .trim()
          .toLowerCase();
        const restoredIds = normalizeIdList(out.restoredIds || []);
        const qPrevById = await clearQuarantinedSessionsAsync(reqPayload, restoredIds);
        const annMap =
          out.restoredAnnotationsById && typeof out.restoredAnnotationsById === 'object'
            ? out.restoredAnnotationsById
            : {};
        let linkRec = null;
        if (
          undoneAct === 'delete' &&
          out.txId &&
          typeof storageMod?.readDeleteLinkAsync === 'function'
        ) {
          try {
            linkRec = await storageMod.readDeleteLinkAsync(out.txId, reqPayload);
          } catch {
            linkRec = null;
          }
        }
        if (
          undoneAct === 'delete' &&
          linkRec?.draftReclaimTxId &&
          typeof storageMod?.restoreReclaimedStorage === 'function'
        ) {
          try {
            const dr = await storageMod.restoreReclaimedStorage(linkRec.draftReclaimTxId, {
              ...reqPayload,
              _vaultLockAlreadyHeld: vaultLockHeld
            });
            if (dr && dr.ok) {
              if (dr.draftsChanged) out.draftsChanged = true;
              if (Array.isArray(dr.restoredDraftScopeKeys))
                out.restoredDraftScopeKeys = dr.restoredDraftScopeKeys;
              out.restoredDraftCount =
                Number(dr.restoredDraftCount) ||
                (Array.isArray(dr.restoredDraftScopeKeys) ? dr.restoredDraftScopeKeys.length : 0);
            }
          } catch {}
        }
        if (
          undoneAct === 'delete' &&
          out.txId &&
          typeof storageMod?.markDeleteLinkUndoneAsync === 'function'
        ) {
          try {
            await storageMod.markDeleteLinkUndoneAsync(out.txId, reqPayload);
          } catch {}
        }
        const mergedPrevAnn = {
          ...annMap,
          ...(linkRec?.prevAnnotationsById && typeof linkRec.prevAnnotationsById === 'object'
            ? linkRec.prevAnnotationsById
            : {}),
          ...qPrevById
        };
        if (Object.keys(mergedPrevAnn).length > 0) {
          out.restoredAnnotationsById = mergedPrevAnn;
        }
        if (canSyncNative) {
          if (
            undoneAct === 'set_archived' ||
            undoneAct === 'archive_cleanup' ||
            undoneAct === 'set_pinned'
          ) {
            for (const [cid, prevAnn] of Object.entries(annMap)) {
              const patch =
                undoneAct === 'set_pinned'
                  ? { pinned: Boolean(prevAnn?.pinned) }
                  : {
                      archived: Boolean(prevAnn?.archived),
                      ...(undoneAct === 'archive_cleanup'
                        ? { pinned: Boolean(prevAnn?.pinned) }
                        : {})
                    };
              const r = await pool.safeUpdateConversationAnnotations(cid, patch, {
                forceInTest: forceNativeInTest
              });
              if (r.ok) nativeSyncedIds.push(cid);
              else if (!r.skipped) nativeErrors.push({ conversationId: cid, error: r.reason });
            }
          } else if (undoneAct === 'delete' && restoredIds.length > 0) {
            for (const cid of restoredIds) {
              const prevAnn = mergedPrevAnn[cid] || { archived: false };
              const patch = {
                archived: Boolean(prevAnn?.archived),
                ...(typeof prevAnn?.pinned === 'boolean' ? { pinned: prevAnn.pinned } : {})
              };
              const r = await pool.safeUpdateConversationAnnotations(cid, patch, {
                forceInTest: forceNativeInTest
              });
              if (r.ok) nativeSyncedIds.push(cid);
              else if (!r.skipped) nativeErrors.push({ conversationId: cid, error: r.reason });
            }
          }
        }
        storageMod.invalidateStorageStatsCache?.(null);
        if (Number(out.restoredBookmarkCount) > 0) {
          out.bookmarksChanged = true;
        }
        if (out.bookmarksChanged || out.draftsChanged) {
          notifySideEffects(out, ctx);
        }
        emitDelta(
          {
            type: 'restore',
            action: undoneAct,
            sessionIds: restoredIds,
            annotationsById: mergedPrevAnn
          },
          ctx
        );
      }

      return {
        ...out,
        ...(canSyncNative
          ? {
              nativeSyncedCount: nativeSyncedIds.length,
              ...(nativeErrors.length > 0 ? { nativeSyncErrors: nativeErrors } : {})
            }
          : {})
      };
    };

    if (
      (isBatchDelete || isBatchUndo) &&
      typeof storageMod?.acquireVaultOperationLock === 'function' &&
      typeof storageMod?.resolveVaultRootDir === 'function'
    ) {
      const dirs =
        typeof storageMod.resolveAppDataDirs === 'function'
          ? storageMod.resolveAppDataDirs(reqPayload)
          : [];
      const vaultRoot = storageMod.resolveVaultRootDir(reqPayload, dirs[0] || '');
      const fspApi = fsImpl.promises || fs.promises;
      const vaultLock = await storageMod.acquireVaultOperationLock(
        fspApi,
        vaultRoot,
        { op: isBatchUndo ? 'restore' : 'reclaim', txId: reqPayload.txId || null },
        { ...reqPayload, createVaultDir: isBatchDelete }
      );
      if (!vaultLock.acquired && !(isBatchUndo && vaultLock.errorCode === 'VAULT_DIR_MISSING')) {
        return {
          ok: false,
          code: vaultLock.errorCode || 'VAULT_OPERATION_IN_PROGRESS',
          error: vaultLock.error || 'Vault is busy'
        };
      }
      try {
        return await executeBatchCore(Boolean(vaultLock.acquired));
      } finally {
        if (vaultLock.acquired && typeof vaultLock.release === 'function') {
          await vaultLock.release();
        }
      }
    }
    return executeBatchCore(false);
  }

  return {
    pool,
    handleSessionStorageStats,
    handleSessionStorageReclaim,
    handleSessionBatchAction,
    safeUpdateConversationAnnotations: (cid, patch, opts) =>
      pool.safeUpdateConversationAnnotations(cid, patch, opts),
    listNativeArchivedIds: (opts) => pool.listNativeArchivedIds(opts),
    getQuarantinedSessionIdsSync
  };
}

let defaultService = null;
function getDefaultSessionLifecycleService() {
  if (!defaultService) defaultService = createSessionLifecycleService();
  return defaultService;
}

module.exports = {
  QUARANTINE_STATE_FILENAME,
  DEFAULT_CLIENT_POOL_TTL_MS,
  DEFAULT_ARCHIVED_INDEX_TTL_MS,
  createNativeConversationClientPool,
  createSessionLifecycleService,
  getDefaultSessionLifecycleService
};
