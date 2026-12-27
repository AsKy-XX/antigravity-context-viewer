'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_DECL_DIRS = ['lib', 'src/renderer'];
const DEFAULT_REF_ROOTS = ['lib', 'src', 'tests', 'scripts', 'sidecars', 'ide', 'cli.js'];
const DEFAULT_IGNORED_FILES = new Set(['lib/meter-renderer.js']);
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'backups',
  '.local',
  'releases',
  'target',
  'out'
]);
const DECL_EXTS = new Set(['.js', '.mjs', '.cjs']);
const REF_EXTS = new Set(['.js', '.mjs', '.cjs', '.html', '.htm', '.ts', '.tsx', '.jsx']);
const JS_COMMENT_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const HTML_COMMENT_EXTS = new Set(['.html', '.htm']);
const NON_PRIVATE_FN_PREV_TOKENS = new Set([
  'export',
  'default',
  '=',
  ',',
  ':',
  '?',
  '(',
  '[',
  '+',
  '-',
  '!',
  '~',
  '*',
  '/',
  '%',
  '&',
  '|',
  '^',
  '<',
  '>',
  '.',
  'return',
  'throw',
  'yield',
  'await',
  'typeof',
  'void',
  'delete',
  'new',
  'in',
  'instanceof',
  'of',
  'case'
]);
const REGEX_PREV_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'of',
  'instanceof',
  'typeof',
  'void',
  'delete',
  'new',
  'else',
  'do',
  'yield',
  'await'
]);
const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);
const EXPR_BRACE_PREV_TOKENS = new Set([
  '=',
  ':',
  '(',
  '[',
  ',',
  '?',
  '=>',
  'return',
  'throw',
  'yield',
  'await',
  'case'
]);

function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

function forEachIdentifier(text, callback) {
  const len = text.length;
  let i = 0;
  while (i < len) {
    const ch = text[i];
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(text[i])) i += 1;
      callback(text.slice(start, i));
    } else if (ch >= '0' && ch <= '9') {
      i += 1;
      while (i < len && isIdentPart(text[i])) i += 1;
    } else {
      i += 1;
    }
  }
}

function canTokenStartRegex(prevToken, prevAfterDot, lastClosedControlParen, lastClosedExprBrace) {
  if (!prevToken) return true;
  if (
    prevToken === 'STRING' ||
    prevToken === 'TEMPLATE' ||
    prevToken === 'REGEX' ||
    prevToken === 'NUMBER'
  ) {
    return false;
  }
  if (prevToken === ')') return Boolean(lastClosedControlParen);
  if (prevToken === '}') return !lastClosedExprBrace;
  if (prevToken === ']' || prevToken === '++' || prevToken === '--') return false;
  if (/^[(\[{,;=!&|?:+\-~*%^<>]$/.test(prevToken) || prevToken === '=>') return true;
  return !prevAfterDot && REGEX_PREV_KEYWORDS.has(prevToken);
}

function stripJsComments(source) {
  const len = source.length;
  const out = [];
  let sliceStart = 0;
  let i = 0;
  let braceDepth = 0;
  let prevToken = '';
  let prevPrevToken = '';
  let prevAfterDot = false;
  let prevPrevAfterDot = false;
  let lastClosedControlParen = false;
  let lastClosedExprBrace = false;
  const templateBraceStack = [];
  const parenControlStack = [];
  const braceExprStack = [];

  function recordToken(tok, extra = {}) {
    const afterDot = prevToken === '.' || prevToken === '?.';
    prevPrevToken = prevToken;
    prevPrevAfterDot = prevAfterDot;
    prevToken = tok;
    prevAfterDot = afterDot;
    lastClosedControlParen = Boolean(extra.closesControlParen);
    lastClosedExprBrace = Boolean(extra.closesExprBrace);
  }

  function flushUpTo(pos) {
    if (pos > sliceStart) {
      out.push(source.slice(sliceStart, pos));
    }
  }

  function scanTemplateChunk() {
    while (i < len) {
      const c = source[i];
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '`') {
        i += 1;
        recordToken('TEMPLATE');
        return;
      }
      if (c === '$' && source[i + 1] === '{') {
        templateBraceStack.push(braceDepth);
        braceExprStack.push(true);
        braceDepth += 1;
        recordToken('{');
        i += 2;
        return;
      }
      i += 1;
    }
    recordToken('TEMPLATE');
  }

  while (i < len) {
    const ch = source[i];
    if (ch === '\n' || ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f') {
      i += 1;
      continue;
    }

    if (ch === '/' && source[i + 1] === '/') {
      flushUpTo(i);
      const commentStart = i;
      while (i < len && source[i] !== '\n') i += 1;
      out.push(' '.repeat(i - commentStart));
      sliceStart = i;
      continue;
    }

    if (ch === '/' && source[i + 1] === '*') {
      flushUpTo(i);
      const commentStart = i;
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        i += 1;
      }
      if (i < len) i += 2;
      out.push(source.slice(commentStart, i).replace(/[^\n]/g, ' '));
      sliceStart = i;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < len && source[i] !== quote && source[i] !== '\n') {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        i += 1;
      }
      if (i < len && source[i] === quote) i += 1;
      recordToken('STRING');
      continue;
    }

    if (ch === '`') {
      i += 1;
      scanTemplateChunk();
      continue;
    }

    if (ch === '/' && source[i + 1] !== '/' && source[i + 1] !== '*') {
      if (
        canTokenStartRegex(prevToken, prevAfterDot, lastClosedControlParen, lastClosedExprBrace)
      ) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < len && source[j] !== '\n') {
          if (source[j] === '\\') {
            j += 2;
            continue;
          }
          if (source[j] === '[') {
            inClass = true;
          } else if (source[j] === ']' && inClass) {
            inClass = false;
          } else if (source[j] === '/' && !inClass) {
            j += 1;
            closed = true;
            break;
          }
          j += 1;
        }
        if (closed) {
          while (j < len && /[a-z]/i.test(source[j])) j += 1;
          i = j;
          recordToken('REGEX');
          continue;
        }
      }
    }

    if (ch === '(') {
      const isCtrl =
        !prevAfterDot &&
        (CONTROL_PAREN_KEYWORDS.has(prevToken) ||
          (prevToken === 'await' && !prevPrevAfterDot && prevPrevToken === 'for'));
      parenControlStack.push(isCtrl);
      recordToken('(');
      i += 1;
      continue;
    }

    if (ch === ')') {
      const closesControlParen = parenControlStack.pop() === true;
      recordToken(')', { closesControlParen });
      i += 1;
      continue;
    }

    if (ch === '{') {
      const isExprBrace = !prevAfterDot && EXPR_BRACE_PREV_TOKENS.has(prevToken);
      braceExprStack.push(isExprBrace);
      braceDepth += 1;
      recordToken('{');
      i += 1;
      continue;
    }

    if (ch === '}') {
      const closesExprBrace = braceExprStack.pop() === true;
      braceDepth = Math.max(0, braceDepth - 1);
      i += 1;
      if (
        templateBraceStack.length > 0 &&
        braceDepth === templateBraceStack[templateBraceStack.length - 1]
      ) {
        templateBraceStack.pop();
        scanTemplateChunk();
      } else {
        recordToken('}', { closesExprBrace });
      }
      continue;
    }

    if (ch === '?' && source[i + 1] === '.' && !(source[i + 2] >= '0' && source[i + 2] <= '9')) {
      recordToken('?.');
      i += 2;
      continue;
    }
    if ((ch === '+' && source[i + 1] === '+') || (ch === '-' && source[i + 1] === '-')) {
      recordToken(ch + ch);
      i += 2;
      continue;
    }
    if (ch === '=' && source[i + 1] === '>') {
      recordToken('=>');
      i += 2;
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      i += 1;
      while (i < len && (isIdentPart(source[i]) || source[i] === '.')) i += 1;
      recordToken('NUMBER');
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(source[i])) i += 1;
      recordToken(source.slice(start, i));
      continue;
    }

    recordToken(ch);
    i += 1;
  }

  flushUpTo(len);
  return out.join('');
}

function stripCommentsForRef(relPath, source) {
  const ext = path.extname(relPath).toLowerCase();
  if (JS_COMMENT_EXTS.has(ext)) {
    return stripJsComments(source);
  }
  if (HTML_COMMENT_EXTS.has(ext)) {
    return source.replace(/<!--[\s\S]*?-->/g, (match) => match.replace(/[^\n]/g, ' '));
  }
  return source;
}

function walkFiles(rootDir, relTarget, exts, ignoredFiles, out = []) {
  const fullPath = path.join(rootDir, relTarget);
  if (!fs.existsSync(fullPath)) return out;
  const st = fs.statSync(fullPath);
  const normalized = relTarget.replace(/\\/g, '/');
  if (st.isFile()) {
    if (!ignoredFiles.has(normalized) && exts.has(path.extname(normalized).toLowerCase())) {
      out.push(normalized);
    }
    return out;
  }
  if (!st.isDirectory()) return out;
  const entries = fs.readdirSync(fullPath, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const childRel = path.posix.join(normalized, entry.name);
    walkFiles(rootDir, childRel, exts, ignoredFiles, out);
  }
  return out;
}

function findTopLevelFunctions(source) {
  const decls = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let prevToken = '';
  let prevTokenLine = 0;
  let prevPrevToken = '';
  let prevAfterDot = false;
  let prevPrevAfterDot = false;
  let lastClosedControlParen = false;
  let lastClosedExprBrace = false;
  let expectingFnDeclName = false;
  let pendingFn = null;
  const templateBraceStack = [];
  const parenControlStack = [];
  const braceExprStack = [];

  function recordToken(tok, tokLine, extra = {}) {
    const afterDot = prevToken === '.' || prevToken === '?.';
    prevPrevToken = prevToken;
    prevPrevAfterDot = prevAfterDot;
    prevToken = tok;
    prevTokenLine = tokLine;
    prevAfterDot = afterDot;
    lastClosedControlParen = Boolean(extra.closesControlParen);
    lastClosedExprBrace = Boolean(extra.closesExprBrace);
  }

  function scanTemplateChunk() {
    while (i < len) {
      const c = source[i];
      if (c === '\\') {
        if (source[i + 1] === '\n') line += 1;
        i += 2;
        continue;
      }
      if (c === '\n') {
        line += 1;
        i += 1;
        continue;
      }
      if (c === '`') {
        i += 1;
        recordToken('TEMPLATE', line);
        return;
      }
      if (c === '$' && source[i + 1] === '{') {
        templateBraceStack.push(braceDepth);
        braceExprStack.push(true);
        braceDepth += 1;
        recordToken('{', line);
        i += 2;
        return;
      }
      i += 1;
    }
    recordToken('TEMPLATE', line);
  }

  while (i < len) {
    const ch = source[i];
    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f') {
      i += 1;
      continue;
    }

    if (ch === '/' && source[i + 1] === '/') {
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line += 1;
        i += 1;
      }
      if (i < len) i += 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < len && source[i] !== quote && source[i] !== '\n') {
        if (source[i] === '\\') {
          if (source[i + 1] === '\n') line += 1;
          i += 2;
          continue;
        }
        i += 1;
      }
      if (i < len && source[i] === quote) i += 1;
      expectingFnDeclName = false;
      recordToken('STRING', line);
      continue;
    }

    if (ch === '`') {
      i += 1;
      expectingFnDeclName = false;
      scanTemplateChunk();
      continue;
    }

    if (ch === '/' && source[i + 1] !== '/' && source[i + 1] !== '*') {
      if (
        canTokenStartRegex(prevToken, prevAfterDot, lastClosedControlParen, lastClosedExprBrace)
      ) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < len && source[j] !== '\n') {
          if (source[j] === '\\') {
            j += 2;
            continue;
          }
          if (source[j] === '[') {
            inClass = true;
          } else if (source[j] === ']' && inClass) {
            inClass = false;
          } else if (source[j] === '/' && !inClass) {
            j += 1;
            closed = true;
            break;
          }
          j += 1;
        }
        if (closed) {
          while (j < len && /[a-z]/i.test(source[j])) j += 1;
          i = j;
          expectingFnDeclName = false;
          recordToken('REGEX', line);
          continue;
        }
      }
    }

    if (ch === '{') {
      if (
        braceDepth === 0 &&
        parenDepth === 0 &&
        bracketDepth === 0 &&
        pendingFn &&
        pendingFn.bodyStart === -1
      ) {
        pendingFn.bodyStart = i;
      }
      const isExprBrace = !prevAfterDot && EXPR_BRACE_PREV_TOKENS.has(prevToken);
      braceExprStack.push(isExprBrace);
      braceDepth += 1;
      expectingFnDeclName = false;
      recordToken('{', line);
      i += 1;
      continue;
    }

    if (ch === '}') {
      const closesExprBrace = braceExprStack.pop() === true;
      braceDepth = Math.max(0, braceDepth - 1);
      i += 1;
      expectingFnDeclName = false;
      if (
        templateBraceStack.length > 0 &&
        braceDepth === templateBraceStack[templateBraceStack.length - 1]
      ) {
        templateBraceStack.pop();
        scanTemplateChunk();
      } else {
        if (braceDepth === 0 && pendingFn && pendingFn.bodyStart !== -1) {
          pendingFn.bodyEnd = i;
          decls.push(pendingFn);
          pendingFn = null;
        }
        recordToken('}', line, { closesExprBrace });
      }
      continue;
    }

    if (ch === '(') {
      const isCtrl =
        !prevAfterDot &&
        (CONTROL_PAREN_KEYWORDS.has(prevToken) ||
          (prevToken === 'await' && !prevPrevAfterDot && prevPrevToken === 'for'));
      parenControlStack.push(isCtrl);
      parenDepth += 1;
      expectingFnDeclName = false;
      recordToken('(', line);
      i += 1;
      continue;
    }

    if (ch === ')') {
      const closesControlParen = parenControlStack.pop() === true;
      parenDepth = Math.max(0, parenDepth - 1);
      expectingFnDeclName = false;
      recordToken(')', line, { closesControlParen });
      i += 1;
      continue;
    }

    if (ch === '[') {
      bracketDepth += 1;
      expectingFnDeclName = false;
      recordToken('[', line);
      i += 1;
      continue;
    }

    if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      expectingFnDeclName = false;
      recordToken(']', line);
      i += 1;
      continue;
    }

    if (ch === '?' && source[i + 1] === '.' && !(source[i + 2] >= '0' && source[i + 2] <= '9')) {
      expectingFnDeclName = false;
      recordToken('?.', line);
      i += 2;
      continue;
    }
    if ((ch === '+' && source[i + 1] === '+') || (ch === '-' && source[i + 1] === '-')) {
      expectingFnDeclName = false;
      recordToken(ch + ch, line);
      i += 2;
      continue;
    }
    if (ch === '=' && source[i + 1] === '>') {
      expectingFnDeclName = false;
      recordToken('=>', line);
      i += 2;
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      i += 1;
      while (i < len && (isIdentPart(source[i]) || source[i] === '.')) i += 1;
      expectingFnDeclName = false;
      recordToken('NUMBER', line);
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      const startLine = line;
      while (i < len && isIdentPart(source[i])) i += 1;
      const word = source.slice(start, i);
      if (expectingFnDeclName) {
        pendingFn = {
          name: word,
          line: startLine,
          nameStart: start,
          nameEnd: i,
          bodyStart: -1,
          bodyEnd: -1
        };
        expectingFnDeclName = false;
      } else if (
        word === 'function' &&
        braceDepth === 0 &&
        parenDepth === 0 &&
        bracketDepth === 0
      ) {
        const leadingToken =
          prevToken === 'async' && prevTokenLine === startLine ? prevPrevToken : prevToken;
        if (!NON_PRIVATE_FN_PREV_TOKENS.has(leadingToken)) {
          expectingFnDeclName = true;
        }
      }
      recordToken(word, startLine);
      continue;
    }

    if (ch === ';' && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
      if (pendingFn && pendingFn.bodyStart === -1) {
        pendingFn = null;
      }
    }

    if (ch !== '*') {
      expectingFnDeclName = false;
    }

    recordToken(ch, line);
    i += 1;
  }

  return decls;
}

function isModuleScopedDeclFile(relPath) {
  const normalized = relPath.replace(/\\/g, '/');
  return !normalized.startsWith('src/renderer/');
}

function findDeadPrivateFunctions(rootDir = DEFAULT_ROOT, options = {}) {
  const declDirs = options.declDirs || DEFAULT_DECL_DIRS;
  const refRoots = options.refRoots || DEFAULT_REF_ROOTS;
  const ignoredFiles = new Set(options.ignoredFiles || DEFAULT_IGNORED_FILES);

  const declFiles = [];
  for (const dir of declDirs) {
    walkFiles(rootDir, dir, DECL_EXTS, ignoredFiles, declFiles);
  }

  const refFileSet = new Set();
  for (const target of refRoots) {
    for (const rel of walkFiles(rootDir, target, REF_EXTS, ignoredFiles)) {
      refFileSet.add(rel);
    }
  }
  for (const rel of declFiles) {
    refFileSet.add(rel);
  }

  const fileSources = new Map();
  const strippedSources = new Map();
  for (const rel of refFileSet) {
    const raw = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    fileSources.set(rel, raw);
    strippedSources.set(rel, stripCommentsForRef(rel, raw));
  }

  const allDecls = [];
  const trackedNames = new Set();
  for (const rel of declFiles) {
    const src = fileSources.get(rel);
    for (const decl of findTopLevelFunctions(src)) {
      allDecls.push({
        file: rel,
        moduleScoped: isModuleScopedDeclFile(rel),
        ...decl
      });
      trackedNames.add(decl.name);
    }
  }

  const perFileCounts = new Map();
  const sharedPoolCounts = new Map();
  for (const name of trackedNames) {
    sharedPoolCounts.set(name, 0);
  }

  for (const [rel, stripped] of strippedSources.entries()) {
    const fileMap = new Map();
    const contributeToSharedPool = !rel.startsWith('lib/');
    forEachIdentifier(stripped, (token) => {
      if (!trackedNames.has(token)) return;
      fileMap.set(token, (fileMap.get(token) || 0) + 1);
      if (contributeToSharedPool) {
        sharedPoolCounts.set(token, sharedPoolCounts.get(token) + 1);
      }
    });
    perFileCounts.set(rel, fileMap);
  }

  const selfBodyCounts = new Map();
  const sharedDeclCountByName = new Map();
  for (const decl of allDecls) {
    const key = `${decl.file}:${decl.line}:${decl.name}`;
    let ownSelfRefs = 1;
    if (decl.bodyStart >= 0 && decl.bodyEnd > decl.bodyStart) {
      const body = strippedSources.get(decl.file).slice(decl.bodyStart, decl.bodyEnd);
      forEachIdentifier(body, (token) => {
        if (token === decl.name) ownSelfRefs += 1;
      });
    }
    selfBodyCounts.set(key, ownSelfRefs);
    if (!decl.moduleScoped) {
      sharedDeclCountByName.set(decl.name, (sharedDeclCountByName.get(decl.name) || 0) + 1);
    }
  }

  const liveFileDeclsByName = new Map();
  for (const decl of allDecls) {
    if (decl.moduleScoped) {
      const fk = `${decl.file}::${decl.name}`;
      liveFileDeclsByName.set(fk, (liveFileDeclsByName.get(fk) || 0) + 1);
    }
  }

  const dead = [];
  const deadKeys = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const decl of allDecls) {
      const key = `${decl.file}:${decl.line}:${decl.name}`;
      if (deadKeys.has(key)) continue;
      const ownSelfRefs = selfBodyCounts.get(key) || 1;

      let isDead = false;
      if (decl.moduleScoped) {
        const fileCount = perFileCounts.get(decl.file)?.get(decl.name) || 0;
        const extraSameFileDecls = Math.max(
          0,
          (liveFileDeclsByName.get(`${decl.file}::${decl.name}`) || 1) - 1
        );
        isDead = fileCount - ownSelfRefs - extraSameFileDecls <= 0;
      } else {
        const poolCount = sharedPoolCounts.get(decl.name) || 0;
        const extraSharedDecls = Math.max(0, (sharedDeclCountByName.get(decl.name) || 1) - 1);
        isDead = poolCount - ownSelfRefs - extraSharedDecls <= 0;
      }

      if (isDead) {
        deadKeys.add(key);
        dead.push({ file: decl.file, line: decl.line, name: decl.name });
        changed = true;
        if (decl.moduleScoped) {
          const fk = `${decl.file}::${decl.name}`;
          liveFileDeclsByName.set(fk, Math.max(0, (liveFileDeclsByName.get(fk) || 1) - 1));
        } else {
          sharedDeclCountByName.set(
            decl.name,
            Math.max(0, (sharedDeclCountByName.get(decl.name) || 1) - 1)
          );
        }
        const fileMap = perFileCounts.get(decl.file);
        if (fileMap && fileMap.has(decl.name)) {
          fileMap.set(decl.name, fileMap.get(decl.name) - 1);
        }
        if (!decl.file.startsWith('lib/') && sharedPoolCounts.has(decl.name)) {
          sharedPoolCounts.set(decl.name, sharedPoolCounts.get(decl.name) - 1);
        }
        if (decl.bodyStart >= 0 && decl.bodyEnd > decl.bodyStart) {
          const body = strippedSources.get(decl.file).slice(decl.bodyStart, decl.bodyEnd);
          const contributeToSharedPool = !decl.file.startsWith('lib/');
          forEachIdentifier(body, (token) => {
            if (fileMap && fileMap.has(token)) {
              fileMap.set(token, fileMap.get(token) - 1);
            }
            if (contributeToSharedPool && sharedPoolCounts.has(token)) {
              sharedPoolCounts.set(token, sharedPoolCounts.get(token) - 1);
            }
          });
        }
      }
    }
  }

  dead.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return {
    dead,
    scannedDeclFiles: declFiles.length,
    scannedRefFiles: refFileSet.size,
    totalDeclarations: allDecls.length
  };
}

function main() {
  const result = findDeadPrivateFunctions(DEFAULT_ROOT);
  if (result.dead.length > 0) {
    console.error(
      `Found ${result.dead.length} unreferenced private function(s) across ${result.scannedDeclFiles} scanned module(s):`
    );
    for (const item of result.dead) {
      console.error(`  ${item.file}:${item.line} ${item.name}`);
    }
    process.exit(1);
  }
  console.log(
    `Dead-function check passed: 0 unreferenced private functions across ${result.totalDeclarations} declarations (${result.scannedDeclFiles} modules, ${result.scannedRefFiles} reference files).`
  );
}

if (require.main === module) {
  main();
}

module.exports = {
  stripJsComments,
  findTopLevelFunctions,
  findDeadPrivateFunctions
};
