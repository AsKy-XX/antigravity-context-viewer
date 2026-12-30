'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const { auditUiThemeTokens, auditUiThemeDiff } = require(
  path.join(ROOT_DIR, 'scripts', 'check-ui-theme-tokens.js')
);
const { openTestBrowser } = require('./isolated-browser');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
}

function makeTempDir(prefix) {
  const base = os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

function extractFunctionSource(src, signature) {
  const start = src.indexOf(signature);
  assert.ok(start >= 0, `Could not find ${signature}`);
  let idx = src.indexOf('{', start);
  let depth = 0;
  let inStr = null;
  for (; idx < src.length; idx += 1) {
    const ch = src[idx];
    if (inStr) {
      if (ch === '\\') {
        idx += 1;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, idx + 1);
    }
  }
  throw new Error(`Unterminated function ${signature}`);
}

test('Issue668-S3-0: lexical zero-comment, Object.hasOwn, UI theme-token, and static source hygiene', () => {
  const w87Src = readRepoFile('tests/meter-w87-sidebar-popover-soft-border-and-tone.test.js');
  const scannerBody = w87Src.slice(
    w87Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w87Src.indexOf('function findBrowserExecutable(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();
  const legacyHasOwn = new RegExp(['\\.', 'hasOwn', 'Property\\b'].join(''));

  const targets = [
    'src/renderer/aux-quick-switch.js',
    'src/renderer/main.js',
    'tests/meter-issue668-aux-new-tab-full-width-alignment.test.js'
  ];

  for (const rel of targets) {
    const code = readRepoFile(rel);
    const hits = scanFn(code).filter((h) => h && h.kind !== 'string_css');
    assert.deepEqual(
      hits,
      [],
      `Unexpected ordinary JS comments in ${rel}: ${JSON.stringify(hits.slice(0, 5))}`
    );
    assert.equal(
      legacyHasOwn.test(code),
      false,
      `Legacy hasOwnProperty found in ${rel}; use Object.hasOwn instead`
    );
  }

  const auxSrc = readRepoFile('src/renderer/aux-quick-switch.js');
  const mainSrc = readRepoFile('src/renderer/main.js');

  assert.ok(
    auxSrc.includes('function syncAuxSplitClosedAndOverlaidSlots('),
    'aux-quick-switch.js must define syncAuxSplitClosedAndOverlaidSlots helper'
  );
  assert.ok(
    auxSrc.includes(
      '[data-testid="aux-pane-split"][data-ag-has-overlaid="true"] > div:not([data-split-overlaid="true"]):not([data-split-sash]):not([data-ag-ws-owned="true"]):not([data-ag-aux-hidden-closed="true"])'
    ),
    'aux-quick-switch.js overlaid split rule must exclude data-ag-aux-hidden-closed="true"'
  );
  assert.ok(
    auxSrc.includes(
      '[data-testid="aux-pane-split"] > [data-ag-aux-hidden-closed="true"]:not([data-ag-ws-force-keep-open="true"]){width:0 !important;min-width:0 !important;max-width:0 !important;flex:0 0 0px !important;padding:0 !important;margin:0 !important;border:0 !important;overflow:hidden !important;pointer-events:none !important;}'
    ),
    'aux-quick-switch.js must collapse closed aux-pane-split slots without fragile inline style string matching'
  );
  assert.equal(
    auxSrc.includes('[style*="visibility: hidden"][data-ag-aux-hidden-closed="true"]'),
    false,
    'aux-quick-switch.js must not rely on space-sensitive [style*="visibility: hidden"] matching'
  );
  assert.ok(
    auxSrc.includes('[data-om-aux-stage="tab"][data-aux-native-tab-active="false"]'),
    'aux-quick-switch.js must collapse inactive [data-om-aux-stage="tab"] hosts in CSS'
  );
  assert.ok(
    mainSrc.includes(
      '[data-testid="aux-pane-split"][data-ag-has-overlaid="true"] > div:not([data-split-overlaid="true"]):not([data-split-sash]):not([data-ag-ws-owned="true"]):not([data-ag-aux-hidden-closed="true"])'
    ),
    'main.js overlaid split rule must exclude data-ag-aux-hidden-closed="true"'
  );

  const clearOcclusionFnSrc = extractFunctionSource(
    mainSrc,
    'function clearResidualAuxPanelOcclusion()'
  );
  assert.equal(
    clearOcclusionFnSrc.includes("hadPluginAttr || child.style.visibility === 'hidden'"),
    false,
    'clearResidualAuxPanelOcclusion must not unconditionally wipe host inline visibility:hidden'
  );
  assert.equal(
    clearOcclusionFnSrc.includes("occ.style.visibility === 'hidden'"),
    false,
    'clearResidualAuxPanelOcclusion must not wipe visibility on data-ag-aux-native-occluded nodes'
  );
  assert.ok(
    clearOcclusionFnSrc.includes('if (hadHostHidden)'),
    'clearResidualAuxPanelOcclusion must only restore inline styles for plugin-hidden nodes'
  );

  const themeReport = auditUiThemeTokens({ rootDir: ROOT_DIR, checkDocs: true });
  assert.equal(
    themeReport.ok,
    true,
    `UI theme token audit failed: ${JSON.stringify(themeReport.violations)}`
  );

  const diffReport = auditUiThemeDiff({ rootDir: ROOT_DIR, diffBase: 'HEAD' });
  assert.equal(
    diffReport.ok,
    true,
    `UI theme diff audit failed: ${JSON.stringify(diffReport.violations)}`
  );
});

test(
  'Issue668-S3-1: Real Chromium 3-layer aux-pane-split + side-panel-body keeps new-tab view full-width at 0px left offset and preserves inactive sibling display:none',
  { timeout: 45000 },
  async (t) => {
    const homeDir = makeTempDir('acv-issue668-s3-1-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { evaluate } = page;

    const auxSrc = readRepoFile('src/renderer/aux-quick-switch.js');
    const mainSrc = readRepoFile('src/renderer/main.js');
    const clearOcclusionFnSrc = extractFunctionSource(
      mainSrc,
      'function clearResidualAuxPanelOcclusion()'
    );
    const restoreSiblingFnSrc = extractFunctionSource(mainSrc, 'function restoreAuxSiblingStyle(');
    const hostSplitCssLines = mainSrc
      .split(/\r?\n/)
      .filter((ln) => ln.includes('[data-testid="aux-pane-split"]'))
      .map((ln) => ln.trim())
      .filter(
        (ln) =>
          ln.startsWith("'.agy-sheet[data-side-panel-maximized") ||
          ln.startsWith('\'[data-testid="aux-pane-split"]')
      )
      .map((ln) => ln.replace(/^'|',?$/g, ''));

    assert.ok(
      hostSplitCssLines.length >= 3,
      `Expected >=3 aux-pane-split CSS rules from main.js, got ${hostSplitCssLines.length}`
    );

    await evaluate(auxSrc);

    const report = await evaluate(`(async () => {
      document.documentElement.style.margin = '0';
      document.documentElement.style.padding = '0';
      document.body.style.margin = '0';
      document.body.style.padding = '0';
      document.body.style.background = '#141417';

      const mainSplitStyle = document.createElement('style');
      mainSplitStyle.id = 'ag-host-ws-style-test';
      mainSplitStyle.textContent = ${JSON.stringify(hostSplitCssLines.join('\n'))};
      document.head.appendChild(mainSplitStyle);

      const baseStyle = document.createElement('style');
      baseStyle.textContent = ''
        + '* { box-sizing: border-box; }'
        + '.agy-sheet { position: relative; display: flex; width: 420px; height: 720px; overflow: hidden; background: #18181b; color: #ececef; }'
        + '[data-testid="aux-pane-split"] { position: relative; display: flex; flex-direction: row; width: 100%; height: 100%; overflow: hidden; }'
        + '[data-split-sash="true"] { width: 1px; flex: 0 0 1px; background: rgba(255,255,255,0.08); }'
        + '[data-side-panel-strip="true"] { display: flex; align-items: center; gap: 4px; height: 34px; flex: 0 0 34px; padding: 0 8px; border-bottom: 1px solid rgba(255,255,255,0.1); }'
        + '[data-side-panel-body="true"] { display: flex; flex: 1 1 auto; width: 100%; min-width: 0; min-height: 0; overflow: hidden; }'
        + '[data-testid="side-panel-new-tab-view"] { display: flex; flex-direction: column; gap: 8px; padding: 16px; }'
        + '.new-tab-grid { display: flex; flex-direction: column; gap: 6px; width: 100%; }'
        + '.native-card { display: flex; align-items: center; width: 100%; padding: 8px 12px; border: 1px solid rgba(255,255,255,0.12); border-radius: 8px; background: transparent; color: #ececef; }';
      document.head.appendChild(baseStyle);

      document.body.innerHTML = ''
        + '<div id="sheet" class="agy-sheet" data-side-panel-maximized="false">'
        + '  <div id="aux-split" data-testid="aux-pane-split" data-split-root="true" data-split-three-layer-slide="true">'
        + '    <div id="layer-0-overlaid" data-split-overlaid="true" style="position:absolute;inset:0;pointer-events:none;z-index:0;">'
        + '      <div data-testid="conversation-view">Overlaid Chat Layer</div>'
        + '    </div>'
        + '    <div id="layer-1-closed" style="visibility:hidden; width:360px; flex:0 0 360px;">'
        + '      <div data-split-sized=":r1:" style="width:360px;height:100%;">'
        + '        <div data-side-panel-open="false" style="width:100%;height:100%;"></div>'
        + '      </div>'
        + '    </div>'
        + '    <div id="layer-sash" data-split-sash="true"></div>'
        + '    <div id="layer-2-open" style="position:relative;flex:1 1 auto;min-width:0;display:flex;flex-direction:column;z-index:1;">'
        + '      <div data-split-sized=":r2:" style="width:100%;height:100%;display:flex;flex-direction:column;">'
        + '        <div data-side-panel-open="true" style="width:100%;height:100%;display:flex;flex-direction:column;">'
        + '          <div id="side-scope" data-side-panel-focus-scope="true" style="width:100%;height:100%;display:flex;flex-direction:column;">'
        + '            <div id="side-strip" data-side-panel-strip="true" data-active-tab-id="file-tab-1">'
        + '              <div class="agy-aux-tab"><button id="native-file-tab" type="button" role="tab" data-tab-id="file-tab-1">文件</button></div>'
        + '              <button id="host-plus-btn" type="button" data-testid="side-panel-new-tab-button" aria-label="New tab">+</button>'
        + '            </div>'
        + '            <div id="side-body" data-side-panel-body="true">'
        + '              <div id="native-file-panel" style="display: none; flex: 1 1 auto; width: 100%; min-width: 0;">File Explorer Tab Content</div>'
        + '              <div id="ag-context-meter" style="display: flex; flex: 1 1 auto; width: 100%; height: 100%;">Context Viewer Panel</div>'
        + '            </div>'
        + '          </div>'
        + '        </div>'
        + '      </div>'
        + '    </div>'
        + '  </div>'
        + '</div>';

      const sheet = document.getElementById('sheet');
      const splitEl = document.getElementById('aux-split');
      const layer1Closed = document.getElementById('layer-1-closed');
      const scopeEl = document.getElementById('side-scope');
      const stripEl = document.getElementById('side-strip');
      const bodyEl = document.getElementById('side-body');
      const fileTabBtn = document.getElementById('native-file-tab');
      const plusBtn = document.getElementById('host-plus-btn');
      const filePanel = document.getElementById('native-file-panel');
      const pluginHostEl = document.getElementById('ag-context-meter');

      let activeChanges = [];
      const ctrl = window.AGAuxQuickSwitch.createNativeAuxTabCoexistenceController({
        document,
        window,
        lang: 'zh-CN',
        initialActive: true,
        getPluginHost: () => pluginHostEl,
        onActiveChange: (isActive, meta) => {
          activeChanges.push({ isActive, reason: meta?.reason || '' });
          pluginHostEl.setAttribute('data-aux-native-tab-active', isActive ? 'true' : 'false');
          pluginHostEl.hidden = !isActive;
          if (!isActive) {
            pluginHostEl.style.display = 'none';
            pluginHostEl.style.flex = '0 0 0px';
            pluginHostEl.style.width = '0px';
            pluginHostEl.style.height = '0px';
          }
        }
      });

      plusBtn.addEventListener('click', () => {
        stripEl.setAttribute('data-active-tab-id', 'newTab__empty');
        filePanel.style.display = 'none';
        let ntv = bodyEl.querySelector('[data-testid="side-panel-new-tab-view"]');
        if (!ntv) {
          ntv = document.createElement('div');
          ntv.id = 'new-tab-view';
          ntv.setAttribute('data-testid', 'side-panel-new-tab-view');
          const list = document.createElement('div');
          list.className = 'new-tab-grid';
          const browserCard = document.createElement('button');
          browserCard.type = 'button';
          browserCard.className = 'native-card';
          browserCard.setAttribute('data-testid', 'new-tab-card-browser');
          browserCard.textContent = 'Browser';
          const termCard = document.createElement('button');
          termCard.type = 'button';
          termCard.className = 'native-card';
          termCard.setAttribute('data-testid', 'new-tab-card-terminal');
          termCard.textContent = 'Terminal';
          list.appendChild(browserCard);
          list.appendChild(termCard);
          ntv.appendChild(list);
          bodyEl.appendChild(ntv);
        } else {
          ntv.style.display = '';
          ntv.hidden = false;
        }
      });

      fileTabBtn.addEventListener('click', () => {
        stripEl.setAttribute('data-active-tab-id', 'file-tab-1');
        const ntv = bodyEl.querySelector('[data-testid="side-panel-new-tab-view"]');
        if (ntv) ntv.style.display = 'none';
        filePanel.style.display = 'flex';
      });

      ctrl.sync(scopeEl, pluginHostEl, { lang: 'zh-CN', forceActive: true });

      const sheetRect = sheet.getBoundingClientRect();
      const cvInitialRect = pluginHostEl.getBoundingClientRect();
      const closedInitialRect = layer1Closed.getBoundingClientRect();
      const step1 = {
        sheetLeft: Math.round(sheetRect.left),
        sheetWidth: Math.round(sheetRect.width),
        cvLeft: Math.round(cvInitialRect.left),
        cvWidth: Math.round(cvInitialRect.width),
        closedLayerWidth: Math.round(closedInitialRect.width),
        closedLayerAttr: layer1Closed.getAttribute('data-ag-aux-hidden-closed'),
        splitHasOverlaid: splitEl.getAttribute('data-ag-has-overlaid'),
        filePanelOccluded: filePanel.getAttribute('data-ag-aux-native-occluded'),
        filePanelInlineDisplay: filePanel.style.display
      };

      plusBtn.click();
      await new Promise((r) => setTimeout(r, 180));

      const newTabView = bodyEl.querySelector('[data-testid="side-panel-new-tab-view"]');
      const meterCard = bodyEl.querySelector('[data-testid="new-tab-card-context-meter"]');
      const bodyRect = bodyEl.getBoundingClientRect();
      const newTabRect = newTabView ? newTabView.getBoundingClientRect() : null;
      const cardRect = meterCard ? meterCard.getBoundingClientRect() : null;
      const closedAfterPlusRect = layer1Closed.getBoundingClientRect();
      const pluginAfterPlusRect = pluginHostEl.getBoundingClientRect();
      const pluginAfterPlusCs = window.getComputedStyle(pluginHostEl);
      const filePanelAfterPlusRect = filePanel.getBoundingClientRect();

      const step2 = {
        sheetLeft: Math.round(sheetRect.left),
        bodyLeft: Math.round(bodyRect.left),
        bodyRight: Math.round(bodyRect.right),
        bodyWidth: Math.round(bodyRect.width),
        newTabLeft: newTabRect ? Math.round(newTabRect.left) : -1,
        newTabRight: newTabRect ? Math.round(newTabRect.right) : -1,
        newTabWidth: newTabRect ? Math.round(newTabRect.width) : -1,
        closedLayerWidth: Math.round(closedAfterPlusRect.width),
        closedLayerAttr: layer1Closed.getAttribute('data-ag-aux-hidden-closed'),
        filePanelInlineDisplay: filePanel.style.display,
        filePanelWidth: Math.round(filePanelAfterPlusRect.width),
        filePanelOccluded: filePanel.getAttribute('data-ag-aux-native-occluded'),
        pluginHidden: Boolean(pluginHostEl.hidden),
        pluginActiveAttr: pluginHostEl.getAttribute('data-aux-native-tab-active'),
        pluginComputedDisplay: pluginAfterPlusCs.display,
        pluginWidth: Math.round(pluginAfterPlusRect.width),
        cardMounted: Boolean(meterCard),
        cardLeft: cardRect ? Math.round(cardRect.left) : -1,
        cardRight: cardRect ? Math.round(cardRect.right) : -1,
        cardWidth: cardRect ? Math.round(cardRect.width) : -1
      };

      meterCard.click();
      await new Promise((r) => setTimeout(r, 40));
      const cvReenterRect = pluginHostEl.getBoundingClientRect();
      const step3 = {
        cvLeft: Math.round(cvReenterRect.left),
        cvWidth: Math.round(cvReenterRect.width),
        pluginHidden: Boolean(pluginHostEl.hidden),
        pluginComputedDisplay: window.getComputedStyle(pluginHostEl).display,
        closedLayerWidth: Math.round(layer1Closed.getBoundingClientRect().width)
      };

      fileTabBtn.click();
      await new Promise((r) => setTimeout(r, 40));
      const fileActiveRect = filePanel.getBoundingClientRect();
      const step4 = {
        fileLeft: Math.round(fileActiveRect.left),
        fileWidth: Math.round(fileActiveRect.width),
        pluginComputedDisplay: window.getComputedStyle(pluginHostEl).display,
        pluginWidth: Math.round(pluginHostEl.getBoundingClientRect().width),
        closedLayerWidth: Math.round(layer1Closed.getBoundingClientRect().width)
      };

      const sandboxBody = document.createElement('div');
      sandboxBody.setAttribute('data-side-panel-body', 'true');
      const hostHiddenByReactDisplay = document.createElement('div');
      hostHiddenByReactDisplay.style.display = 'none';
      hostHiddenByReactDisplay.setAttribute('data-ag-aux-native-occluded', 'true');
      const hostHiddenByReactVis = document.createElement('div');
      hostHiddenByReactVis.style.visibility = 'hidden';
      hostHiddenByReactVis.style.pointerEvents = 'none';
      hostHiddenByReactVis.setAttribute('data-ag-aux-native-occluded', 'true');
      const pluginHiddenNode = document.createElement('div');
      pluginHiddenNode.style.display = 'none';
      pluginHiddenNode.setAttribute('data-ag-aux-host-hidden', 'true');
      pluginHiddenNode.setAttribute('data-ag-aux-orig-display', 'flex');
      sandboxBody.appendChild(hostHiddenByReactDisplay);
      sandboxBody.appendChild(hostHiddenByReactVis);
      sandboxBody.appendChild(pluginHiddenNode);
      document.body.appendChild(sandboxBody);

      const runClearOcclusion = new Function(
        'document',
        'shadow',
        'host',
        'el',
        'findAuxSidebarContainer',
        ${JSON.stringify(
          'let auxQuickSwitchCtrl = null;\n' +
            restoreSiblingFnSrc +
            '\n' +
            clearOcclusionFnSrc +
            '\nclearResidualAuxPanelOcclusion();'
        )}
      );
      runClearOcclusion(document, null, pluginHostEl, () => null, () => null);

      const step5 = {
        reactDisplayPreserved: hostHiddenByReactDisplay.style.display,
        reactDisplayOccAttr: hostHiddenByReactDisplay.getAttribute('data-ag-aux-native-occluded'),
        reactVisPreserved: hostHiddenByReactVis.style.visibility,
        reactPePreserved: hostHiddenByReactVis.style.pointerEvents,
        reactVisOccAttr: hostHiddenByReactVis.getAttribute('data-ag-aux-native-occluded'),
        pluginHiddenRestoredDisplay: pluginHiddenNode.style.display,
        pluginHiddenAttrAfter: pluginHiddenNode.getAttribute('data-ag-aux-host-hidden')
      };

      ctrl.destroy();

      return { step1, step2, step3, step4, step5, activeChanges };
    })()`);

    t.diagnostic(
      `Issue668-S3-1 Chromium rects: sheetLeft=${report.step2.sheetLeft}, bodyLeft=${report.step2.bodyLeft}, newTabLeft=${report.step2.newTabLeft}, newTabWidth=${report.step2.newTabWidth}, closedLayerWidth=${report.step2.closedLayerWidth}, cardLeft=${report.step2.cardLeft}, cardRight=${report.step2.cardRight}, pluginWidth=${report.step2.pluginWidth}, pluginDisplay=${report.step2.pluginComputedDisplay}, fileDisplay=${report.step2.filePanelInlineDisplay}`
    );

    assert.equal(report.step1.sheetWidth, 420, 'Test .agy-sheet fixture must be 420px wide');
    assert.equal(
      report.step1.cvLeft,
      report.step1.sheetLeft,
      'Active Context Viewer tab must align to sheet left edge'
    );
    assert.equal(report.step1.cvWidth, 420, 'Active Context Viewer tab must span full 420px width');
    assert.equal(
      report.step1.closedLayerWidth,
      0,
      'Closed Layer 1 slot must collapse to 0px while Context Viewer is active'
    );
    assert.equal(report.step1.closedLayerAttr, 'true');
    assert.equal(report.step1.splitHasOverlaid, 'true');
    assert.equal(report.step1.filePanelOccluded, 'true');
    assert.equal(report.step1.filePanelInlineDisplay, 'none');

    assert.equal(
      report.step2.newTabLeft,
      report.step2.bodyLeft,
      `New-tab view must start at bodyRect.left (${report.step2.bodyLeft}), got ${report.step2.newTabLeft}`
    );
    assert.equal(
      report.step2.newTabLeft,
      report.step2.sheetLeft,
      `New-tab view must start at sheetRect.left (${report.step2.sheetLeft}), got ${report.step2.newTabLeft}`
    );
    assert.equal(
      report.step2.newTabWidth,
      420,
      `New-tab view must span full 420px width without right clipping, got ${report.step2.newTabWidth}`
    );
    assert.equal(
      report.step2.closedLayerWidth,
      0,
      'Closed Layer 1 slot must remain 0px after clicking +'
    );
    assert.equal(
      report.step2.filePanelInlineDisplay,
      'none',
      'Inactive native File tab panel style.display must remain none'
    );
    assert.equal(report.step2.filePanelWidth, 0);
    assert.equal(report.step2.filePanelOccluded, null);
    assert.equal(report.step2.pluginHidden, true);
    assert.equal(report.step2.pluginActiveAttr, 'false');
    assert.equal(report.step2.pluginComputedDisplay, 'none');
    assert.equal(report.step2.pluginWidth, 0);
    assert.equal(report.step2.cardMounted, true, 'new-tab-card-context-meter must be mounted');
    assert.ok(
      report.step2.cardWidth > 0 &&
        report.step2.cardLeft >= report.step2.bodyLeft &&
        report.step2.cardRight <= report.step2.bodyRight,
      `Context Viewer launcher card must fit inside bodyRect: ${JSON.stringify(report.step2)}`
    );

    assert.equal(
      report.step3.cvLeft,
      report.step1.sheetLeft,
      'Re-entering Context Viewer from new-tab card must align at sheet left'
    );
    assert.equal(
      report.step3.cvWidth,
      420,
      'Re-entering Context Viewer from new-tab card must span full 420px'
    );
    assert.equal(report.step3.pluginHidden, false);
    assert.notEqual(report.step3.pluginComputedDisplay, 'none');
    assert.equal(report.step3.closedLayerWidth, 0);

    assert.equal(
      report.step4.fileLeft,
      report.step2.bodyLeft,
      'Switching back to native File tab must align at body left'
    );
    assert.equal(
      report.step4.fileWidth,
      420,
      'Switching back to native File tab must span full 420px'
    );
    assert.equal(report.step4.pluginComputedDisplay, 'none');
    assert.equal(report.step4.pluginWidth, 0);
    assert.equal(report.step4.closedLayerWidth, 0);

    assert.equal(
      report.step5.reactDisplayPreserved,
      'none',
      'clearResidualAuxPanelOcclusion must preserve host display:none on native-occluded siblings'
    );
    assert.equal(report.step5.reactDisplayOccAttr, null);
    assert.equal(
      report.step5.reactVisPreserved,
      'hidden',
      'clearResidualAuxPanelOcclusion must preserve host visibility:hidden on native-occluded siblings'
    );
    assert.equal(
      report.step5.reactPePreserved,
      'none',
      'clearResidualAuxPanelOcclusion must preserve host pointer-events:none on native-occluded siblings'
    );
    assert.equal(report.step5.reactVisOccAttr, null);
    assert.equal(
      report.step5.pluginHiddenRestoredDisplay,
      'flex',
      'clearResidualAuxPanelOcclusion must still restore display on plugin-hidden nodes via orig attr'
    );
    assert.equal(report.step5.pluginHiddenAttrAfter, null);
  }
);
