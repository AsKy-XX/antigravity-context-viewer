'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

test('Issue #265: Light DOM injected stylesheets must contain zero :has() selectors to prevent Blink PDF TextLayer O(N^2) RecalcStyle freeze', () => {
  const lightDomModules = [
    'src/renderer/aux-quick-switch.js',
    'src/renderer/code-block-collapse.js',
    'src/renderer/sidebar-quick-pin.js',
    'src/renderer/sidebar-recent.js',
    'src/renderer/sidebar-status.js',
    'src/renderer/session-storage-ui.js',
    'src/renderer/session-batch-manager.js',
    'src/renderer/dynamic-bg.js',
    'src/renderer/host-settings.js',
    'src/renderer/main.js'
  ];

  for (const rel of lightDomModules) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const strippedComments = raw.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, '');
    assert.equal(
      strippedComments.includes(':has('),
      false,
      `${rel} injects styles into host Light DOM and must not contain :has(...) selectors (triggers quadratic style recalculation during PDF.js TextLayer canvas.measureText loop)`
    );
  }
});

