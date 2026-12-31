'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DEFAULT_WARN_LINES = 300;
const DEFAULT_MAX_LINES = 600;
const DEFAULT_MAX_NEW_TEST_FILES = 1;
const DEFAULT_MAX_TEST_ADDITIONS = 450;
const DEFAULT_MAX_BINARY_BYTES = 1024 * 1024;
const TRUSTED_OWNER_LOGINS = new Set(['elvisc06']);
const LARGE_PR_WAIVER_LABEL = 'large-pr-ok';
const SECURITY_REVIEWED_LABEL = 'security-reviewed';

const REQUIRED_SECTIONS = [
  { key: 'Tested', aliases: ['tested', '已验证范围', '验证结果', 'verification'] },
  { key: 'Not tested', aliases: ['not tested', '未测试范围', '未验证范围'] },
  { key: 'AI use', aliases: ['ai use', 'ai 参与说明', 'ai 使用说明', 'ai assistance'] }
];

const KNOWN_SECTION_ALIASES = new Set([
  'summary',
  '变更摘要',
  'what is in it',
  'changes',
  '核心改动',
  'tested',
  '已验证范围',
  '验证结果',
  'verification',
  'not tested',
  '未测试范围',
  '未验证范围',
  'ai use',
  'ai 参与说明',
  'ai 使用说明',
  'ai assistance',
  'checklist',
  '验收清单',
  'why not split',
  '拆分说明',
  'notes',
  'screenshots'
]);

const PLACEHOLDER_LINES = new Set([
  '-',
  '*',
  'todo',
  'tbd',
  '...',
  'n/a',
  '待补充',
  '待填写',
  '待完善',
  'placeholder'
]);

const GENERATED_EXACT_PATHS = new Set([
  'lib/meter-renderer.js',
  'docs/release_notes.md',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'cargo.lock'
]);

const GENERATED_SUFFIXES = ['.min.js', '.min.css', '.svg', '.designer.cs', '.g.cs'];

const HIGH_RISK_PREFIXES = [
  '.github/',
  'native/',
  'scripts/check-pr-governance.js',
  'scripts/check-clean.js',
  'scripts/package-release.js',
  'scripts/resolve-ci-lint-scope.sh',
  'lib/asar-engine.js',
  'lib/native-plugin-installer.js'
];

const SECRET_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.age'];
const ARTIFACT_EXTENSIONS = [
  '.db',
  '.sqlite',
  '.sqlite3',
  '.log',
  '.dmp',
  '.mdmp',
  '.exe',
  '.dll',
  '.pdb',
  '.sys',
  '.zip',
  '.7z',
  '.rar',
  '.vsix',
  '.asar'
];
const ALLOWED_ENV_NAMES = new Set(['.env.example', '.env.sample', '.env.template']);

function normalizeRelPath(rawPath) {
  return String(rawPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '');
}

function stripHtmlComments(markdown) {
  return String(markdown || '').replace(/<!--[\s\S]*?-->/g, '');
}

function normalizeHeadingToken(rawHeading) {
  return String(rawHeading || '')
    .trim()
    .replace(/[:：]+\s*$/, '')
    .trim()
    .toLowerCase();
}

function matchSectionKey(rawHeading) {
  const lowered = normalizeHeadingToken(rawHeading);
  if (!lowered) return null;
  for (const spec of REQUIRED_SECTIONS) {
    for (const alias of spec.aliases) {
      if (lowered === alias) return spec.key;
      if (lowered.startsWith(alias)) {
        const next = lowered[alias.length];
        if (next && [' ', '\t', '/', '|', '(', '（', '-', '—', ':', '：'].includes(next)) {
          return spec.key;
        }
      }
    }
  }
  return null;
}

function isKnownHeading(rawHeading) {
  if (matchSectionKey(rawHeading)) return true;
  const lowered = normalizeHeadingToken(rawHeading);
  for (const alias of KNOWN_SECTION_ALIASES) {
    if (lowered === alias || lowered.startsWith(`${alias} `) || lowered.startsWith(`${alias} /`)) {
      return true;
    }
  }
  return false;
}

function extractSections(body) {
  const cleaned = stripHtmlComments(body);
  const sections = new Map(REQUIRED_SECTIONS.map((s) => [s.key, []]));
  const found = new Set();
  let current = null;

  for (const rawLine of cleaned.split(/\r?\n/)) {
    const atx = /^\s*#{1,6}\s+(.+?)\s*$/.exec(rawLine);
    if (atx) {
      const key = matchSectionKey(atx[1]);
      current = key;
      if (key) found.add(key);
      continue;
    }
    const bold = /^\s*\*\*([^*\r\n]+?)\*\*\s*(?:[:：]\s*)?(.*)$/.exec(rawLine);
    if (bold) {
      const key = matchSectionKey(bold[1]);
      const inlineRest = String(bold[2] || '').trim();
      if (key) {
        current = key;
        found.add(key);
        if (inlineRest) sections.get(key).push(inlineRest);
        continue;
      }
      if (isKnownHeading(bold[1]) || !inlineRest) {
        current = null;
        continue;
      }
    }
    if (current) {
      sections.get(current).push(rawLine);
    }
  }

  return { sections, found };
}

function hasMeaningfulSectionContent(lines) {
  for (const raw of lines || []) {
    const cleaned = String(raw || '')
      .trim()
      .replace(/^(?:[-*•]\s+|\[\s*[xX]?\s*\]\s+)+/, '')
      .trim();
    if (!cleaned) continue;
    const normalized = cleaned.toLowerCase().replace(/\s+/g, ' ');
    if (PLACEHOLDER_LINES.has(normalized)) continue;
    return true;
  }
  return false;
}

function hasCheckedTaskItem(body) {
  const cleaned = stripHtmlComments(body);
  return /^\s*-\s*\[[xX]\]\s+\S/m.test(cleaned);
}

function isGeneratedOrLockfile(relPath) {
  const norm = normalizeRelPath(relPath);
  const lower = norm.toLowerCase();
  const base = lower.split('/').pop() || '';
  if (GENERATED_EXACT_PATHS.has(lower) || GENERATED_EXACT_PATHS.has(base)) return true;
  return GENERATED_SUFFIXES.some((ext) => lower.endsWith(ext));
}

function isHighRiskPath(relPath) {
  const norm = normalizeRelPath(relPath);
  return HIGH_RISK_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? norm.startsWith(prefix) : norm === prefix
  );
}

function isSecretPath(relPath) {
  const norm = normalizeRelPath(relPath);
  const base = (norm.split('/').pop() || '').toLowerCase();
  if (base === '.env') return true;
  if (base.startsWith('.env.') && !ALLOWED_ENV_NAMES.has(base)) return true;
  if (SECRET_EXTENSIONS.some((ext) => base.endsWith(ext))) return true;
  if (/(?:^|\/)id_(?:rsa|ed25519)$/i.test(norm)) return true;
  if (
    /(?:^|\/)(?:\.?lab_secrets|secrets?|credentials?)\.(?:json|ya?ml|toml|ini)$/i.test(norm) &&
    !/(?:example|sample|template)/i.test(base)
  ) {
    return true;
  }
  return false;
}

function isBlockedArtifactPath(relPath) {
  const norm = normalizeRelPath(relPath);
  const lower = (norm.split('/').pop() || '').toLowerCase();
  return ARTIFACT_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function collectGitDiffEntries(cwd, baseRef, headRef) {
  const range = headRef ? `${baseRef}...${headRef}` : baseRef;
  const statusOut = execFileSync('git', ['diff', '--name-status', '-z', range], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000
  });
  const numOut = execFileSync('git', ['diff', '--numstat', '-z', range], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000
  });

  const statusMap = new Map();
  const sTokens = statusOut.split('\0').filter(Boolean);
  for (let i = 0; i < sTokens.length; ) {
    const code = sTokens[i++];
    if (!code) break;
    const kind = code[0];
    if (kind === 'R' || kind === 'C') {
      i += 1;
      const newPath = normalizeRelPath(sTokens[i++] || '');
      if (newPath) statusMap.set(newPath, 'renamed');
    } else {
      const filePath = normalizeRelPath(sTokens[i++] || '');
      const status =
        kind === 'A' ? 'added' : kind === 'D' ? 'removed' : kind === 'M' ? 'modified' : 'modified';
      if (filePath) statusMap.set(filePath, status);
    }
  }

  const entries = [];
  const nTokens = numOut.split('\0');
  for (let i = 0; i < nTokens.length; ) {
    const rec = nTokens[i++];
    if (!rec) continue;
    const parts = rec.split('\t');
    if (parts.length < 3) continue;
    const rawAdd = parts[0];
    const rawDel = parts[1];
    let targetPath = parts.slice(2).join('\t');
    if (targetPath === '') {
      i += 1;
      targetPath = nTokens[i++] || '';
    }
    const normPath = normalizeRelPath(targetPath);
    if (!normPath) continue;
    const binary = rawAdd === '-' || rawDel === '-';
    const additions = binary ? 0 : Number(rawAdd) || 0;
    const deletions = binary ? 0 : Number(rawDel) || 0;
    const status = statusMap.get(normPath) || 'modified';
    let blobBytes = null;
    if (binary && status !== 'removed') {
      try {
        const rev = headRef ? `${headRef}:${normPath}` : `:${normPath}`;
        const sizeStr = execFileSync('git', ['cat-file', '-s', rev], {
          cwd,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 10000
        }).trim();
        if (/^\d+$/.test(sizeStr)) blobBytes = Number(sizeStr);
      } catch {
        const diskPath = path.join(cwd, normPath);
        if (fs.existsSync(diskPath) && fs.statSync(diskPath).isFile()) {
          blobBytes = fs.statSync(diskPath).size;
        }
      }
    }
    entries.push({ path: normPath, status, binary, additions, deletions, blobBytes });
  }

  return entries;
}

function evaluatePrGovernance(input = {}) {
  const entries = Array.isArray(input.entries) ? input.entries : [];
  const body = typeof input.body === 'string' ? input.body : '';
  const checkBody = input.checkBody !== false;
  const isDraft = input.isDraft === true;
  const author = String(input.author || '')
    .trim()
    .toLowerCase();
  const labels = new Set(
    (Array.isArray(input.labels) ? input.labels : [])
      .map((l) =>
        String(l || '')
          .trim()
          .toLowerCase()
      )
      .filter(Boolean)
  );
  const warnLines = Number.isFinite(input.warnLines) ? input.warnLines : DEFAULT_WARN_LINES;
  const maxLines = Number.isFinite(input.maxLines) ? input.maxLines : DEFAULT_MAX_LINES;
  const maxNewTestFiles = Number.isFinite(input.maxNewTestFiles)
    ? input.maxNewTestFiles
    : DEFAULT_MAX_NEW_TEST_FILES;
  const maxTestAdditions = Number.isFinite(input.maxTestAdditions)
    ? input.maxTestAdditions
    : DEFAULT_MAX_TEST_ADDITIONS;
  const maxBinaryBytes = Number.isFinite(input.maxBinaryBytes)
    ? input.maxBinaryBytes
    : DEFAULT_MAX_BINARY_BYTES;

  const isTrustedOwner = author !== '' && TRUSTED_OWNER_LOGINS.has(author);
  const hasLargeWaiver =
    input.allowLargePr === true || labels.has(LARGE_PR_WAIVER_LABEL) || isTrustedOwner;
  const hasSecurityWaiver =
    input.allowHighRisk === true ||
    labels.has(SECURITY_REVIEWED_LABEL) ||
    labels.has(LARGE_PR_WAIVER_LABEL) ||
    isTrustedOwner;

  const problems = [];
  const notices = [];

  let netLines = 0;
  let newTestFilesCount = 0;
  let testAdditions = 0;
  const touchedHighRisk = [];

  for (const rawEntry of entries) {
    const relPath = normalizeRelPath(rawEntry.path);
    const status = String(rawEntry.status || 'modified').toLowerCase();
    if (!relPath || status === 'removed') continue;

    if (isSecretPath(relPath)) {
      problems.push(`Blocked secret or credential file '${relPath}'.`);
      continue;
    }
    if (isBlockedArtifactPath(relPath)) {
      problems.push(`Blocked binary or local artifact '${relPath}'.`);
      continue;
    }
    if (
      rawEntry.binary &&
      Number.isFinite(rawEntry.blobBytes) &&
      rawEntry.blobBytes > maxBinaryBytes
    ) {
      problems.push(
        `Oversized binary file '${relPath}' (${rawEntry.blobBytes} bytes > ${maxBinaryBytes} bytes).`
      );
    }
    if (isHighRiskPath(relPath)) {
      touchedHighRisk.push(relPath);
    }
    if (/^tests\/.+\.test\.js$/i.test(relPath)) {
      if (status === 'added') newTestFilesCount += 1;
      testAdditions += Number(rawEntry.additions) || 0;
    }
    if (!isGeneratedOrLockfile(relPath)) {
      netLines += (Number(rawEntry.additions) || 0) + (Number(rawEntry.deletions) || 0);
    }
  }

  if (touchedHighRisk.length > 0 && author && !hasSecurityWaiver) {
    problems.push(
      `External PR modifies protected security/build paths (${touchedHighRisk.join(', ')}). Open an Issue to align first or wait for maintainer '${SECURITY_REVIEWED_LABEL}' label.`
    );
  }

  if (newTestFilesCount > maxNewTestFiles && !hasLargeWaiver) {
    problems.push(
      `PR adds ${newTestFilesCount} new test files (limit ${maxNewTestFiles}). Append focused cases to existing module test files instead of creating multiple standalone test files.`
    );
  }

  if (testAdditions > maxTestAdditions && !hasLargeWaiver) {
    problems.push(
      `PR adds ${testAdditions} test lines (limit ${maxTestAdditions}). Keep regression tests concise and avoid synthetic bloat.`
    );
  }

  if (netLines > maxLines) {
    if (hasLargeWaiver) {
      notices.push(`Large PR (${netLines} net non-generated lines > ${maxLines}) waived.`);
    } else {
      problems.push(
        `PR changes ${netLines} non-generated lines (hard limit ${maxLines}, target <= ${warnLines}). Split into smaller single-purpose PRs; text rationale alone does not waive this limit (maintainer '${LARGE_PR_WAIVER_LABEL}' label required).`
      );
    }
  } else if (netLines > warnLines) {
    notices.push(
      `PR changes ${netLines} non-generated lines (recommended <= ${warnLines}, hard limit ${maxLines}).`
    );
  }

  if (checkBody) {
    const { sections, found } = extractSections(body);
    const missingOrEmpty = [];
    for (const spec of REQUIRED_SECTIONS) {
      if (!found.has(spec.key) || !hasMeaningfulSectionContent(sections.get(spec.key))) {
        missingOrEmpty.push(spec.key);
      }
    }
    const checklistOk = hasCheckedTaskItem(body);
    if (isDraft) {
      if (missingOrEmpty.length > 0) {
        notices.push(
          `Draft PR is still missing section(s): ${missingOrEmpty.join(', ')} (required before Ready for review).`
        );
      }
      if (!checklistOk) {
        notices.push(
          'Draft PR has no checked task item (- [x]) yet (required before Ready for review).'
        );
      }
    } else {
      for (const sec of missingOrEmpty) {
        problems.push(
          `Missing or placeholder required PR section '${sec}' (use '## ${sec}' or '**${sec}**').`
        );
      }
      if (!checklistOk) {
        problems.push('PR description must include at least one completed checklist item (- [x]).');
      }
    }
  }

  return {
    ok: problems.length === 0,
    netLines,
    newTestFilesCount,
    testAdditions,
    touchedHighRisk,
    problems,
    notices
  };
}

function parseCliArgs(argv) {
  const opts = {
    base: '',
    head: '',
    bodyFile: '',
    local: false,
    allowLargePr: false,
    allowHighRisk: false,
    warnLines: DEFAULT_WARN_LINES,
    maxLines: DEFAULT_MAX_LINES
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--base' && i + 1 < argv.length) opts.base = argv[++i];
    else if (a === '--head' && i + 1 < argv.length) opts.head = argv[++i];
    else if (a === '--body' && i + 1 < argv.length) opts.bodyFile = argv[++i];
    else if (a === '--local') opts.local = true;
    else if (a === '--allow-large-pr') opts.allowLargePr = true;
    else if (a === '--allow-high-risk') opts.allowHighRisk = true;
    else if (a === '--warn-lines' && i + 1 < argv.length) opts.warnLines = Number(argv[++i]);
    else if (a === '--max-lines' && i + 1 < argv.length) opts.maxLines = Number(argv[++i]);
  }
  return opts;
}

function runCli(argv = process.argv.slice(2)) {
  const cli = parseCliArgs(argv);
  const cwd = process.cwd();
  let eventPr = null;
  if (!cli.local && process.env.GITHUB_EVENT_PATH && fs.existsSync(process.env.GITHUB_EVENT_PATH)) {
    try {
      const payload = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
      if (payload && payload.pull_request) eventPr = payload.pull_request;
    } catch {}
  }

  const baseRef = cli.base || eventPr?.base?.sha || 'origin/main';
  const headRef = cli.head || eventPr?.head?.sha || '';
  const entries = collectGitDiffEntries(cwd, baseRef, headRef);

  let body = '';
  let checkBody = false;
  if (cli.bodyFile) {
    body = fs.readFileSync(cli.bodyFile, 'utf8');
    checkBody = true;
  } else if (eventPr) {
    body = String(eventPr.body || '');
    checkBody = true;
  }

  const labels = Array.isArray(eventPr?.labels)
    ? eventPr.labels.map((l) => (typeof l === 'string' ? l : l?.name || '')).filter(Boolean)
    : [];
  const author = String(eventPr?.user?.login || '');
  const isDraft = Boolean(eventPr?.draft);

  const res = evaluatePrGovernance({
    entries,
    body,
    checkBody,
    isDraft,
    author,
    labels,
    allowLargePr: cli.allowLargePr,
    allowHighRisk: cli.allowHighRisk,
    warnLines: cli.warnLines,
    maxLines: cli.maxLines
  });

  for (const notice of res.notices) {
    console.log(`Notice: ${notice}`);
  }
  if (!res.ok) {
    console.error(`PR governance check failed (${res.netLines} net non-generated lines):`);
    res.problems.forEach((p, idx) => {
      console.error(`  ${idx + 1}. ${p}`);
    });
    console.error('See CONTRIBUTING.md for PR size limits, split workflow, and required sections.');
    return 1;
  }
  console.log(
    `PR governance check passed (${res.netLines} net non-generated lines, ${res.newTestFilesCount} new test file(s)).`
  );
  return 0;
}

if (require.main === module || module.id === '[stdin]') {
  process.exit(runCli());
}

module.exports = {
  DEFAULT_WARN_LINES,
  DEFAULT_MAX_LINES,
  DEFAULT_MAX_NEW_TEST_FILES,
  DEFAULT_MAX_TEST_ADDITIONS,
  LARGE_PR_WAIVER_LABEL,
  SECURITY_REVIEWED_LABEL,
  isGeneratedOrLockfile,
  isHighRiskPath,
  isSecretPath,
  isBlockedArtifactPath,
  extractSections,
  collectGitDiffEntries,
  evaluatePrGovernance,
  runCli
};
