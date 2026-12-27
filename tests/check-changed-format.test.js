'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  PRETTIER_PKG,
  parseArgs,
  splitNullLines,
  collectChangedFiles,
  filterFormattableFiles,
  resolveNpxLauncher,
  chunkFileBatches,
  main
} = require('../scripts/check-changed-format');

function installLocalPrettierFixture(repoDir) {
  const prettierBin = path.join(repoDir, 'node_modules', 'prettier', 'bin', 'prettier.cjs');
  fs.mkdirSync(path.dirname(prettierBin), { recursive: true });
  fs.writeFileSync(
    prettierBin,
    [
      "'use strict';",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      'const argv = process.argv.slice(2);',
      'const files = [];',
      'for (let i = 0; i < argv.length; i += 1) {',
      "  if (argv[i] === '--ignore-path') { i += 1; continue; }",
      "  if (argv[i].startsWith('--')) continue;",
      '  files.push(argv[i]);',
      '}',
      'for (const rel of files) {',
      '  const full = path.join(process.cwd(), rel);',
      '  if (!fs.existsSync(full)) process.exit(2);',
      "  const text = fs.readFileSync(full, 'utf8');",
      "  if (text.includes('UNFORMATTED_MARKER')) process.exit(1);",
      '}',
      'process.exit(0);',
      ''
    ].join('\n'),
    'utf8'
  );
  return prettierBin;
}

test('splitNullLines preserves leading and trailing spaces in NUL-delimited Git paths', () => {
  const raw = ' sample change.js\0dir/ nested .json\0trailing-space.md \0\0';
  assert.deepEqual(splitNullLines(raw), [
    ' sample change.js',
    'dir/ nested .json',
    'trailing-space.md '
  ]);
  assert.deepEqual(splitNullLines(''), []);
  assert.deepEqual(splitNullLines('\0\0'), []);
});

test('parseArgs supports --added-only and --all-changed overrides', () => {
  assert.equal(parseArgs(['--check', '--added-only']).addedOnly, true);
  assert.equal(parseArgs(['--check', '--added-only', '--all-changed']).addedOnly, false);
});

test('resolveNpxLauncher on Windows resolves local prettier, npx-cli.js layouts, npm-cli.js, and npx.exe', () => {
  const prettierArgs = [
    '--check',
    '--no-error-on-unmatched-pattern',
    '--ignore-path',
    '.prettierignore',
    ' sample change.js'
  ];

  const winExec = 'C:\\Program Files\\nodejs\\node.exe';
  const winNpmCli = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js';
  const winNpxCli = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js';
  const localPrettier = 'D:\\repo\\node_modules\\prettier\\bin\\prettier.cjs';

  const fromLocalBin = resolveNpxLauncher(prettierArgs, {
    platform: 'win32',
    rootDir: 'D:\\repo',
    execPath: winExec,
    env: {},
    existsSync: (p) => p === localPrettier
  });
  assert.equal(fromLocalBin.command, winExec);
  assert.deepEqual(fromLocalBin.args, [localPrettier, ...prettierArgs]);

  const fromNpmEnv = resolveNpxLauncher(prettierArgs, {
    platform: 'win32',
    execPath: winExec,
    env: { npm_execpath: winNpmCli, PATH: 'C:\\Program Files\\nodejs' },
    existsSync: (p) => p === winNpmCli || p === winNpxCli
  });
  assert.equal(fromNpmEnv.command, winExec);
  assert.deepEqual(fromNpmEnv.args, [winNpxCli, '--yes', PRETTIER_PKG, ...prettierArgs]);

  const fromNpmExecFallback = resolveNpxLauncher(prettierArgs, {
    platform: 'win32',
    execPath: winExec,
    env: { npm_execpath: winNpmCli },
    existsSync: (p) => p === winNpmCli
  });
  assert.equal(fromNpmExecFallback.command, winExec);
  assert.deepEqual(fromNpmExecFallback.args, [
    winNpmCli,
    'exec',
    '--yes',
    `--package=${PRETTIER_PKG}`,
    '--',
    'prettier',
    ...prettierArgs
  ]);

  const fromNodeDir = resolveNpxLauncher(prettierArgs, {
    platform: 'win32',
    execPath: winExec,
    env: { PATH: 'C:\\Windows\\System32' },
    existsSync: (p) => p === winNpxCli
  });
  assert.equal(fromNodeDir.command, winExec);
  assert.deepEqual(fromNodeDir.args, [winNpxCli, '--yes', PRETTIER_PKG, ...prettierArgs]);

  const customPrefix = 'C:\\Users\\dev\\AppData\\Roaming\\npm';
  const customNpxCli = `${customPrefix}\\node_modules\\npm\\bin\\npx-cli.js`;
  const fromPath = resolveNpxLauncher(prettierArgs, {
    platform: 'win32',
    execPath: winExec,
    env: { PATH: `C:\\Windows\\System32;"${customPrefix}"` },
    existsSync: (p) => p === customNpxCli
  });
  assert.equal(fromPath.command, winExec);
  assert.deepEqual(fromPath.args, [customNpxCli, '--yes', PRETTIER_PKG, ...prettierArgs]);

  const dotBinDir = 'D:\\Tools\\npm-global\\node_modules\\.bin';
  const siblingNpmNpxCli = 'D:\\Tools\\npm-global\\node_modules\\npm\\bin\\npx-cli.js';
  const fromDotBinLayout = resolveNpxLauncher(prettierArgs, {
    platform: 'win32',
    execPath: 'D:\\Tools\\node-standalone\\bin\\node.exe',
    env: { PATH: `C:\\Windows\\System32;${dotBinDir}` },
    existsSync: (p) => p === siblingNpmNpxCli
  });
  assert.equal(fromDotBinLayout.command, 'D:\\Tools\\node-standalone\\bin\\node.exe');
  assert.deepEqual(fromDotBinLayout.args, [
    siblingNpmNpxCli,
    '--yes',
    PRETTIER_PKG,
    ...prettierArgs
  ]);

  const voltaBin = 'C:\\Users\\dev\\AppData\\Local\\Volta\\bin';
  const voltaNpxExe = `${voltaBin}\\npx.exe`;
  const fromNativeExe = resolveNpxLauncher(prettierArgs, {
    platform: 'win32',
    execPath: 'D:\\Tools\\node-standalone\\bin\\node.exe',
    env: { PATH: `${voltaBin};C:\\Windows\\System32` },
    existsSync: (p) => p === voltaNpxExe
  });
  assert.equal(fromNativeExe.command, voltaNpxExe);
  assert.deepEqual(fromNativeExe.args, ['--yes', PRETTIER_PKG, ...prettierArgs]);

  const hostCleanEnv = { PATH: process.env.PATH || process.env.Path || '' };
  const hostLauncher = resolveNpxLauncher(['--version'], { env: hostCleanEnv });
  assert.ok(typeof hostLauncher.command === 'string' && hostLauncher.command.length > 0);
  if (process.platform === 'win32') {
    assert.equal(/\.(?:cmd|bat)$/i.test(hostLauncher.command), false);
    assert.equal(fs.existsSync(hostLauncher.command), true);
  }
});

test('resolveNpxLauncher on Linux resolves npx-cli.js via Node and falls back safely to npx', () => {
  const prettierArgs = ['--check', ' sample change.js'];
  const linuxExec = '/usr/local/bin/node';
  const linuxNpxCli = '/usr/local/lib/node_modules/npm/bin/npx-cli.js';

  const fromNodeDir = resolveNpxLauncher(prettierArgs, {
    platform: 'linux',
    execPath: linuxExec,
    env: { PATH: '/usr/local/bin:/usr/bin' },
    existsSync: (p) => p === linuxNpxCli
  });
  assert.equal(fromNodeDir.command, linuxExec);
  assert.deepEqual(fromNodeDir.args, [linuxNpxCli, '--yes', PRETTIER_PKG, ...prettierArgs]);

  const fallback = resolveNpxLauncher(prettierArgs, {
    platform: 'linux',
    execPath: linuxExec,
    env: { PATH: '/usr/bin' },
    existsSync: () => false
  });
  assert.equal(fallback.command, 'npx');
  assert.deepEqual(fallback.args, ['--yes', PRETTIER_PKG, ...prettierArgs]);
});

test('chunkFileBatches splits large file sets safely below Windows command-line limits', () => {
  const many = Array.from({ length: 175 }, (_, idx) => `tests/file-${idx}.js`);
  const batches = chunkFileBatches(many, 80, 16000);
  assert.equal(batches.length, 3);
  assert.equal(batches[0].length, 80);
  assert.equal(batches[1].length, 80);
  assert.equal(batches[2].length, 15);
});

test('collectChangedFiles and main preserve leading-space filenames using a local Prettier fixture', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-changed-format-'));
  const git = (args) =>
    execFileSync('git', args, {
      cwd: tmpDir,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe']
    });

  try {
    git(['init']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(tmpDir, '.gitignore'), 'node_modules/\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, '.prettierignore'), 'node_modules/\n', 'utf8');
    fs.writeFileSync(
      path.join(tmpDir, '.prettierrc'),
      '{"singleQuote":true,"semi":true}\n',
      'utf8'
    );
    fs.writeFileSync(path.join(tmpDir, 'base.js'), 'const a = 1;\n', 'utf8');
    git(['add', '.']);
    git(['commit', '-m', 'init']);
    const baseSha = git(['rev-parse', 'HEAD']).trim();

    installLocalPrettierFixture(tmpDir);

    const leadingSpaceName = ' sample change.js';
    fs.writeFileSync(path.join(tmpDir, leadingSpaceName), "const msg = 'hello';\n", 'utf8');
    git(['add', '--', leadingSpaceName]);
    git(['commit', '-m', 'add leading space file']);

    const changed = collectChangedFiles(baseSha, tmpDir);
    assert.deepEqual(changed, [leadingSpaceName]);

    const filtered = filterFormattableFiles(changed, tmpDir);
    assert.deepEqual(filtered, [leadingSpaceName]);

    const status = main(['--check', '--base', baseSha], tmpDir);
    assert.equal(status, 0);

    fs.writeFileSync(path.join(tmpDir, 'base.js'), 'const a = 2;\n');
    git(['commit', '-am', 'edit existing file']);
    assert.deepEqual(collectChangedFiles(baseSha, tmpDir, true), [leadingSpaceName]);
    assert.deepEqual(collectChangedFiles(baseSha, tmpDir), [leadingSpaceName, 'base.js']);

    fs.writeFileSync(path.join(tmpDir, 'untracked-new.js'), 'const ok = true;\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'base.js'), 'const a = 3;\n', 'utf8');
    assert.deepEqual(collectChangedFiles(null, tmpDir, true), ['untracked-new.js']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('collectChangedFiles and main exclude deleted files from Prettier formatter inputs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-changed-format-del-'));
  const git = (args) =>
    execFileSync('git', args, {
      cwd: tmpDir,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      stdio: ['ignore', 'pipe', 'pipe']
    });

  try {
    git(['init']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test User']);
    fs.mkdirSync(path.join(tmpDir, 'src', 'renderer', 'locales'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'src', 'renderer', 'locales', 'ar.json'), '{}\n', 'utf8');
    git(['add', '.']);
    git(['commit', '-m', 'init']);
    const baseSha = git(['rev-parse', 'HEAD']).trim();

    git(['rm', 'src/renderer/locales/ar.json']);
    git(['commit', '-m', 'delete locale file']);

    assert.deepEqual(collectChangedFiles(baseSha, tmpDir), []);
    assert.equal(main(['--check', '--base', baseSha], tmpDir), 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
