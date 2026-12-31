'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const WORKFLOW_PATH = path.join(REPO_ROOT, '.github', 'workflows', 'lint.yml');
const PRE_COMMIT_PATH = path.join(REPO_ROOT, '.pre-commit-config.yaml');

function extractStepRunScript(workflowYaml, stepId) {
  const lines = workflowYaml.split(/\r?\n/);
  const idPattern = new RegExp(`^(\\s+)id:\\s*${stepId}\\s*$`);
  let idLineIdx = -1;
  let stepPropIndent = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(idPattern);
    if (match) {
      idLineIdx = i;
      stepPropIndent = match[1].length;
      break;
    }
  }
  assert.notEqual(idLineIdx, -1, `Could not find step with id: ${stepId} in lint.yml`);

  const runPrefix = `${' '.repeat(stepPropIndent)}run: |`;
  let runLineIdx = -1;
  for (let i = idLineIdx + 1; i < lines.length; i += 1) {
    if (lines[i].trimEnd() === runPrefix) {
      runLineIdx = i;
      break;
    }
    const trimmed = lines[i].trim();
    if (trimmed && lines[i].search(/\S/) < stepPropIndent) {
      break;
    }
  }
  assert.notEqual(runLineIdx, -1, `Could not find run: | block for step id: ${stepId}`);

  const scriptLines = [];
  let blockIndent = null;
  for (let i = runLineIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') {
      scriptLines.push('');
      continue;
    }
    const indent = line.search(/\S/);
    if (indent <= stepPropIndent) {
      break;
    }
    if (blockIndent === null) {
      blockIndent = indent;
    }
    scriptLines.push(line.slice(Math.min(indent, blockIndent)));
  }

  const script = scriptLines.join('\n').trim();
  assert.ok(script.length > 0, `Extracted empty script for step id: ${stepId}`);
  return script;
}

function parseGithubOutputs(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const outputs = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx > 0) {
      outputs[line.slice(0, idx)] = line.slice(idx + 1);
    }
  }
  return outputs;
}

function initTempGitRepo(prefix, initialFiles) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const git = (args) =>
    execFileSync('git', args, {
      cwd: tmpDir,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe']
    });

  git(['init']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test User']);

  for (const [relPath, content] of Object.entries(initialFiles)) {
    const fullPath = path.join(tmpDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, 'utf8');
  }

  git(['add', '.']);
  git(['commit', '-m', 'initial commit']);
  const baseSha = git(['rev-parse', 'HEAD']).trim();

  return { tmpDir, git, baseSha };
}

function resolveBashExecutable() {
  let shell = 'bash';
  if (process.platform === 'win32') {
    const gitDir = execFileSync('git', ['--exec-path'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000
    }).trim();
    const bundled = path.resolve(gitDir, '../../../usr/bin/sh.exe');
    if (fs.existsSync(bundled)) shell = bundled;
  }
  return shell;
}

function runWorkflowStep(script, cwd, baseSha, runnerTemp) {
  const outputFile = path.join(runnerTemp, 'github-output.txt');
  fs.writeFileSync(outputFile, '', 'utf8');
  const shell = resolveBashExecutable();
  execFileSync(shell, ['-c', script], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
    env: {
      ...process.env,
      ACV_REPO_ROOT: REPO_ROOT.replace(/\\/g, '/'),
      EVENT_NAME: 'pull_request',
      PR_BASE_REF: '',
      PR_BASE_SHA: baseSha,
      PR_HEAD_SHA: '',
      PUSH_BEFORE_SHA: '',
      GITHUB_OUTPUT: outputFile,
      RUNNER_TEMP: runnerTemp
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  return parseGithubOutputs(outputFile);
}

test('lint workflow locales_changed predicate triggers on deletion-only locale change', () => {
  const workflowYaml = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  const diffBaseScript = extractStepRunScript(workflowYaml, 'diff-base');
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-wf-locales-'));
  const { tmpDir, git, baseSha } = initTempGitRepo('acv-wf-locales-repo-', {
    'src/renderer/locales/ar.json': '{"hello":"مرحبا"}\n',
    'src/renderer/locales/en.json': '{"hello":"hello"}\n'
  });

  try {
    git(['rm', 'src/renderer/locales/ar.json']);
    git(['commit', '-m', 'delete ar locale']);

    const outputs = runWorkflowStep(diffBaseScript, tmpDir, baseSha, runnerTemp);
    assert.equal(outputs.base_sha, baseSha);
    assert.equal(outputs.locales_changed, 'true');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(runnerTemp, { recursive: true, force: true });
  }
});

test('lint workflow has_crate_changes triggers on Rust deletion while excluding deleted path from rustfmt', () => {
  const workflowYaml = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  const rsFilesScript = extractStepRunScript(workflowYaml, 'rs-files');
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-wf-rust-'));
  const { tmpDir, git, baseSha } = initTempGitRepo('acv-wf-rust-repo-', {
    'native/acv-native/Cargo.toml': '[package]\nname = "acv-native"\nversion = "0.1.0"\n',
    'native/acv-native/src/lib.rs': 'pub fn main() {}\n',
    'native/acv-native/src/unused.rs': 'pub fn helper() {}\n'
  });

  try {
    git(['rm', 'native/acv-native/src/unused.rs']);
    git(['commit', '-m', 'delete rust source file']);

    const outputs = runWorkflowStep(rsFilesScript, tmpDir, baseSha, runnerTemp);
    assert.equal(outputs.has_crate_changes, 'true');
    assert.equal(outputs.has_rs_files, 'false');

    const zlistPath = path.join(runnerTemp, 'changed-rs.zlist');
    assert.equal(fs.readFileSync(zlistPath, 'utf8'), '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(runnerTemp, { recursive: true, force: true });
  }
});

test('lint workflow excludes deleted Python files from Ruff formatter/linter inputs', () => {
  const workflowYaml = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  const pyFilesScript = extractStepRunScript(workflowYaml, 'py-files');
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-wf-py-'));
  const { tmpDir, git, baseSha } = initTempGitRepo('acv-wf-py-repo-', {
    'scripts/sample.py': 'print("ok")\n'
  });

  try {
    git(['rm', 'scripts/sample.py']);
    git(['commit', '-m', 'delete python script']);

    const outputs = runWorkflowStep(pyFilesScript, tmpDir, baseSha, runnerTemp);
    assert.equal(outputs.has_files, 'false');

    const zlistPath = path.join(runnerTemp, 'changed-py.zlist');
    assert.equal(fs.readFileSync(zlistPath, 'utf8'), '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(runnerTemp, { recursive: true, force: true });
  }
});

test('lint workflow predicates remain false when only unrelated files are deleted', () => {
  const workflowYaml = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  const diffBaseScript = extractStepRunScript(workflowYaml, 'diff-base');
  const rsFilesScript = extractStepRunScript(workflowYaml, 'rs-files');
  const pyFilesScript = extractStepRunScript(workflowYaml, 'py-files');
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-wf-unrelated-'));
  const { tmpDir, git, baseSha } = initTempGitRepo('acv-wf-unrelated-repo-', {
    'docs/notes.txt': 'hello\n',
    'src/renderer/locales/ar.json': '{"hello":"مرحبا"}\n',
    'native/acv-native/src/lib.rs': 'pub fn main() {}\n'
  });

  try {
    git(['rm', 'docs/notes.txt']);
    git(['commit', '-m', 'delete unrelated note']);

    const localeOutputs = runWorkflowStep(diffBaseScript, tmpDir, baseSha, runnerTemp);
    assert.equal(localeOutputs.locales_changed, 'false');

    const rustOutputs = runWorkflowStep(rsFilesScript, tmpDir, baseSha, runnerTemp);
    assert.equal(rustOutputs.has_crate_changes, 'false');
    assert.equal(rustOutputs.has_rs_files, 'false');

    const pyOutputs = runWorkflowStep(pyFilesScript, tmpDir, baseSha, runnerTemp);
    assert.equal(pyOutputs.has_files, 'false');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(runnerTemp, { recursive: true, force: true });
  }
});

test('lint workflow and pre-commit share added-only Prettier scope and avoid duplicate Windows Prettier runs', () => {
  const workflowYaml = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  const preCommitYaml = fs.readFileSync(PRE_COMMIT_PATH, 'utf8');

  const sharedScopeRefs = workflowYaml.match(/resolve-ci-lint-scope\.sh/g) || [];
  assert.equal(sharedScopeRefs.length, 4);
  assert.equal(workflowYaml.includes('PUSH_BEFORE_SHA" != "0000000000'), false);

  const winJobStart = workflowYaml.indexOf('windows-format-check:');
  const pyJobStart = workflowYaml.indexOf('python-lint:');
  const winJobBlock = workflowYaml.slice(winJobStart, pyJobStart);
  const winCheckInvocations = winJobBlock.match(/check-changed-format\.js --check/g) || [];
  assert.equal(winCheckInvocations.length, 1);
  assert.equal(winJobBlock.includes('npm run format:check:changed -- --list'), true);

  assert.equal(
    preCommitYaml.includes('node scripts/check-changed-format.js --check --added-only'),
    true
  );
  assert.equal(preCommitYaml.includes('node scripts/check-dead-functions.js'), true);
  assert.equal(preCommitYaml.includes('node scripts/check-release-manifest.js'), true);
});

test('resolve-ci-lint-scope.sh supports base mode, strips trailing CR in CRLF environments, and enforces LF in .gitattributes', () => {
  const gitattributes = fs.readFileSync(path.join(REPO_ROOT, '.gitattributes'), 'utf8');
  assert.match(gitattributes, /^\*\.sh text eol=lf$/m);

  const scopeScriptPath = path.join(REPO_ROOT, 'scripts', 'resolve-ci-lint-scope.sh');
  const scopeScriptBuf = fs.readFileSync(scopeScriptPath);
  assert.equal(scopeScriptBuf.includes(0x0d), false, 'resolve-ci-lint-scope.sh must use LF line endings');

  const workflowYaml = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  const winJobStart = workflowYaml.indexOf('windows-format-check:');
  const pyJobStart = workflowYaml.indexOf('python-lint:');
  const winJobBlock = workflowYaml.slice(winJobStart, pyJobStart);
  const winDiffBaseScript = extractStepRunScript(winJobBlock, 'diff-base');

  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-wf-crlf-'));
  const { tmpDir, git, baseSha } = initTempGitRepo('acv-wf-crlf-repo-', {
    'docs/readme.txt': 'hello\n'
  });

  try {
    fs.writeFileSync(path.join(tmpDir, 'docs/readme.txt'), 'updated\n', 'utf8');
    git(['add', '.']);
    git(['commit', '-m', 'update readme']);

    const winOutputs = runWorkflowStep(winDiffBaseScript, tmpDir, baseSha, runnerTemp);
    assert.equal(winOutputs.base_sha, baseSha);

    const shell = resolveBashExecutable();
    const posixScriptPath = scopeScriptPath.replace(/\\/g, '/');
    for (const mode of ['base', 'js', 'python', 'rust']) {
      const outputFile = path.join(runnerTemp, `github-output-${mode}.txt`);
      fs.writeFileSync(outputFile, '', 'utf8');
      execFileSync(shell, [posixScriptPath, `${mode}\r`], {
        cwd: tmpDir,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
        env: {
          ...process.env,
          EVENT_NAME: 'pull_request\r',
          PR_BASE_REF: '\r',
          PR_BASE_SHA: `${baseSha}\r`,
          PR_HEAD_SHA: '\r',
          PUSH_BEFORE_SHA: '\r',
          GITHUB_OUTPUT: `${outputFile}\r`,
          RUNNER_TEMP: `${runnerTemp}\r`
        },
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const rawOut = fs.readFileSync(outputFile, 'utf8');
      assert.equal(rawOut.includes('\r'), false, `mode ${mode} output must not contain CR`);
      const parsed = parseGithubOutputs(outputFile);
      if (mode === 'base' || mode === 'js') {
        assert.equal(parsed.base_sha, baseSha);
      }
      if (mode === 'js') {
        assert.equal(parsed.locales_changed, 'false');
      }
      if (mode === 'python') {
        assert.equal(parsed.has_files, 'false');
      }
      if (mode === 'rust') {
        assert.equal(parsed.has_rs_files, 'false');
        assert.equal(parsed.has_crate_changes, 'false');
      }
    }

    const emptyTempOut = path.join(runnerTemp, 'github-output-empty-temp.txt');
    fs.writeFileSync(emptyTempOut, '', 'utf8');
    execFileSync(shell, [posixScriptPath, 'python\r'], {
      cwd: tmpDir,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      env: {
        ...process.env,
        EVENT_NAME: 'pull_request\r',
        PR_BASE_REF: '\r',
        PR_BASE_SHA: `${baseSha}\r`,
        PR_HEAD_SHA: '\r',
        PUSH_BEFORE_SHA: '\r',
        GITHUB_OUTPUT: `${emptyTempOut}\r`,
        RUNNER_TEMP: '\r'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const parsedEmptyTemp = parseGithubOutputs(emptyTempOut);
    assert.equal(parsedEmptyTemp.has_files, 'false');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(runnerTemp, { recursive: true, force: true });
  }
});

test('PR governance gate enforces 600-line cap without text self-waiver, blocks test bloat & protected paths, and requires Tested / Not tested / AI use', () => {
  const gov = require(path.join(REPO_ROOT, 'scripts', 'check-pr-governance.js'));
  const workflowYaml = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  assert.match(workflowYaml, /trusted-check-pr-governance\.cjs/);
  assert.match(workflowYaml, /ready_for_review,\s*labeled,\s*unlabeled/);

  const validBody = [
    '## Summary / 变更摘要',
    '- Minimal DPAPI stdin fix. Closes #674',
    '## Tested / 已验证范围',
    '- Windows 11 / Node 22: `node --test tests/meter-accounts.test.js` -> passed',
    '## Not tested / 未测试范围',
    '- macOS Keychain live prompt',
    '## AI use / AI 参与说明',
    '- `none`',
    '## Checklist / 验收清单',
    '- [x] Verified minimal diff and tests'
  ].join('\n');

  const okSmall = gov.evaluatePrGovernance({
    author: 'contributor1',
    body: validBody,
    entries: [
      { path: 'lib/meter-accounts.js', status: 'modified', additions: 42, deletions: 18 },
      { path: 'lib/meter-renderer.js', status: 'modified', additions: 9000, deletions: 8500 },
      { path: 'tests/meter-accounts.test.js', status: 'modified', additions: 55, deletions: 0 }
    ]
  });
  assert.equal(okSmall.ok, true);
  assert.equal(okSmall.netLines, 115);

  const blockedSelfWaiver = gov.evaluatePrGovernance({
    author: 'contributor1',
    body: `${validBody}\n\n**Why not split**\n- AI wrote 900 lines at once.`,
    entries: [{ path: 'src/renderer/main.js', status: 'modified', additions: 601, deletions: 10 }]
  });
  assert.equal(blockedSelfWaiver.ok, false);
  assert.ok(blockedSelfWaiver.problems.some((p) => p.includes('hard limit 600')));

  const waivedByOwnerLabel = gov.evaluatePrGovernance({
    author: 'contributor1',
    labels: ['large-pr-ok'],
    body: validBody,
    entries: [{ path: 'src/renderer/main.js', status: 'modified', additions: 650, deletions: 10 }]
  });
  assert.equal(waivedByOwnerLabel.ok, true);

  const blockedHighRiskAndTestBloat = gov.evaluatePrGovernance({
    author: 'contributor1',
    body: '## Tested\n-\n## Not tested\nTBD\n',
    entries: [
      { path: '.github/workflows/lint.yml', status: 'modified', additions: 4, deletions: 1 },
      { path: 'tests/meter-issue998-a.test.js', status: 'added', additions: 260, deletions: 0 },
      { path: 'tests/meter-issue999-b.test.js', status: 'added', additions: 260, deletions: 0 },
      { path: '.env.production', status: 'added', additions: 1, deletions: 0 }
    ]
  });
  assert.equal(blockedHighRiskAndTestBloat.ok, false);
  assert.ok(blockedHighRiskAndTestBloat.problems.some((p) => p.includes('protected security/build paths')));
  assert.ok(blockedHighRiskAndTestBloat.problems.some((p) => p.includes('new test files')));
  assert.ok(blockedHighRiskAndTestBloat.problems.some((p) => p.includes('test lines')));
  assert.ok(blockedHighRiskAndTestBloat.problems.some((p) => p.includes('.env.production')));
  assert.ok(blockedHighRiskAndTestBloat.problems.some((p) => p.includes("'Tested'")));
  assert.ok(blockedHighRiskAndTestBloat.problems.some((p) => p.includes("'AI use'")));
});
