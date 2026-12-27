'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { findDeadPrivateFunctions } = require('../scripts/check-dead-functions');
const { findLegacyHasOwnPropertyCalls, scanTextContent } = require('../scripts/check-clean');

const REPO_ROOT = path.resolve(__dirname, '..');

function createTempWorkspace(files) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-dead-fn-'));
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(tmpDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, 'utf8');
  }
  return tmpDir;
}

test('repository has zero unreferenced private functions', () => {
  const result = findDeadPrivateFunctions(REPO_ROOT);
  assert.deepEqual(
    result.dead,
    [],
    `Unexpected dead private functions: ${JSON.stringify(result.dead)}`
  );
  assert.ok(result.totalDeclarations > 1000);
});

test('catches synthetic unreferenced private functions including transitive dead helpers', () => {
  const lineCommentPrefix = String.fromCharCode(47, 47);
  const tmpDir = createTempWorkspace({
    'lib/sample.js': [
      "'use strict';",
      'function activeHelper() { return 1; }',
      'function transitiveDeadHelper() { return 2; }',
      'function unusedPrivateHelper() { return transitiveDeadHelper(); }',
      'module.exports = { activeHelper };',
      ''
    ].join('\n'),
    'src/renderer/widget.js': [
      'function usedInUi() { return true; }',
      'function orphanRendererFn() { return false; }',
      'usedInUi();',
      ''
    ].join('\n'),
    'lib/meter-renderer.js': [
      `${lineCommentPrefix} Generated bundle copy must be ignored`,
      'function orphanRendererFn() { return false; }',
      ''
    ].join('\n')
  });

  try {
    const result = findDeadPrivateFunctions(tmpDir);
    const deadNames = result.dead.map((d) => `${d.file}:${d.name}`);
    assert.deepEqual(deadNames, [
      'lib/sample.js:transitiveDeadHelper',
      'lib/sample.js:unusedPrivateHelper',
      'src/renderer/widget.js:orphanRendererFn'
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('allows VM-sandbox *ForTest helpers referenced from tests/', () => {
  const tmpDir = createTempWorkspace({
    'src/renderer/colors.js': [
      'function getThemeTokenCacheStats() { return { l1Hits: 1 }; }',
      'function resetHostThemeRpcQueueForTest() { return true; }',
      'function initDashboardGridForTest() { return true; }',
      ''
    ].join('\n'),
    'tests/renderer-sandbox.test.js': [
      "'use strict';",
      'const stats = sandbox.getThemeTokenCacheStats();',
      'sandbox.resetHostThemeRpcQueueForTest();',
      'sandbox.initDashboardGridForTest();',
      'void stats;',
      ''
    ].join('\n')
  });

  try {
    const result = findDeadPrivateFunctions(tmpDir);
    assert.deepEqual(result.dead, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('does not flag exported functions, $-prefixed live functions, or named function expressions', () => {
  const tmpDir = createTempWorkspace({
    'lib/foo.mjs': [
      'export function libraryApi() {}',
      'export async function asyncLibraryApi() {}',
      'export default function defaultLibraryApi() {}',
      'export function* generatorLibraryApi() {}',
      'function $active() {}',
      '$active();',
      'function active$() {}',
      'active$();',
      'const fn = function helperName() {};',
      'fn();',
      'const asyncFn = async function asyncHelperName() {};',
      'void asyncFn;',
      'const list = [function arrayHelperName() {}];',
      'void list;',
      ''
    ].join('\n')
  });

  try {
    const result = findDeadPrivateFunctions(tmpDir);
    assert.deepEqual(result.dead, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('catches unused functions referenced only in comments and unused $-prefixed functions', () => {
  const lineComment = String.fromCharCode(47, 47);
  const blockOpen = String.fromCharCode(47, 42);
  const blockClose = String.fromCharCode(42, 47);
  const tmpDir = createTempWorkspace({
    'lib/foo.mjs': [
      `${lineComment} TODO: remove oldThing soon`,
      `${blockOpen} oldThing is deprecated ${blockClose}`,
      'function oldThing() {',
      `  ${lineComment} oldThing`,
      '  return 1;',
      '}',
      'function $unusedDollarFn() {',
      '  return 2;',
      '}',
      'function usedInTemplateString() {',
      '  return 3;',
      '}',
      `const html = \`<button onclick="usedInTemplateString()">${lineComment} not a comment</button>\`;`,
      'void html;',
      ''
    ].join('\n')
  });

  try {
    const result = findDeadPrivateFunctions(tmpDir);
    const deadNames = result.dead.map((d) => `${d.file}:${d.name}`);
    assert.deepEqual(deadNames, ['lib/foo.mjs:oldThing', 'lib/foo.mjs:$unusedDollarFn']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('keeps JS tokenizers synchronized on regex literals after if/while/for/else/do and block braces', () => {
  const tmpDir = createTempWorkspace({
    'lib/regex-control.js': [
      "'use strict';",
      'function runChecks(ok, s, items) {',
      '  if (ok) /`/.test(s);',
      '  else /"/.test(s);',
      "  while (false) /'/.test(s);",
      '  for (const item of items) /`/.test(item);',
      '  do /`/.test(s); while (false);',
      '  { void s; } /`/.test(s);',
      '  return true;',
      '}',
      'function deadAfterIfRegex() { return 1; }',
      'module.exports = { runChecks };',
      ''
    ].join('\n')
  });

  try {
    const result = findDeadPrivateFunctions(tmpDir);
    assert.deepEqual(
      result.dead.map((d) => `${d.file}:${d.name}`),
      ['lib/regex-control.js:deadAfterIfRegex']
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const legacyCall = ['Object', 'prototype', 'hasOwnProperty', 'call'].join('.');
  const cleanProbeSrc = [
    'if (ok) /`/.test(s);',
    'else /"/.test(s);',
    "while (false) /'/.test(s);",
    `const hit = ${legacyCall}(obj, 'k');`,
    'void hit;'
  ].join('\n');

  const hits = findLegacyHasOwnPropertyCalls(cleanProbeSrc);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].line, 4);

  const scanRes = scanTextContent('lib/probe.js', cleanProbeSrc, {
    fileSet: new Set(),
    patterns: []
  });
  assert.equal(
    scanRes.blocking.some((item) => item.rule === 'legacy-hasownproperty-call'),
    true
  );
});

test('catches self-recursive dead functions, cross-module duplicate names, and JSON locale collisions', () => {
  const tmpDir = createTempWorkspace({
    'lib/a.js': [
      "'use strict';",
      'function dupHelper() { return 10; }',
      'function selfRecursiveDead(n) { return n > 0 ? selfRecursiveDead(n - 1) : 0; }',
      'function uniqueDeadHelper() { return 42; }',
      'module.exports = { val: dupHelper() };',
      ''
    ].join('\n'),
    'lib/b.js': [
      "'use strict';",
      'function dupHelper() { return 20; }',
      'function activeB() { return 30; }',
      'module.exports = { activeB };',
      ''
    ].join('\n'),
    'src/renderer/locales/en.json': JSON.stringify(
      {
        label: 'uniqueDeadHelper',
        hint: 'selfRecursiveDead dupHelper'
      },
      null,
      2
    )
  });

  try {
    const result = findDeadPrivateFunctions(tmpDir);
    const deadNames = result.dead.map((d) => `${d.file}:${d.name}`);
    assert.deepEqual(deadNames, [
      'lib/a.js:selfRecursiveDead',
      'lib/a.js:uniqueDeadHelper',
      'lib/b.js:dupHelper'
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
