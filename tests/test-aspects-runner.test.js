'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const {
  ASPECT_DEFINITIONS,
  CONCURRENCY_PROFILES,
  buildAspectIndex,
  chunkTestFiles,
  classifyTestFile,
  detectHostHardware,
  mapChangedFilesToSelection,
  parseAspectSpecList,
  parseBatchSize,
  parseBatchTimeoutSec,
  parseTestTimeoutMs,
  parseWorkerMemMb,
  resolveHardwareConcurrency,
  selectTestsByAspects
} = require('../scripts/test-aspects');

function readRegisteredTestFiles() {
  const src = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'run-tests.js'), 'utf8');
  const match = src.match(/const TEST_FILES = \[([\s\S]*?)\];/);
  assert.ok(match, 'scripts/run-tests.js must define TEST_FILES');
  return [...match[1].matchAll(/'(tests\/[^']+\.test\.js)'/g)].map((m) => m[1]);
}

test('all registered TEST_FILES map cleanly to at least one explicit aspect without orphans and union matches 100%', () => {
  const files = readRegisteredTestFiles();
  assert.ok(files.length > 600, `expected >600 registered test files, got ${files.length}`);

  const orphans = files.filter((f) => classifyTestFile(f, { noFallback: true }).length === 0);
  assert.deepEqual(
    orphans,
    [],
    `unclassified test files must be mapped explicitly: ${orphans.join(', ')}`
  );

  const { summary } = buildAspectIndex(files);
  assert.equal(summary.length, ASPECT_DEFINITIONS.length);
  for (const item of summary) {
    assert.ok(
      item.totalCount >= 10,
      `aspect "${item.id}" should cover a meaningful slice, got ${item.totalCount}`
    );
  }

  const allAspectIds = ASPECT_DEFINITIONS.map((d) => d.id);
  const unionAllAspects = selectTestsByAspects(files, allAspectIds);
  assert.deepEqual(
    unionAllAspects,
    files,
    'union of all aspects must preserve exact registered TEST_FILES set and order'
  );
});

test('selectTestsByAspects supports union includes, exclusions, direct files, and rejects unknown aspects', () => {
  const files = readRegisteredTestFiles();
  const watchdogOnly = selectTestsByAspects(files, ['watchdog']);
  assert.ok(watchdogOnly.includes('tests/meter-ls-watchdog-overhaul.test.js'));
  assert.ok(watchdogOnly.includes('tests/meter-host-guard-239-polish.test.js'));
  assert.ok(
    watchdogOnly.includes('tests/meter-issue650-651-watchdog-toggle-and-responses-strict.test.js')
  );
  assert.ok(
    watchdogOnly.length < 60,
    `watchdog slice should stay fast, got ${watchdogOnly.length}`
  );

  const watchdogAndComposer = selectTestsByAspects(files, ['watchdog,composer']);
  assert.ok(watchdogAndComposer.length > watchdogOnly.length);
  assert.ok(watchdogAndComposer.includes('tests/meter-composer-drafts-storage-management.test.js'));
  assert.ok(watchdogAndComposer.includes('tests/meter-compacting-indicator-stale-clear.test.js'));

  const withoutPerf = selectTestsByAspects(files, ['watchdog,perf'], ['perf']);
  assert.ok(withoutPerf.includes('tests/meter-ls-watchdog-overhaul.test.js'));
  assert.ok(!withoutPerf.includes('tests/meter-perf-zero-waste-waves1-4.test.js'));

  assert.throws(() => parseAspectSpecList(['nonexistent-aspect']), /Unknown test aspect/);
});

test('mapChangedFilesToSelection maps targeted source edits cleanly without pulling unrelated slices', () => {
  const files = readRegisteredTestFiles();
  const res = mapChangedFilesToSelection(
    [
      'lib/ls-watchdog-probe.js',
      'src/renderer/ls-watchdog.js',
      'tests/meter-ls-watchdog-overhaul.test.js'
    ],
    files
  );
  assert.deepEqual(res.aspects, ['watchdog']);
  assert.deepEqual(res.directTests, ['tests/meter-ls-watchdog-overhaul.test.js']);
  assert.ok(res.selectedFiles.includes('tests/meter-ls-watchdog-overhaul.test.js'));
  assert.ok(!res.selectedFiles.includes('tests/meter-otlp-exporter.test.js'));
});

test('resolveHardwareConcurrency adapts safely across low-spec, mid-range, and high-spec hosts with strict precedence', () => {
  const realHw = detectHostHardware();
  assert.ok(realHw.cpuCount >= 1 && realHw.totalMemMb >= 512);
  assert.deepEqual(CONCURRENCY_PROFILES, ['low', 'balanced', 'fast']);

  // Low-spec 2-core / 4GB laptop -> must clamp to 1 even under auto or fast
  const tinyHw = { cpuCount: 2, totalMemMb: 4096, freeMemMb: 2048 };
  assert.equal(
    resolveHardwareConcurrency({ cliConcurrency: 'auto', hardware: tinyHw }).concurrency,
    1
  );
  assert.equal(resolveHardwareConcurrency({ cliProfile: 'fast', hardware: tinyHw }).concurrency, 1);
  assert.equal(resolveHardwareConcurrency({ cliProfile: 'low', hardware: tinyHw }).concurrency, 1);

  // 4-core / 8GB laptop with 4.5GB free -> auto=2, low=2
  const laptopHw = { cpuCount: 4, totalMemMb: 8192, freeMemMb: 4608 };
  assert.equal(
    resolveHardwareConcurrency({ cliConcurrency: 'auto', hardware: laptopHw }).concurrency,
    2
  );
  assert.equal(
    resolveHardwareConcurrency({ cliProfile: 'low', hardware: laptopHw }).concurrency,
    2
  );

  // 8-core / 16GB machine with 10GB free -> auto=3, low=2, fast=4
  const midHw = { cpuCount: 8, totalMemMb: 16384, freeMemMb: 10240 };
  assert.equal(
    resolveHardwareConcurrency({ cliConcurrency: 'auto', hardware: midHw }).concurrency,
    3
  );
  assert.equal(resolveHardwareConcurrency({ cliProfile: 'low', hardware: midHw }).concurrency, 2);
  assert.equal(resolveHardwareConcurrency({ cliProfile: 'fast', hardware: midHw }).concurrency, 4);

  // Memory pressure guard: 8-core / 16GB but only 1.8GB free RAM -> must fall back to 1
  const pressureHw = { cpuCount: 8, totalMemMb: 16384, freeMemMb: 1800 };
  const pressurePlan = resolveHardwareConcurrency({ cliConcurrency: 'auto', hardware: pressureHw });
  assert.equal(pressurePlan.concurrency, 1);
  assert.equal(pressurePlan.reason, 'low-free-ram-guard');

  // High-spec 24-core / 64GB workstation -> auto=6, low=2, fast=8
  const workstationHw = { cpuCount: 24, totalMemMb: 65536, freeMemMb: 32768 };
  assert.equal(
    resolveHardwareConcurrency({ cliConcurrency: 'auto', hardware: workstationHw }).concurrency,
    6
  );
  assert.equal(
    resolveHardwareConcurrency({ cliProfile: 'low', hardware: workstationHw }).concurrency,
    2
  );
  assert.equal(
    resolveHardwareConcurrency({ cliProfile: 'fast', hardware: workstationHw }).concurrency,
    8
  );

  // Strict precedence: CLI --concurrency > CLI --profile > ENV AG_TEST_CONCURRENCY > ENV AG_TEST_PROFILE > default(1)
  assert.equal(resolveHardwareConcurrency({ hardware: workstationHw }).concurrency, 1);
  assert.equal(
    resolveHardwareConcurrency({ envProfile: 'balanced', hardware: workstationHw }).concurrency,
    6
  );
  assert.equal(
    resolveHardwareConcurrency({
      envConcurrency: '3',
      envProfile: 'fast',
      hardware: workstationHw
    }).concurrency,
    3
  );
  assert.equal(
    resolveHardwareConcurrency({
      cliProfile: 'low',
      envConcurrency: '5',
      hardware: workstationHw
    }).concurrency,
    2
  );
  const overridePlan = resolveHardwareConcurrency({
    cliConcurrency: '12',
    cliProfile: 'low',
    envConcurrency: '2',
    hardware: workstationHw
  });
  assert.equal(overridePlan.concurrency, 12);
  assert.match(overridePlan.warning, /exceeds hardware-safe ceiling/);

  // Custom worker memory budget narrows concurrency proportionally
  assert.equal(
    resolveHardwareConcurrency({
      cliConcurrency: 'auto',
      workerMemMb: '4096',
      hardware: { cpuCount: 16, totalMemMb: 16384, freeMemMb: 10240 }
    }).concurrency,
    2
  );
  assert.equal(parseWorkerMemMb(''), 1536);
  assert.throws(() => parseWorkerMemMb('64'), /--worker-mem-mb/);
  assert.throws(() => resolveHardwareConcurrency({ cliConcurrency: '99' }), /--concurrency/);
});

test('chunkTestFiles, parseBatchSize, parseTestTimeoutMs, and parseBatchTimeoutSec validate bounds cleanly', () => {
  assert.equal(parseBatchSize(''), 0);
  assert.equal(parseBatchSize('0'), 0);
  assert.equal(parseBatchSize('40'), 40);
  assert.throws(() => parseBatchSize('-1'), /--batch-size/);
  assert.throws(() => parseBatchSize('999'), /--batch-size/);

  assert.equal(parseTestTimeoutMs(''), 0);
  assert.equal(parseTestTimeoutMs('0'), 0);
  assert.equal(parseTestTimeoutMs('90000'), 90000);
  assert.throws(() => parseTestTimeoutMs('1000'), /--test-timeout/);
  assert.throws(() => parseTestTimeoutMs('999999'), /--test-timeout/);

  assert.equal(parseBatchTimeoutSec(''), 0);
  assert.equal(parseBatchTimeoutSec('0'), 0);
  assert.equal(parseBatchTimeoutSec('300'), 300);
  assert.throws(() => parseBatchTimeoutSec('5'), /--batch-timeout/);
  assert.throws(() => parseBatchTimeoutSec('9999'), /--batch-timeout/);

  const sample = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(chunkTestFiles(sample, 0), [['a', 'b', 'c', 'd', 'e']]);
  assert.deepEqual(chunkTestFiles(sample, 2), [['a', 'b'], ['c', 'd'], ['e']]);
  assert.deepEqual(chunkTestFiles([], 2), []);
});

test('run-tests.js CLI preserves 100% CI --shard parity and supports --list-aspects, --profile, --batch-size & --json', () => {
  const registeredFiles = readRegisteredTestFiles();

  // Verify CI 3-shard partition is disjoint and complete (union === TEST_FILES)
  const shardedUnion = [];
  for (let i = 1; i <= 3; i += 1) {
    const out = execFileSync(
      process.execPath,
      ['scripts/run-tests.js', '--shard', `${i}/3`, '--dry-run', '--json'],
      {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, AG_TEST_CONCURRENCY: '2' }
      }
    );
    const parsed = JSON.parse(out);
    assert.equal(parsed.shard, `${i}/3`);
    assert.equal(parsed.concurrency.concurrency, 2);
    shardedUnion.push(...parsed.parallelFiles, ...parsed.serialFiles);
  }
  assert.equal(shardedUnion.length, registeredFiles.length);
  assert.deepEqual(new Set(shardedUnion), new Set(registeredFiles));

  // Verify --list-aspects text & --json
  const listOut = execFileSync(process.execPath, ['scripts/run-tests.js', '--list-aspects'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    windowsHide: true
  });
  assert.match(listOut, /Available test aspects/);
  assert.match(listOut, /\bwatchdog\b/);
  assert.match(listOut, /\bcomposer\b/);
  assert.match(listOut, /\bsidebar-nav\b/);

  const listJsonRaw = execFileSync(
    process.execPath,
    ['scripts/run-tests.js', '--list-aspects', '--json'],
    {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      windowsHide: true
    }
  );
  assert.ok(
    Buffer.byteLength(listJsonRaw, 'utf8') < 4096,
    `compact --list-aspects --json should stay under 4KB for AI token efficiency, got ${Buffer.byteLength(listJsonRaw, 'utf8')}B`
  );
  const listJson = JSON.parse(listJsonRaw);
  assert.equal(listJson.totalRegistered, registeredFiles.length);
  assert.equal(listJson.aspects.length, ASPECT_DEFINITIONS.length);
  assert.equal(listJson.aspects[0].files, undefined);

  // Verify --aspect + --profile=low + --batch-size=10 + timeout flags + --dry-run --json
  const dryJson = JSON.parse(
    execFileSync(
      process.execPath,
      [
        'scripts/run-tests.js',
        '--aspect',
        'watchdog',
        '--profile=low',
        '--batch-size=10',
        '--test-timeout=90000',
        '--batch-timeout=300',
        '--force-exit',
        '--dry-run',
        '--json'
      ],
      {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, AG_TEST_CONCURRENCY: '', AG_TEST_PROFILE: '' }
      }
    )
  );
  assert.deepEqual(dryJson.selection.aspects, ['watchdog']);
  assert.equal(dryJson.batchSize, 10);
  assert.equal(dryJson.testTimeoutMs, 90000);
  assert.equal(dryJson.batchTimeoutSec, 300);
  assert.equal(dryJson.forceExitTests, true);
  assert.ok(dryJson.concurrency.concurrency <= 2);
  assert.ok(dryJson.parallelBatchCount >= 2);
  assert.ok(dryJson.parallelFiles.includes('tests/meter-ls-watchdog-overhaul.test.js'));
});
