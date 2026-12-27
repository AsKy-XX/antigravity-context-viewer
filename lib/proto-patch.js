'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');

const OUTSIDE_OF_PROJECT_ID = 'outside-of-project';
const CORTEX_TRAJECTORY_METADATA_DECLARED_LOCI = Object.freeze([1, 7, 18, 19, 26]);
const CASCADE_SUMMARY_DECLARED_LOCI = Object.freeze([9, 17]);

const MAX_VARINT_BYTES = 10;
const SENSITIVE_DIR_NAMES = new Set([
  '.ssh',
  '.aws',
  '.kube',
  '.gemini',
  '.gnupg',
  '.azure',
  '.gcloud'
]);

function makeProtoError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function encodeVarint(value) {
  let n = typeof value === 'bigint' ? value : BigInt(value);
  if (n < 0n) n = BigInt.asUintN(64, n);
  const out = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) byte |= 0x80;
    out.push(byte);
  } while (n > 0n);
  return Buffer.from(out);
}

function decodeVarintBigInt(buf, offset = 0) {
  if (!Buffer.isBuffer(buf) && !(buf instanceof Uint8Array)) {
    throw makeProtoError(
      'ERR_PROTO_INVALID_BUFFER',
      'Expected Buffer for protobuf varint decoding'
    );
  }
  let pos = offset;
  let result = 0n;
  let shift = 0n;
  let count = 0;
  while (pos < buf.length) {
    if (count >= MAX_VARINT_BYTES) {
      throw makeProtoError(
        'ERR_PROTO_VARINT_OVERFLOW',
        `Protobuf varint exceeded ${MAX_VARINT_BYTES} bytes at offset ${offset}`
      );
    }
    const b = BigInt(buf[pos++]);
    count += 1;
    result |= (b & 0x7fn) << shift;
    if ((b & 0x80n) === 0n) {
      return [result, pos];
    }
    shift += 7n;
  }
  throw makeProtoError('ERR_PROTO_TRUNCATED', `Truncated protobuf varint at offset ${offset}`);
}

function encodeFieldVarint(fieldNumber, value) {
  const tag = encodeVarint((BigInt(fieldNumber) << 3n) | 0n);
  return Buffer.concat([tag, encodeVarint(value)]);
}

function encodeFieldBytes(fieldNumber, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf || []);
  const tag = encodeVarint((BigInt(fieldNumber) << 3n) | 2n);
  const len = encodeVarint(payload.length);
  return Buffer.concat([tag, len, payload]);
}

function encodeFieldString(fieldNumber, text) {
  return encodeFieldBytes(fieldNumber, Buffer.from(String(text == null ? '' : text), 'utf8'));
}

function parseRawTlvEntries(inputBuf) {
  const buf = Buffer.isBuffer(inputBuf)
    ? inputBuf
    : inputBuf instanceof Uint8Array
      ? Buffer.from(inputBuf)
      : null;
  if (!buf) {
    throw makeProtoError('ERR_PROTO_INVALID_BUFFER', 'Expected Buffer or Uint8Array');
  }
  const entries = [];
  let pos = 0;
  while (pos < buf.length) {
    const startOffset = pos;
    const [tagBig, afterTag] = decodeVarintBigInt(buf, pos);
    const wireType = Number(tagBig & 7n);
    const fieldNumberBig = tagBig >> 3n;
    if (fieldNumberBig <= 0n || fieldNumberBig > 0x1fffffffn) {
      throw makeProtoError(
        'ERR_PROTO_INVALID_FIELD_NUMBER',
        `Invalid protobuf field number ${fieldNumberBig} at offset ${startOffset}`
      );
    }
    const fieldNumber = Number(fieldNumberBig);
    pos = afterTag;

    if (wireType === 0) {
      const [varintVal, afterVal] = decodeVarintBigInt(buf, pos);
      pos = afterVal;
      entries.push({
        fieldNumber,
        wireType,
        startOffset,
        endOffset: pos,
        rawBytes: buf.subarray(startOffset, pos),
        varint: varintVal,
        valueBytes: null
      });
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) {
        throw makeProtoError(
          'ERR_PROTO_TRUNCATED',
          `Truncated 64-bit field #${fieldNumber} at offset ${startOffset}`
        );
      }
      const valueBytes = buf.subarray(pos, pos + 8);
      pos += 8;
      entries.push({
        fieldNumber,
        wireType,
        startOffset,
        endOffset: pos,
        rawBytes: buf.subarray(startOffset, pos),
        varint: null,
        valueBytes
      });
    } else if (wireType === 2) {
      const [lenBig, afterLen] = decodeVarintBigInt(buf, pos);
      if (lenBig < 0n || lenBig > BigInt(buf.length - afterLen)) {
        throw makeProtoError(
          'ERR_PROTO_TRUNCATED',
          `Length-delimited field #${fieldNumber} exceeds buffer bounds at offset ${startOffset}`
        );
      }
      const len = Number(lenBig);
      const valueBytes = buf.subarray(afterLen, afterLen + len);
      pos = afterLen + len;
      entries.push({
        fieldNumber,
        wireType,
        startOffset,
        endOffset: pos,
        rawBytes: buf.subarray(startOffset, pos),
        varint: null,
        valueBytes
      });
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) {
        throw makeProtoError(
          'ERR_PROTO_TRUNCATED',
          `Truncated 32-bit field #${fieldNumber} at offset ${startOffset}`
        );
      }
      const valueBytes = buf.subarray(pos, pos + 4);
      pos += 4;
      entries.push({
        fieldNumber,
        wireType,
        startOffset,
        endOffset: pos,
        rawBytes: buf.subarray(startOffset, pos),
        varint: null,
        valueBytes
      });
    } else {
      throw makeProtoError(
        'ERR_PROTO_UNSUPPORTED_WIRE_TYPE',
        `Unsupported protobuf wireType=${wireType} on field #${fieldNumber} at offset ${startOffset}`
      );
    }
  }
  return entries;
}

function serializeRawTlvEntries(entries) {
  const chunks = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (Buffer.isBuffer(entry)) chunks.push(entry);
    else if (entry && Buffer.isBuffer(entry.rawBytes)) chunks.push(entry.rawBytes);
  }
  return Buffer.concat(chunks);
}

function assertRoundTripByteExact(inputBuf) {
  const buf = Buffer.isBuffer(inputBuf) ? inputBuf : Buffer.from(inputBuf || []);
  const entries = parseRawTlvEntries(buf);
  const rebuilt = serializeRawTlvEntries(entries);
  if (!rebuilt.equals(buf)) {
    throw makeProtoError(
      'ERR_PROTO_ROUNDTRIP_MISMATCH',
      'Protobuf TLV round-trip serialization did not match original bytes'
    );
  }
  return entries;
}

function patchTlvFields(origBuf, { removeFields = [], appendRawFields = [] } = {}) {
  const orig = Buffer.isBuffer(origBuf) ? origBuf : Buffer.from(origBuf || []);
  const parsedOrig = assertRoundTripByteExact(orig);
  const removeSet = new Set(Array.isArray(removeFields) ? removeFields.map(Number) : []);

  const preservedEntries = [];
  const outputChunks = [];
  for (const entry of parsedOrig) {
    if (removeSet.has(entry.fieldNumber)) continue;
    preservedEntries.push(entry);
    outputChunks.push(entry.rawBytes);
  }

  const appendedFieldNums = new Set();
  for (const rawChunk of Array.isArray(appendRawFields) ? appendRawFields : []) {
    if (!rawChunk || rawChunk.length === 0) continue;
    const chunkEntries = parseRawTlvEntries(rawChunk);
    for (const ce of chunkEntries) {
      appendedFieldNums.add(ce.fieldNumber);
    }
    outputChunks.push(Buffer.from(rawChunk));
  }

  const patched = Buffer.concat(outputChunks);
  const reparsed = assertRoundTripByteExact(patched);
  const untouchedFilter = (entry) =>
    !removeSet.has(entry.fieldNumber) && !appendedFieldNums.has(entry.fieldNumber);
  const origUntouched = parsedOrig.filter(untouchedFilter);
  const nextUntouched = reparsed.filter(untouchedFilter);

  if (origUntouched.length !== nextUntouched.length) {
    throw makeProtoError(
      'ERR_PROTO_ROUNDTRIP_MISMATCH',
      'Preserved protobuf field count changed after patching'
    );
  }
  for (let i = 0; i < origUntouched.length; i += 1) {
    if (!origUntouched[i].rawBytes.equals(nextUntouched[i].rawBytes)) {
      throw makeProtoError(
        'ERR_PROTO_ROUNDTRIP_MISMATCH',
        `Preserved protobuf field #${origUntouched[i].fieldNumber} byte mismatch after patching`
      );
    }
  }
  return patched;
}

function encodeTimestampProto(secondsBig, nanosNum = 0) {
  const parts = [];
  const sec =
    typeof secondsBig === 'bigint'
      ? secondsBig
      : BigInt(Math.max(0, Math.trunc(Number(secondsBig) || 0)));
  const nanos = Math.max(0, Math.min(999999999, Math.trunc(Number(nanosNum) || 0)));
  if (sec > 0n) parts.push(encodeFieldVarint(1, sec));
  if (nanos > 0) parts.push(encodeFieldVarint(2, nanos));
  return Buffer.concat(parts);
}

function decodeTimestampProto(buf) {
  if (!buf || buf.length === 0) return { seconds: 0n, nanos: 0 };
  let seconds = 0n;
  let nanos = 0;
  for (const entry of parseRawTlvEntries(buf)) {
    if (entry.fieldNumber === 1 && entry.wireType === 0) seconds = entry.varint;
    if (entry.fieldNumber === 2 && entry.wireType === 0) nanos = Number(entry.varint);
  }
  return { seconds, nanos };
}

function normalizePathSlashesForCompare(rawPath, platform = process.platform) {
  const cleaned = String(rawPath || '').replace(/[\\/]+$/, '') || String(rawPath || '');
  if (platform === 'win32') return cleaned.replace(/\\/g, '/').toLowerCase();
  if (platform === 'darwin') return cleaned.replace(/\\/g, '/').toLowerCase();
  return cleaned;
}

function hasWindowsShort83Segment(rawPath) {
  const segments = String(rawPath || '')
    .split(/[\\/]+/)
    .filter(Boolean);
  for (const seg of segments) {
    if (/~\d+(?:\.[^.]+)?$/.test(seg) && seg.length <= 12) {
      return true;
    }
  }
  return false;
}

function isForbiddenWorkspacePath(candidatePath, options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const raw = String(candidatePath || '').trim();
  if (!raw) return { forbidden: true, reason: 'empty_path' };

  const normalized = normalizePathSlashesForCompare(raw, platform);
  const parsed = path.parse(raw);
  const rootNorm = normalizePathSlashesForCompare(parsed.root || '/', platform);

  if (normalized === rootNorm || normalized === '/' || /^[a-z]:\/?$/.test(normalized)) {
    return { forbidden: true, reason: 'filesystem_root' };
  }

  const homeNorm = homeDir
    ? normalizePathSlashesForCompare(
        platform === 'win32'
          ? path.resolve(homeDir)
          : path.posix.resolve(String(homeDir).replace(/\\/g, '/')),
        platform
      )
    : '';
  if (homeNorm && normalized === homeNorm) {
    return { forbidden: true, reason: 'user_home_root' };
  }

  const blockedExactRoots = [];
  if (platform === 'win32') {
    for (const envKey of ['APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'SYSTEMROOT', 'WINDIR']) {
      const val = String(env[envKey] || '').trim();
      if (val)
        blockedExactRoots.push({
          path: normalizePathSlashesForCompare(path.resolve(val), platform),
          reason: `env_${envKey.toLowerCase()}`,
          subtree: envKey === 'SYSTEMROOT' || envKey === 'WINDIR'
        });
    }
    if (homeDir) {
      blockedExactRoots.push({
        path: normalizePathSlashesForCompare(path.join(homeDir, 'AppData'), platform),
        reason: 'appdata_root',
        subtree: false
      });
      blockedExactRoots.push({
        path: normalizePathSlashesForCompare(path.join(homeDir, 'AppData', 'Roaming'), platform),
        reason: 'appdata_roaming',
        subtree: false
      });
      blockedExactRoots.push({
        path: normalizePathSlashesForCompare(path.join(homeDir, 'AppData', 'Local'), platform),
        reason: 'appdata_local',
        subtree: false
      });
    }
    const drive = /^[a-z]:/i.exec(raw)?.[0]?.toLowerCase() || 'c:';
    for (const sysRel of ['windows', 'program files', 'program files (x86)']) {
      blockedExactRoots.push({
        path: `${drive}/${sysRel}`,
        reason: 'os_system_dir',
        subtree: true
      });
    }
  } else {
    for (const sysDir of [
      '/etc',
      '/usr',
      '/bin',
      '/sbin',
      '/var',
      '/proc',
      '/sys',
      '/dev',
      '/system',
      '/library',
      '/private/etc',
      '/private/var',
      '/private/tmp'
    ]) {
      blockedExactRoots.push({
        path: normalizePathSlashesForCompare(sysDir, platform),
        reason: 'os_system_dir',
        subtree: true
      });
    }
    if (platform === 'darwin' && homeDir) {
      blockedExactRoots.push({
        path: normalizePathSlashesForCompare(
          path.posix.join(String(homeDir).replace(/\\/g, '/'), 'Library'),
          platform
        ),
        reason: 'macos_user_library',
        subtree: true
      });
    }
  }

  for (const blocked of blockedExactRoots) {
    if (!blocked.path) continue;
    if (normalized === blocked.path) {
      return { forbidden: true, reason: blocked.reason };
    }
    if (blocked.subtree && normalized.startsWith(`${blocked.path}/`)) {
      return { forbidden: true, reason: blocked.reason };
    }
  }

  const segments = normalized.split('/').filter(Boolean);
  for (const seg of segments) {
    if (SENSITIVE_DIR_NAMES.has(seg.toLowerCase())) {
      return { forbidden: true, reason: `sensitive_dir_${seg.toLowerCase()}` };
    }
  }

  return { forbidden: false, reason: '' };
}

function fileUriToLocalPath(rawUriOrPath, options = {}) {
  const platform = options.platform || process.platform;
  const raw = String(rawUriOrPath || '').trim();
  if (!raw) throw makeProtoError('ERR_REHOME_INVALID_URI', 'Empty workspace URI or path');
  if (/^(?:ssh|vscode-remote|https?|sftp|ftp|citc):\/\//i.test(raw)) {
    throw makeProtoError(
      'ERR_REHOME_UNSUPPORTED_ENV',
      `Remote or non-file URI is not supported: ${raw}`
    );
  }
  if (/^file:\/\//i.test(raw)) {
    try {
      if (platform === 'win32') {
        const parsed = new URL(raw);
        if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') {
          throw makeProtoError(
            'ERR_REHOME_UNSUPPORTED_ENV',
            `UNC network file URI is not supported: ${raw}`
          );
        }
        let decoded = decodeURIComponent(parsed.pathname || '');
        if (/^\/[a-zA-Z]:/.test(decoded)) {
          decoded = decoded.slice(1);
        }
        return path.win32.normalize(decoded);
      }
      return fileURLToPath(raw);
    } catch (err) {
      if (err && err.code) throw err;
      throw makeProtoError('ERR_REHOME_INVALID_URI', `Malformed file URI: ${raw}`);
    }
  }
  if (platform === 'win32' && /^\\\\/.test(raw)) {
    throw makeProtoError('ERR_REHOME_UNSUPPORTED_ENV', `UNC path is not supported: ${raw}`);
  }
  return platform === 'win32' ? path.win32.resolve(raw) : path.posix.resolve(raw);
}

function buildDualFileUrisFromCanonicalPath(canonicalPath, rawPreferredUri = '', options = {}) {
  const platform = options.platform || process.platform;
  if (platform === 'win32') {
    const posixSlash = String(canonicalPath).replace(/\\/g, '/');
    const m = /^([a-zA-Z]):(\/.*)?$/.exec(posixSlash);
    if (!m) {
      throw makeProtoError(
        'ERR_REHOME_INVALID_URI',
        `Expected Windows drive path, got: ${canonicalPath}`
      );
    }
    const driveLower = m[1].toLowerCase();
    const restSegments = (m[2] || '')
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg));
    const suffix = restSegments.length > 0 ? `/${restSegments.join('/')}` : '/';
    const workspaceFolderAbsoluteUri = `file:///${driveLower}:${suffix}`;
    const defaultEncodedUri = `file:///${driveLower}%3A${suffix}`;
    const trimmedPreferred = typeof rawPreferredUri === 'string' ? rawPreferredUri.trim() : '';
    const prefersPlainColon = /^file:\/\/\/[a-zA-Z]:\//.test(trimmedPreferred);
    const folderUriEncoded = prefersPlainColon ? workspaceFolderAbsoluteUri : defaultEncodedUri;
    return { folderUriEncoded, workspaceFolderAbsoluteUri };
  }
  const href = pathToFileURL(canonicalPath).href;
  return { folderUriEncoded: href, workspaceFolderAbsoluteUri: href };
}

function normalizeWorkspaceUriPair(rawInput, options = {}) {
  const platform = options.platform || process.platform;
  const fsImpl = options.fs || fs;
  const realpathFn =
    typeof options.realpathSync === 'function'
      ? options.realpathSync
      : typeof fsImpl.realpathSync?.native === 'function'
        ? fsImpl.realpathSync.native
        : fsImpl.realpathSync;

  const rawText = String(rawInput || '').trim();
  const localPath = fileUriToLocalPath(rawText, options);

  if (platform === 'win32' && hasWindowsShort83Segment(localPath)) {
    throw makeProtoError(
      'ERR_REHOME_FORBIDDEN_PATH',
      `Windows 8.3 short path is rejected: ${localPath}`
    );
  }

  const rawCheck = isForbiddenWorkspacePath(localPath, options);
  if (rawCheck.forbidden) {
    throw makeProtoError(
      'ERR_REHOME_FORBIDDEN_PATH',
      `Forbidden workspace directory (${rawCheck.reason}): ${localPath}`
    );
  }

  let canonicalRealPath = localPath;
  if (options.requireExisting !== false) {
    let stat = null;
    try {
      stat = fsImpl.statSync(localPath);
    } catch {
      throw makeProtoError(
        'ERR_REHOME_TARGET_NOT_FOUND',
        `Workspace directory does not exist: ${localPath}`
      );
    }
    if (!stat || !stat.isDirectory()) {
      throw makeProtoError(
        'ERR_REHOME_TARGET_NOT_FOUND',
        `Workspace path is not a directory: ${localPath}`
      );
    }
    try {
      canonicalRealPath = realpathFn(localPath);
    } catch {
      throw makeProtoError(
        'ERR_REHOME_TARGET_NOT_FOUND',
        `Unable to resolve realpath for: ${localPath}`
      );
    }
  } else {
    try {
      canonicalRealPath = realpathFn(localPath);
    } catch {
      canonicalRealPath = localPath;
    }
  }

  const realCheck = isForbiddenWorkspacePath(canonicalRealPath, options);
  if (realCheck.forbidden) {
    throw makeProtoError(
      'ERR_REHOME_FORBIDDEN_PATH',
      `Workspace symlink/junction resolves to forbidden directory (${realCheck.reason}): ${canonicalRealPath}`
    );
  }

  const { folderUriEncoded, workspaceFolderAbsoluteUri } = buildDualFileUrisFromCanonicalPath(
    canonicalRealPath,
    /^file:\/\//i.test(rawText) ? rawText : '',
    options
  );

  const verifyA = fileUriToLocalPath(folderUriEncoded, options);
  const verifyB = fileUriToLocalPath(workspaceFolderAbsoluteUri, options);
  let realA = verifyA;
  let realB = verifyB;
  try {
    realA = realpathFn(verifyA);
  } catch {}
  try {
    realB = realpathFn(verifyB);
  } catch {}
  if (
    normalizePathSlashesForCompare(realA, platform) !==
    normalizePathSlashesForCompare(realB, platform)
  ) {
    throw makeProtoError(
      'ERR_REHOME_URI_MISMATCH',
      'Derived workspace URIs do not map to the same canonical directory'
    );
  }

  return {
    localPath,
    canonicalRealPath,
    folderUriEncoded,
    workspaceFolderAbsoluteUri
  };
}

function detectGitMetadataForDir(dirPath, options = {}) {
  const fsImpl = options.fs || fs;
  const platform = options.platform || process.platform;
  const out = {
    isGitRepo: false,
    gitRootPath: '',
    gitRootAbsoluteUri: '',
    originUrl: '',
    branch: ''
  };
  if (!dirPath) return out;

  let cur = dirPath;
  let gitEntryPath = '';
  for (let depth = 0; depth < 16; depth += 1) {
    const cand = path.join(cur, '.git');
    try {
      if (fsImpl.existsSync(cand)) {
        gitEntryPath = cand;
        out.gitRootPath = cur;
        break;
      }
    } catch {
      break;
    }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  if (!gitEntryPath) return out;

  out.isGitRepo = true;
  try {
    const uriPair = buildDualFileUrisFromCanonicalPath(out.gitRootPath, '', { platform });
    out.gitRootAbsoluteUri = uriPair.workspaceFolderAbsoluteUri;
  } catch {}

  let gitDir = gitEntryPath;
  try {
    const st = fsImpl.statSync(gitEntryPath);
    if (st.isFile()) {
      const txt = fsImpl.readFileSync(gitEntryPath, 'utf8');
      const m = /^gitdir:\s*(.+)$/im.exec(txt);
      if (m && m[1]) {
        gitDir = path.resolve(out.gitRootPath, m[1].trim());
      }
    }
  } catch {}

  try {
    const headPath = path.join(gitDir, 'HEAD');
    if (fsImpl.existsSync(headPath)) {
      const headRaw = fsImpl.readFileSync(headPath, 'utf8').trim();
      const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(headRaw);
      if (refMatch) out.branch = refMatch[1].trim();
    }
  } catch {}

  try {
    const cfgPath = path.join(gitDir, 'config');
    if (fsImpl.existsSync(cfgPath)) {
      const cfgRaw = fsImpl.readFileSync(cfgPath, 'utf8');
      const remoteSection = /\[remote\s+"origin"\]([\s\S]*?)(?:\n\[|$)/i.exec(cfgRaw);
      if (remoteSection && remoteSection[1]) {
        const urlMatch = /^\s*url\s*=\s*(.+)$/im.exec(remoteSection[1]);
        if (urlMatch && urlMatch[1]) out.originUrl = urlMatch[1].trim();
      }
    }
  } catch {}

  return out;
}

function encodeCortexWorkspaceMetadata(ws = {}) {
  const parts = [];
  if (ws.workspaceFolderAbsoluteUri) {
    parts.push(encodeFieldString(1, ws.workspaceFolderAbsoluteUri));
  }
  if (ws.gitRootAbsoluteUri) {
    parts.push(encodeFieldString(2, ws.gitRootAbsoluteUri));
  }
  if (ws.originUrl || ws.repositoryName) {
    const repoParts = [];
    if (ws.repositoryName) repoParts.push(encodeFieldString(1, ws.repositoryName));
    if (ws.originUrl) repoParts.push(encodeFieldString(2, ws.originUrl));
    if (repoParts.length > 0) {
      parts.push(encodeFieldBytes(3, Buffer.concat(repoParts)));
    }
  }
  if (ws.branch) {
    parts.push(encodeFieldString(4, ws.branch));
  }
  return Buffer.concat(parts);
}

function decodeCortexWorkspaceMetadata(buf) {
  const out = { workspaceFolderAbsoluteUri: '', gitRootAbsoluteUri: '', branch: '' };
  if (!buf || buf.length === 0) return out;
  for (const entry of parseRawTlvEntries(buf)) {
    if (entry.fieldNumber === 1 && entry.wireType === 2) {
      out.workspaceFolderAbsoluteUri = entry.valueBytes.toString('utf8');
    } else if (entry.fieldNumber === 2 && entry.wireType === 2) {
      out.gitRootAbsoluteUri = entry.valueBytes.toString('utf8');
    } else if (entry.fieldNumber === 4 && entry.wireType === 2) {
      out.branch = entry.valueBytes.toString('utf8');
    }
  }
  return out;
}

function inspectTrajectoryMetadataBlob(buf) {
  const entries = parseRawTlvEntries(buf || Buffer.alloc(0));
  const workspaces = [];
  const workspaceUris = [];
  let projectId = '';
  let environmentId = '';
  let parentConversationId = '';
  let rootConversationId = '';
  let nestingDepth = 0;
  let hasMemorySnapshot = false;
  const fieldNumbers = new Set();

  for (const entry of entries) {
    fieldNumbers.add(entry.fieldNumber);
    if (entry.fieldNumber === 1 && entry.wireType === 2) {
      try {
        workspaces.push(decodeCortexWorkspaceMetadata(entry.valueBytes));
      } catch {}
    } else if (entry.fieldNumber === 5 && entry.wireType === 2) {
      parentConversationId = entry.valueBytes.toString('utf8');
    } else if (entry.fieldNumber === 6 && entry.wireType === 2) {
      rootConversationId = entry.valueBytes.toString('utf8');
    } else if (entry.fieldNumber === 7 && entry.wireType === 2) {
      workspaceUris.push(entry.valueBytes.toString('utf8'));
    } else if (entry.fieldNumber === 17 && entry.wireType === 0) {
      nestingDepth = Number(entry.varint);
    } else if (entry.fieldNumber === 18 && entry.wireType === 2) {
      projectId = entry.valueBytes.toString('utf8');
    } else if (entry.fieldNumber === 19 && entry.wireType === 2) {
      environmentId = entry.valueBytes.toString('utf8');
    } else if (entry.fieldNumber === 26) {
      hasMemorySnapshot = true;
    }
  }

  return {
    projectId,
    workspaceUris,
    workspaces,
    environmentId,
    parentConversationId,
    rootConversationId,
    nestingDepth,
    hasMemorySnapshot,
    fieldNumbers: Array.from(fieldNumbers).sort((a, b) => a - b)
  };
}

function tryParseNestedTrajectoryMetadata(buf) {
  if (!buf || buf.length === 0) return null;
  try {
    const entries = parseRawTlvEntries(buf);
    if (entries.length === 0) return null;
    const parsed = inspectTrajectoryMetadataBlob(buf);
    const hasKnownField = Boolean(
      parsed.projectId ||
        parsed.rootConversationId ||
        parsed.parentConversationId ||
        parsed.workspaceUris.length > 0 ||
        parsed.workspaces.length > 0
    );
    if (!hasKnownField) return null;
    if (parsed.projectId && /[\x00-\x1f\x7f]/.test(parsed.projectId)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function inspectRawSummaryBlob(buf) {
  const entries = parseRawTlvEntries(buf || Buffer.alloc(0));
  const workspaces = [];
  let title = '';
  let stepCount = 0;
  let lastModified = { seconds: 0n, nanos: 0 };
  let trajectoryId = '';
  let projectId = '';
  let rootConversationId = '';
  let metadata = null;
  let rawMetadataBytes = null;
  const fieldNumbers = new Set();

  for (const entry of entries) {
    fieldNumbers.add(entry.fieldNumber);
    if (entry.fieldNumber === 1 && entry.wireType === 2) {
      title = entry.valueBytes.toString('utf8');
    } else if (entry.fieldNumber === 2 && entry.wireType === 0) {
      stepCount = Number(entry.varint);
    } else if (entry.fieldNumber === 3 && entry.wireType === 2) {
      try {
        lastModified = decodeTimestampProto(entry.valueBytes);
      } catch {}
    } else if (entry.fieldNumber === 4 && entry.wireType === 2) {
      trajectoryId = entry.valueBytes.toString('utf8');
    } else if (entry.fieldNumber === 9 && entry.wireType === 2) {
      try {
        workspaces.push(decodeCortexWorkspaceMetadata(entry.valueBytes));
      } catch {}
    } else if (entry.fieldNumber === 17 && entry.wireType === 2) {
      const nestedMeta = tryParseNestedTrajectoryMetadata(entry.valueBytes);
      if (nestedMeta) {
        metadata = nestedMeta;
        rawMetadataBytes = entry.valueBytes;
        projectId = nestedMeta.projectId || '';
        rootConversationId = nestedMeta.rootConversationId || '';
      } else {
        projectId = entry.valueBytes.toString('utf8');
      }
    }
  }

  return {
    title,
    stepCount,
    lastModified,
    trajectoryId,
    workspaces,
    projectId,
    rootConversationId,
    metadata,
    rawMetadataBytes,
    fieldNumbers: Array.from(fieldNumbers).sort((a, b) => a - b)
  };
}

function patchTrajectoryMetadataBlob(
  origBuf,
  {
    targetProjectId,
    workspaceTargets = [],
    isOutsideOfProject = false,
    parentConversationId = '',
    rootConversationId = ''
  } = {}
) {
  const isOutside = isOutsideOfProject === true || targetProjectId === OUTSIDE_OF_PROJECT_ID;
  const effectiveProjectId = isOutside
    ? OUTSIDE_OF_PROJECT_ID
    : String(targetProjectId || '').trim();
  if (!effectiveProjectId) {
    throw makeProtoError(
      'ERR_REHOME_TARGET_NOT_FOUND',
      'Target projectId is required for metadata patch'
    );
  }

  const cleanParentConversationId = String(parentConversationId || '').trim();
  const cleanRootConversationId = String(rootConversationId || '').trim();
  const appendRawFields = [];
  if (!isOutside) {
    for (const ws of workspaceTargets) {
      const wsMsg = encodeCortexWorkspaceMetadata(ws);
      appendRawFields.push(encodeFieldBytes(1, wsMsg));
    }
    for (const ws of workspaceTargets) {
      if (ws.folderUriEncoded) {
        appendRawFields.push(encodeFieldString(7, ws.folderUriEncoded));
      }
    }
  }
  if (cleanParentConversationId) {
    appendRawFields.push(encodeFieldString(5, cleanParentConversationId));
  }
  if (cleanRootConversationId) {
    appendRawFields.push(encodeFieldString(6, cleanRootConversationId));
  }
  appendRawFields.push(encodeFieldString(18, effectiveProjectId));

  const removeFields = [1, 7, 18, 19, 26];
  if (cleanParentConversationId) removeFields.push(5);
  if (cleanRootConversationId) removeFields.push(6);

  return patchTlvFields(origBuf || Buffer.alloc(0), {
    removeFields,
    appendRawFields
  });
}

function patchCascadeTrajectorySummary(
  origRawSummaryBuf,
  {
    targetProjectId,
    workspaceTargets = [],
    isOutsideOfProject = false,
    rootConversationId = '',
    trajectoryId = '',
    metadataBlobBuf = null,
    fallbackTitle = '',
    fallbackStepCount = null,
    fallbackCreatedAtMs = null,
    bumpModifiedTimeMs = Date.now()
  } = {}
) {
  let baseOrig = Buffer.isBuffer(origRawSummaryBuf)
    ? origRawSummaryBuf
    : Buffer.from(origRawSummaryBuf || []);
  const isOutside = isOutsideOfProject === true || targetProjectId === OUTSIDE_OF_PROJECT_ID;
  const effectiveProjectId = isOutside
    ? OUTSIDE_OF_PROJECT_ID
    : String(targetProjectId || '').trim();
  if (!effectiveProjectId) {
    throw makeProtoError(
      'ERR_REHOME_TARGET_NOT_FOUND',
      'Target projectId is required for summary patch'
    );
  }

  const hasValidMetadataFallback = Buffer.isBuffer(metadataBlobBuf) && metadataBlobBuf.length > 0;
  let parsedMeta = null;
  try {
    parsedMeta = inspectRawSummaryBlob(baseOrig);
  } catch (parseErr) {
    if (!hasValidMetadataFallback) throw parseErr;
    baseOrig = Buffer.alloc(0);
    parsedMeta = inspectRawSummaryBlob(baseOrig);
  }

  const effectiveNowMs = Number.isFinite(Number(bumpModifiedTimeMs))
    ? Number(bumpModifiedTimeMs)
    : Date.now();
  const nowSec = BigInt(Math.floor(effectiveNowMs / 1000));
  const nextSec =
    parsedMeta.lastModified.seconds >= nowSec ? parsedMeta.lastModified.seconds + 1n : nowSec;
  const nextNanos = (parsedMeta.lastModified.nanos + 1000000) % 1000000000;

  const cleanTrajectoryId = String(trajectoryId || '').trim();
  const baseNestedMetaBuf = parsedMeta.rawMetadataBytes
    ? parsedMeta.rawMetadataBytes
    : hasValidMetadataFallback
      ? metadataBlobBuf
      : Buffer.alloc(0);
  const patchedNestedMeta = patchTrajectoryMetadataBlob(baseNestedMetaBuf, {
    targetProjectId: effectiveProjectId,
    workspaceTargets,
    isOutsideOfProject: isOutside,
    rootConversationId
  });

  const appendRawFields = [];
  const synthesizedFromEmpty = baseOrig.length === 0;
  const existingFields = new Set(parsedMeta.fieldNumbers || []);
  if (synthesizedFromEmpty) {
    const cleanTitle = String(fallbackTitle || '').trim();
    if (cleanTitle) appendRawFields.push(encodeFieldString(1, cleanTitle));
    const stepCnt = Number(fallbackStepCount);
    if (Number.isInteger(stepCnt) && stepCnt > 0) {
      appendRawFields.push(encodeFieldVarint(2, stepCnt));
    }
    if (!existingFields.has(5)) appendRawFields.push(encodeFieldVarint(5, 1));
    if (!existingFields.has(7)) {
      const createdMs = Number.isFinite(Number(fallbackCreatedAtMs))
        ? Number(fallbackCreatedAtMs)
        : effectiveNowMs;
      appendRawFields.push(
        encodeFieldBytes(7, encodeTimestampProto(BigInt(Math.floor(createdMs / 1000)), 0))
      );
    }
    if (!existingFields.has(22)) appendRawFields.push(encodeFieldVarint(22, 4));
  }

  appendRawFields.push(encodeFieldBytes(3, encodeTimestampProto(nextSec, nextNanos)));
  if (cleanTrajectoryId) {
    appendRawFields.push(encodeFieldString(4, cleanTrajectoryId));
  }
  if (!isOutside) {
    for (const ws of workspaceTargets) {
      appendRawFields.push(encodeFieldBytes(9, encodeCortexWorkspaceMetadata(ws)));
    }
  }
  appendRawFields.push(encodeFieldBytes(17, patchedNestedMeta));

  const removeFields = cleanTrajectoryId ? [3, 4, 9, 17] : [3, 9, 17];
  return patchTlvFields(baseOrig, {
    removeFields,
    appendRawFields
  });
}

function bumpCascadeSummaryTimestampOnly(
  origRawSummaryBuf,
  bumpModifiedTimeMs = Date.now(),
  minSecondsBig = 0n
) {
  const orig = Buffer.isBuffer(origRawSummaryBuf)
    ? origRawSummaryBuf
    : Buffer.from(origRawSummaryBuf || []);
  const parsedMeta = inspectRawSummaryBlob(orig);
  const nowSec = BigInt(
    Math.floor(
      (Number.isFinite(Number(bumpModifiedTimeMs)) ? Number(bumpModifiedTimeMs) : Date.now()) / 1000
    )
  );
  const minSec =
    typeof minSecondsBig === 'bigint'
      ? minSecondsBig
      : BigInt(Math.max(0, Math.trunc(Number(minSecondsBig) || 0)));
  const floorSec =
    parsedMeta.lastModified.seconds > minSec ? parsedMeta.lastModified.seconds : minSec;
  const nextSec = floorSec >= nowSec ? floorSec + 1n : nowSec;
  const nextNanos = (parsedMeta.lastModified.nanos + 1000000) % 1000000000;
  return patchTlvFields(orig, {
    removeFields: [3],
    appendRawFields: [encodeFieldBytes(3, encodeTimestampProto(nextSec, nextNanos))]
  });
}

function encodeJetboxWriteSummaryRequest(cascadeId, summaryBytes) {
  const cid = String(cascadeId || '').trim();
  if (!cid) throw makeProtoError('ERR_REHOME_INVALID_CASCADE_ID', 'cascadeId is required');
  return Buffer.concat([
    encodeFieldString(1, cid),
    encodeFieldBytes(
      2,
      Buffer.isBuffer(summaryBytes) ? summaryBytes : Buffer.from(summaryBytes || [])
    )
  ]);
}

function encodeJetboxDeleteSummaryRequest(cascadeId) {
  const cid = String(cascadeId || '').trim();
  if (!cid) throw makeProtoError('ERR_REHOME_INVALID_CASCADE_ID', 'cascadeId is required');
  return encodeFieldString(1, cid);
}

function findProtoFieldsContainingAnyNeedle(buf, needles = []) {
  const cleanNeedles = (Array.isArray(needles) ? needles : [])
    .map((n) =>
      String(n || '')
        .trim()
        .toLowerCase()
    )
    .filter((n) => n.length >= 4);
  if (cleanNeedles.length === 0 || !buf || buf.length === 0) return [];
  const entries = parseRawTlvEntries(buf);
  const matchedFields = new Set();
  for (const entry of entries) {
    if (entry.wireType !== 2 || !entry.valueBytes || entry.valueBytes.length === 0) continue;
    const utf8Lower = entry.valueBytes.toString('utf8').toLowerCase();
    for (const needle of cleanNeedles) {
      if (utf8Lower.includes(needle)) {
        matchedFields.add(entry.fieldNumber);
        break;
      }
    }
  }
  return Array.from(matchedFields).sort((a, b) => a - b);
}

module.exports = {
  OUTSIDE_OF_PROJECT_ID,
  CORTEX_TRAJECTORY_METADATA_DECLARED_LOCI,
  CASCADE_SUMMARY_DECLARED_LOCI,
  encodeVarint,
  decodeVarintBigInt,
  encodeFieldVarint,
  encodeFieldBytes,
  encodeFieldString,
  parseRawTlvEntries,
  serializeRawTlvEntries,
  assertRoundTripByteExact,
  patchTlvFields,
  encodeTimestampProto,
  decodeTimestampProto,
  normalizePathSlashesForCompare,
  hasWindowsShort83Segment,
  isForbiddenWorkspacePath,
  fileUriToLocalPath,
  buildDualFileUrisFromCanonicalPath,
  normalizeWorkspaceUriPair,
  detectGitMetadataForDir,
  encodeCortexWorkspaceMetadata,
  decodeCortexWorkspaceMetadata,
  inspectTrajectoryMetadataBlob,
  tryParseNestedTrajectoryMetadata,
  inspectRawSummaryBlob,
  patchTrajectoryMetadataBlob,
  patchCascadeTrajectorySummary,
  bumpCascadeSummaryTimestampOnly,
  encodeJetboxWriteSummaryRequest,
  encodeJetboxDeleteSummaryRequest,
  findProtoFieldsContainingAnyNeedle
};
