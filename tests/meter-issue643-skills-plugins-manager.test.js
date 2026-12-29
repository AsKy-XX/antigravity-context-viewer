'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

const ROOT_DIR = path.resolve(__dirname, '..');
const skillsMgr = require(path.join(ROOT_DIR, 'lib', 'meter-skills-manager.js'));
const collector = require(path.join(ROOT_DIR, 'lib', 'meter-collector.js'));
const liveHost = require(path.join(ROOT_DIR, 'lib', 'live-host.js'));
const ideBridge = require(path.join(ROOT_DIR, 'lib', 'ide-bridge.js'));
const AGSkillsManagerUI = require(path.join(ROOT_DIR, 'src', 'renderer', 'skills-manager-ui.js'));

function makeTempFixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-issue643-'));
  t.after(() => {
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch {}
  });
  const geminiRoot = path.join(base, '.gemini');
  const agentsRoot = path.join(base, '.agents');
  const workspacePath = path.join(base, 'workspace');
  fs.mkdirSync(path.join(geminiRoot, 'config', 'skills'), { recursive: true });
  fs.mkdirSync(path.join(geminiRoot, 'config', 'plugins'), { recursive: true });
  fs.mkdirSync(path.join(geminiRoot, 'antigravity', 'builtin', 'skills'), { recursive: true });
  fs.mkdirSync(path.join(agentsRoot, 'skills'), { recursive: true });
  fs.mkdirSync(path.join(workspacePath, '.agents', 'skills'), { recursive: true });
  fs.mkdirSync(path.join(workspacePath, '.gemini', 'skills'), { recursive: true });
  return { base, geminiRoot, agentsRoot, workspacePath };
}

function writeSkill(parentDir, id, markdown, mtimeMs = null) {
  const dir = path.join(parentDir, id);
  fs.mkdirSync(dir, { recursive: true });
  const mdPath = path.join(dir, 'SKILL.md');
  fs.writeFileSync(mdPath, markdown, 'utf8');
  if (Number.isFinite(mtimeMs)) {
    const dt = new Date(mtimeMs);
    fs.utimesSync(mdPath, dt, dt);
    fs.utimesSync(dir, dt, dt);
  }
  return { dir, mdPath };
}

function writePlugin(pluginsDir, id, manifest, rules = {}) {
  const dir = path.join(pluginsDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2), 'utf8');
  const ruleEntries = Object.entries(rules);
  if (ruleEntries.length > 0) {
    const rulesDir = path.join(dir, 'rules');
    fs.mkdirSync(rulesDir, { recursive: true });
    for (const [fname, text] of ruleEntries) {
      fs.writeFileSync(path.join(rulesDir, fname), text, 'utf8');
    }
  }
  return dir;
}

function createFakeDom() {
  const listenersByTarget = new WeakMap();
  const addListener = (target, type, fn) => {
    let map = listenersByTarget.get(target);
    if (!map) {
      map = new Map();
      listenersByTarget.set(target, map);
    }
    let list = map.get(type);
    if (!list) {
      list = [];
      map.set(type, list);
    }
    list.push(fn);
  };
  const removeListener = (target, type, fn) => {
    const list = listenersByTarget.get(target)?.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  };
  const emit = (target, type, ev = {}) => {
    const list = (listenersByTarget.get(target)?.get(type) || []).slice();
    for (const fn of list) fn(ev);
  };

  function makeEl(tagName) {
    const attrs = new Map();
    const styles = new Map();
    const children = [];
    const el = {
      tagName: String(tagName || 'DIV').toUpperCase(),
      id: '',
      hidden: false,
      value: '',
      textContent: '',
      isConnected: true,
      parentNode: null,
      children,
      style: {
        setProperty(k, v) {
          styles.set(k, String(v));
        },
        getPropertyValue(k) {
          return styles.get(k) || '';
        }
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') el.id = String(v);
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      appendChild(child) {
        child.parentNode = el;
        children.push(child);
        return child;
      },
      remove() {
        el.isConnected = false;
        if (el.parentNode) {
          const i = el.parentNode.children.indexOf(el);
          if (i >= 0) el.parentNode.children.splice(i, 1);
        }
      },
      focus() {
        doc.activeElement = el;
      },
      addEventListener(type, fn) {
        addListener(el, type, fn);
      },
      removeEventListener(type, fn) {
        removeListener(el, type, fn);
      },
      dispatch(type, ev) {
        emit(el, type, ev);
      }
    };

    let inner = '';
    const subNodes = new Map();
    const ensureSub = (sel) => {
      if (!subNodes.has(sel)) {
        const sub = makeEl('div');
        subNodes.set(sel, sub);
      }
      return subNodes.get(sel);
    };
    Object.defineProperty(el, 'innerHTML', {
      get() {
        return inner;
      },
      set(val) {
        inner = String(val || '');
      }
    });
    el.querySelector = (sel) => {
      if (sel === '#ag-sm-dialog-title') return ensureSub(sel);
      if (sel === '.ag-sm-subtitle') return ensureSub(sel);
      if (sel === '[data-ag-sm-refresh] span') return ensureSub(sel);
      if (sel === '[data-ag-sm-close]') return ensureSub(sel);
      if (sel === '[data-ag-sm-search]') return ensureSub(sel);
      if (sel === '[data-ag-sm-stats]') return ensureSub(sel);
      if (sel === '[data-ag-sm-tabs]') return ensureSub(sel);
      if (sel === '[data-ag-sm-sort-trigger]') return ensureSub(sel);
      if (sel === '[data-ag-sm-sort-menu]') return ensureSub(sel);
      if (sel === '[data-ag-sm-body]') return ensureSub(sel);
      if (sel === '[data-ag-sm-toast]') return ensureSub(sel);
      return null;
    };
    return el;
  }

  const head = makeEl('head');
  const body = makeEl('body');
  const htmlEl = makeEl('html');
  htmlEl.setAttribute('data-theme', 'dark');
  const computedVars = {
    '--ag-panel-popover-bg': '#191c24',
    '--ag-panel-popover-fg': '#f3f4f6',
    '--ag-host-fg': '#f3f4f6',
    '--ag-host-border': '#2f3542',
    '--ag-host-accent': '#60a5fa'
  };
  const win = {
    getComputedStyle: () => ({
      getPropertyValue: (k) => computedVars[k] || ''
    }),
    addEventListener(type, fn) {
      addListener(win, type, fn);
    },
    removeEventListener(type, fn) {
      removeListener(win, type, fn);
    },
    dispatch(type, ev) {
      emit(win, type, ev);
    },
    _computedVars: computedVars
  };
  const doc = {
    head,
    body,
    documentElement: htmlEl,
    defaultView: win,
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    getElementById(id) {
      const scan = (node) => {
        if (node.id === id) return node;
        for (const c of node.children) {
          const hit = scan(c);
          if (hit) return hit;
        }
        return null;
      };
      return scan(head) || scan(body);
    },
    addEventListener(type, fn) {
      addListener(doc, type, fn);
    },
    removeEventListener(type, fn) {
      removeListener(doc, type, fn);
    },
    dispatch(type, ev) {
      emit(doc, type, ev);
    }
  };
  return { doc, win };
}

test('Issue #643: parseSkillMarkdown handles single-line, quoted, folded/literal YAML blocks, and prose fallback', () => {
  const single = skillsMgr.parseSkillMarkdown(
    '---\nname: alpha-skill\ndescription: Single line summary here.\n---\n# Body\n',
    'fallback'
  );
  assert.equal(single.name, 'alpha-skill');
  assert.equal(single.description, 'Single line summary here.');

  const quoted = skillsMgr.parseSkillMarkdown(
    '---\nname: "quoted-skill"\ndescription: "Handles \\"quoted\\" text cleanly"\n---\n',
    'fallback'
  );
  assert.equal(quoted.name, 'quoted-skill');
  assert.equal(quoted.description, 'Handles "quoted" text cleanly');

  const folded = skillsMgr.parseSkillMarkdown(
    '---\nname: folded-skill\ndescription: >-\n  First folded line\n  second folded line.\n---\n# Heading\n',
    'fallback'
  );
  assert.equal(folded.name, 'folded-skill');
  assert.equal(folded.description, 'First folded line second folded line.');

  const literal = skillsMgr.parseSkillMarkdown(
    '---\nname: literal-skill\ndescription: |\n  Line one.\n  Line two.\n---\n',
    'fallback'
  );
  assert.equal(literal.description, 'Line one. Line two.');

  const fallback = skillsMgr.parseSkillMarkdown(
    '---\nname: no-desc\n---\n# Title\n\n```js\nconst a = 1;\n```\n\nUse **this** prose [link](https://example.com) paragraph.\n\nSecond paragraph.',
    'fallback'
  );
  assert.equal(fallback.name, 'no-desc');
  assert.equal(fallback.description, 'Use this prose link paragraph.');
});

test('Issue #643: listSkillsAndPlugins aggregates scopes, usage/dormancy telemetry, plugin footprints, and leaks zero host paths', (t) => {
  const fx = makeTempFixture(t);
  const nowMs = Date.UTC(2026, 11, 29, 12, 0, 0);
  const dayMs = 24 * 60 * 60 * 1000;

  writeSkill(
    path.join(fx.geminiRoot, 'config', 'skills'),
    'old-unused',
    '---\nname: Old Unused\ndescription: Dormant user skill.\n---\nDetailed instructions for old unused skill.',
    nowMs - 45 * dayMs
  );
  writeSkill(
    path.join(fx.geminiRoot, 'config', 'skills-vault'),
    'cold-skill',
    '---\nname: Cold Skill\ndescription: Vaulted skill waiting to restore.\n---\nBody text.',
    nowMs - 10 * dayMs
  );
  writeSkill(
    path.join(fx.agentsRoot, 'skills'),
    'agent-active',
    '---\nname: agent-active\ndescription: Active cross-agent skill.\n---\nBody text.',
    nowMs - 60 * dayMs
  );
  writeSkill(
    path.join(fx.workspacePath, '.agents', 'skills'),
    'repo-skill',
    '---\nname: repo-skill\ndescription: Project scoped skill.\n---\nBody text.',
    nowMs - 2 * dayMs
  );
  writeSkill(
    path.join(fx.workspacePath, '.gemini', 'skills'),
    'repo-gemini-skill',
    '---\nname: repo-gemini-skill\ndescription: Gemini project skill.\n---\nBody text.',
    nowMs - 3 * dayMs
  );
  writeSkill(
    path.join(fx.geminiRoot, 'antigravity', 'builtin', 'skills'),
    'builtin-core',
    '---\nname: builtin-core\ndescription: Read-only built-in skill.\n---\nBody text.',
    nowMs - 90 * dayMs
  );

  writePlugin(
    path.join(fx.geminiRoot, 'config', 'plugins'),
    'context-viewer',
    { name: 'context-viewer', version: '1.2.22', description: 'Context Viewer itself' },
    { 'viewer.md': '# Self rules\nKeep context clear.' }
  );
  writePlugin(
    path.join(fx.geminiRoot, 'config', 'plugins'),
    'third-party-helper',
    { name: 'third-party-helper', version: '0.4.1', description: 'External helper plugin' },
    { 'rules.md': 'Always run lint before build.'.repeat(20) }
  );
  fs.writeFileSync(
    path.join(fx.geminiRoot, 'config', 'config.json'),
    JSON.stringify({ plugins: { 'third-party-helper': { enabled: false } } }, null, 2),
    'utf8'
  );

  const res = skillsMgr.listSkillsAndPlugins({
    geminiRoot: fx.geminiRoot,
    agentsRoot: fx.agentsRoot,
    workspacePath: fx.workspacePath,
    nowMs,
    skillUsageMap: {
      'agent-active': { count: 14, lastUsedAtMs: nowMs - 3 * dayMs },
      'repo-skill': { count: 2, byDate: { '2026-12-28': 2 } }
    }
  });

  assert.equal(res.ok, true);
  assert.equal(res.summary.activeSkillsCount, 5);
  assert.equal(res.summary.vaultedSkillsCount, 1);
  assert.equal(res.summary.builtinSkillsCount, 1);
  assert.equal(res.summary.pluginsCount, 2);
  assert.equal(res.summary.enabledPluginsCount, 1);
  assert.equal(res.summary.disabledPluginsCount, 1);
  assert.equal(res.summary.hasWorkspace, true);
  assert.ok(res.summary.activeCatalogTokens > 0);
  assert.ok(res.summary.savedCatalogTokens > 0);

  const oldSkill = res.skills.find((s) => s.id === 'old-unused');
  assert.equal(oldSkill.status, 'active');
  assert.equal(oldSkill.canVault, true);
  assert.equal(oldSkill.usageCount, 0);
  assert.equal(oldSkill.dormantDays, 45);
  assert.equal(oldSkill.isDormant, true);

  const agentSkill = res.skills.find((s) => s.id === 'agent-active');
  assert.equal(agentSkill.usageCount, 14);
  assert.equal(agentSkill.dormantDays, 3);
  assert.equal(agentSkill.isDormant, false);

  const builtinSkill = res.skills.find((s) => s.id === 'builtin-core');
  assert.equal(builtinSkill.canVault, false);
  assert.equal(builtinSkill.readOnly, true);

  const selfPlugin = res.plugins.find((p) => p.id === 'context-viewer');
  assert.equal(selfPlugin.isSelf, true);
  assert.equal(selfPlugin.canToggle, false);
  assert.equal(selfPlugin.enabled, true);

  const extPlugin = res.plugins.find((p) => p.id === 'third-party-helper');
  assert.equal(extPlugin.isSelf, false);
  assert.equal(extPlugin.canToggle, true);
  assert.equal(extPlugin.enabled, false);
  assert.equal(extPlugin.ruleFilesCount, 1);
  assert.ok(extPlugin.estimatedTokens > 0);

  const serialized = JSON.stringify(res);
  assert.equal(serialized.includes(fx.base), false, 'Must not leak temp root path');
  assert.equal(serialized.includes(fx.geminiRoot), false, 'Must not leak geminiRoot path');
  assert.equal(serialized.includes(fx.agentsRoot), false, 'Must not leak agentsRoot path');
  assert.equal(serialized.includes(fx.workspacePath), false, 'Must not leak workspacePath');
  assert.equal(/[A-Za-z]:\\/.test(serialized), false, 'Must not leak Windows drive paths');
  assert.equal(
    /\/(?:Users|home|tmp|var)\//.test(serialized),
    false,
    'Must not leak Unix host paths'
  );
});

test('Issue #643: cold-vault and restore roundtrip updates filesystem and collectContextEnvInventory skill count', (t) => {
  const fx = makeTempFixture(t);
  writeSkill(
    path.join(fx.geminiRoot, 'config', 'skills'),
    'alpha',
    '---\nname: alpha\ndescription: User alpha\n---\nalpha body'
  );
  writeSkill(
    path.join(fx.agentsRoot, 'skills'),
    'beta',
    '---\nname: beta\ndescription: Agent beta\n---\nbeta body'
  );
  writeSkill(
    path.join(fx.workspacePath, '.agents', 'skills'),
    'gamma',
    '---\nname: gamma\ndescription: Repo gamma\n---\ngamma body'
  );
  writeSkill(
    path.join(fx.workspacePath, '.gemini', 'skills'),
    'delta',
    '---\nname: delta\ndescription: Gemini delta\n---\ndelta body'
  );

  const invBefore = collector.collectContextEnvInventory({
    force: true,
    geminiRoot: fx.geminiRoot,
    agentsRoot: fx.agentsRoot
  });
  assert.equal(invBefore.skillsCount, 2);

  const vaultRes = skillsMgr.setSkillVaultState(
    { scope: 'user', id: 'alpha', vaulted: true },
    { geminiRoot: fx.geminiRoot, agentsRoot: fx.agentsRoot }
  );
  assert.equal(vaultRes.ok, true);
  assert.equal(vaultRes.status, 'vaulted');
  assert.equal(fs.existsSync(path.join(fx.geminiRoot, 'config', 'skills', 'alpha')), false);
  assert.equal(
    fs.existsSync(path.join(fx.geminiRoot, 'config', 'skills-vault', 'alpha', 'SKILL.md')),
    true
  );

  const invVaulted = collector.collectContextEnvInventory({
    force: true,
    geminiRoot: fx.geminiRoot,
    agentsRoot: fx.agentsRoot
  });
  assert.equal(invVaulted.skillsCount, 1);
  assert.equal(
    invVaulted.skills.some((s) => s.name === 'alpha'),
    false
  );

  const restoreRes = skillsMgr.setSkillVaultState(
    { scope: 'user', id: 'alpha', vaulted: false },
    { geminiRoot: fx.geminiRoot, agentsRoot: fx.agentsRoot }
  );
  assert.equal(restoreRes.ok, true);
  assert.equal(restoreRes.status, 'active');
  assert.equal(
    fs.existsSync(path.join(fx.geminiRoot, 'config', 'skills', 'alpha', 'SKILL.md')),
    true
  );

  const invRestored = collector.collectContextEnvInventory({
    force: true,
    geminiRoot: fx.geminiRoot,
    agentsRoot: fx.agentsRoot
  });
  assert.equal(invRestored.skillsCount, 2);
  assert.equal(
    invRestored.skills.some((s) => s.name === 'alpha'),
    true
  );

  const wsVault = skillsMgr.setSkillVaultState(
    { scope: 'workspace', id: 'gamma', vaulted: true },
    { geminiRoot: fx.geminiRoot, agentsRoot: fx.agentsRoot, workspacePath: fx.workspacePath }
  );
  assert.equal(wsVault.ok, true);
  assert.equal(
    fs.existsSync(path.join(fx.workspacePath, '.agents', 'skills-vault', 'gamma', 'SKILL.md')),
    true
  );

  const wsGeminiVault = skillsMgr.setSkillVaultState(
    { scope: 'workspace-gemini', id: 'delta', vaulted: true },
    { geminiRoot: fx.geminiRoot, agentsRoot: fx.agentsRoot, workspacePath: fx.workspacePath }
  );
  assert.equal(wsGeminiVault.ok, true);
  assert.equal(
    fs.existsSync(path.join(fx.workspacePath, '.gemini', 'skills-vault', 'delta', 'SKILL.md')),
    true
  );
});

test('Issue #643: security rejections block traversal, builtin mutation, self-disable, symlink escapes, and destination collision', (t) => {
  const fx = makeTempFixture(t);
  writeSkill(
    path.join(fx.geminiRoot, 'antigravity', 'builtin', 'skills'),
    'builtin-a',
    '---\nname: builtin-a\n---\nbody'
  );
  writeSkill(
    path.join(fx.geminiRoot, 'config', 'skills'),
    'dup-skill',
    '---\nname: dup-skill\n---\nactive copy'
  );
  writeSkill(
    path.join(fx.geminiRoot, 'config', 'skills-vault'),
    'dup-skill',
    '---\nname: dup-skill\n---\nvaulted copy'
  );
  writePlugin(path.join(fx.geminiRoot, 'config', 'plugins'), 'context-viewer', {
    name: 'context-viewer',
    version: '1.2.22'
  });
  writePlugin(path.join(fx.geminiRoot, 'config', 'plugins'), 'alias-self', {
    name: 'context-viewer',
    version: '1.2.22'
  });

  const opts = {
    geminiRoot: fx.geminiRoot,
    agentsRoot: fx.agentsRoot,
    workspacePath: fx.workspacePath
  };

  for (const badId of [
    '../escape',
    '..\\escape',
    '..',
    '.',
    'a/b',
    'a\\b',
    '',
    'bad name with spaces'
  ]) {
    const r1 = skillsMgr.setSkillVaultState({ scope: 'user', id: badId, vaulted: true }, opts);
    assert.equal(r1.ok, false);
    assert.equal(r1.code, 'ERR_INVALID_ID');
    const r2 = skillsMgr.setPluginEnabledState({ id: badId, enabled: false }, opts);
    assert.equal(r2.ok, false);
    assert.equal(r2.code, 'ERR_INVALID_ID');
  }

  const builtinRes = skillsMgr.setSkillVaultState(
    { scope: 'builtin', id: 'builtin-a', vaulted: true },
    opts
  );
  assert.equal(builtinRes.ok, false);
  assert.equal(builtinRes.code, 'ERR_BUILTIN_READONLY');

  const badScopeRes = skillsMgr.setSkillVaultState(
    { scope: 'plugin', id: 'dup-skill', vaulted: true },
    opts
  );
  assert.equal(badScopeRes.ok, false);
  assert.equal(badScopeRes.code, 'ERR_INVALID_SCOPE');

  const selfRes = skillsMgr.setPluginEnabledState({ id: 'context-viewer', enabled: false }, opts);
  assert.equal(selfRes.ok, false);
  assert.equal(selfRes.code, 'ERR_SELF_PROTECTED');

  const aliasSelfRes = skillsMgr.setPluginEnabledState({ id: 'alias-self', enabled: false }, opts);
  assert.equal(aliasSelfRes.ok, false);
  assert.equal(aliasSelfRes.code, 'ERR_SELF_PROTECTED');

  const collisionRes = skillsMgr.setSkillVaultState(
    { scope: 'user', id: 'dup-skill', vaulted: true },
    opts
  );
  assert.equal(collisionRes.ok, false);
  assert.equal(collisionRes.code, 'ERR_TARGET_EXISTS');
  assert.equal(
    fs.existsSync(path.join(fx.geminiRoot, 'config', 'skills', 'dup-skill', 'SKILL.md')),
    true
  );

  const outsideDir = path.join(fx.base, 'outside-skill');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'SKILL.md'), '---\nname: outside\n---\noutside', 'utf8');
  const linkPath = path.join(fx.geminiRoot, 'config', 'skills', 'linked-skill');
  fs.symlinkSync(outsideDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');

  const symRes = skillsMgr.setSkillVaultState(
    { scope: 'user', id: 'linked-skill', vaulted: true },
    opts
  );
  assert.equal(symRes.ok, false);
  assert.equal(symRes.code, 'ERR_SYMLINK_NOT_ALLOWED');
  assert.equal(fs.existsSync(path.join(outsideDir, 'SKILL.md')), true);
});

test('Issue #643: setPluginEnabledState atomically updates config.json preserving unrelated keys and syncs inventory', (t) => {
  const fx = makeTempFixture(t);
  writePlugin(
    path.join(fx.geminiRoot, 'config', 'plugins'),
    'extra-plugin',
    { name: 'extra-plugin', version: '2.0.0', description: 'Helper rules plugin' },
    { 'guide.md': '# Guide\nFollow coding standards closely.' }
  );
  const cfgPath = path.join(fx.geminiRoot, 'config', 'config.json');
  fs.writeFileSync(
    cfgPath,
    JSON.stringify(
      {
        theme: 'solarized',
        customKey: { nested: [1, 2, 3] },
        plugins: {
          otherPlugin: { enabled: true, mode: 'strict' },
          'extra-plugin': { priority: 9 }
        }
      },
      null,
      2
    ),
    'utf8'
  );

  const invEnabled = collector.collectContextEnvInventory({
    force: true,
    geminiRoot: fx.geminiRoot,
    agentsRoot: fx.agentsRoot
  });
  assert.equal(
    invEnabled.memoryFiles.some((m) => m.scope === 'plugin:extra-plugin'),
    true
  );

  const disableRes = skillsMgr.setPluginEnabledState(
    { id: 'extra-plugin', enabled: false },
    { geminiRoot: fx.geminiRoot, agentsRoot: fx.agentsRoot }
  );
  assert.equal(disableRes.ok, true);
  assert.equal(disableRes.enabled, false);

  const cfgAfterDisable = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.equal(cfgAfterDisable.theme, 'solarized');
  assert.deepEqual(cfgAfterDisable.customKey, { nested: [1, 2, 3] });
  assert.deepEqual(cfgAfterDisable.plugins.otherPlugin, { enabled: true, mode: 'strict' });
  assert.deepEqual(cfgAfterDisable.plugins['extra-plugin'], { priority: 9, enabled: false });

  const leftoverTmps = fs
    .readdirSync(path.join(fx.geminiRoot, 'config'))
    .filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftoverTmps, []);

  const invDisabled = collector.collectContextEnvInventory({
    force: true,
    geminiRoot: fx.geminiRoot,
    agentsRoot: fx.agentsRoot
  });
  assert.equal(
    invDisabled.memoryFiles.some((m) => m.scope === 'plugin:extra-plugin'),
    false
  );

  const enableRes = skillsMgr.setPluginEnabledState(
    { id: 'extra-plugin', enabled: true },
    { geminiRoot: fx.geminiRoot, agentsRoot: fx.agentsRoot }
  );
  assert.equal(enableRes.ok, true);
  assert.equal(enableRes.enabled, true);

  const invReEnabled = collector.collectContextEnvInventory({
    force: true,
    geminiRoot: fx.geminiRoot,
    agentsRoot: fx.agentsRoot
  });
  assert.equal(
    invReEnabled.memoryFiles.some((m) => m.scope === 'plugin:extra-plugin'),
    true
  );
});

test('Issue #643: Live HTTP, IDE Bridge, Sidecar allowlist, IPC, and Preload wiring enforce auth and 32KB body cap', async (t) => {
  const fx = makeTempFixture(t);
  writeSkill(
    path.join(fx.geminiRoot, 'config', 'skills'),
    'http-skill',
    '---\nname: http-skill\ndescription: Via HTTP\n---\nbody'
  );
  const prevTestMode = process.env.AG_METER_TEST_MODE;
  process.env.AG_METER_TEST_MODE = '1';
  t.after(() => {
    if (prevTestMode === undefined) delete process.env.AG_METER_TEST_MODE;
    else process.env.AG_METER_TEST_MODE = prevTestMode;
  });

  let boundPort = 0;
  const secret = 'issue643-secret-token';
  const handler = liveHost.createLiveRequestHandler({
    secret,
    getAllowedOrigins: () => [`http://127.0.0.1:${boundPort}`],
    getBridgeOrigin: () => `http://127.0.0.1:${boundPort}`
  });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  boundPort = server.address().port;
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const postJson = (rawBody, token = secret) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: boundPort,
          path: '/skills-manager-action',
          method: 'POST',
          headers: {
            Origin: `http://127.0.0.1:${boundPort}`,
            'Content-Type': 'application/json',
            ...(token ? { 'X-AG-Context-Token': token } : {})
          }
        },
        (res) => {
          let data = '';
          res.on('data', (c) => {
            data += c;
          });
          res.on('end', () => resolve({ status: res.statusCode, body: data }));
        }
      );
      req.on('error', reject);
      req.end(rawBody);
    });

  const unauth = await postJson(JSON.stringify({ action: 'list' }), 'wrong-token');
  assert.equal(unauth.status, 403);

  const oversized = await postJson(JSON.stringify({ action: 'list', pad: 'x'.repeat(35000) }));
  assert.equal(oversized.status, 413);

  const listHttp = await postJson(
    JSON.stringify({
      action: 'list',
      geminiRoot: fx.geminiRoot,
      agentsRoot: fx.agentsRoot,
      workspacePath: fx.workspacePath
    })
  );
  assert.equal(listHttp.status, 200);
  const parsedList = JSON.parse(listHttp.body);
  assert.equal(parsedList.ok, true);
  assert.equal(
    parsedList.skills.some((s) => s.id === 'http-skill'),
    true
  );
  assert.equal(listHttp.body.includes(fx.geminiRoot), false);

  const bridge = ideBridge.createIdeBridge({ homeDir: fx.base, workspacePath: fx.workspacePath });
  t.after(() => {
    try {
      bridge.dispose();
    } catch {}
  });
  const bridgeList = await bridge.dispatch('/skills-manager-action', { action: 'list' });
  assert.equal(bridgeList.ok, true);
  assert.equal(
    bridgeList.skills.some((s) => s.id === 'http-skill'),
    true
  );

  const bridgeHuge = await bridge.dispatch('/skills-manager-action', {
    action: 'list',
    pad: 'y'.repeat(35000)
  });
  assert.equal(bridgeHuge.ok, false);
  assert.equal(bridgeHuge.code, 'ERR_PAYLOAD_TOO_LARGE');

  const sidecarMod = await import(
    pathToFileURL(path.join(ROOT_DIR, 'sidecars', 'panel', 'main.mjs')).href
  );
  assert.equal(sidecarMod.ALLOWED_SIDECAR_INVOKE_ROUTES.has('/skills-manager-action'), true);
  assert.equal(sidecarMod.SIDECAR_READ_ONLY_INVOKE_ROUTES.has('/skills-manager-action'), false);

  const mainSrc = fs.readFileSync(path.join(ROOT_DIR, 'lib', 'meter-main.js'), 'utf8');
  const installerSrc = fs.readFileSync(path.join(ROOT_DIR, 'lib', 'modular-installer.js'), 'utf8');
  assert.ok(mainSrc.includes("'context-meter:skills-manager-action'"));
  assert.ok(installerSrc.includes('context-meter:skills-manager-action'));
  assert.ok(installerSrc.includes('skillsManagerAction:'));
});

test('Issue #643: AGSkillsManagerUI filtering, sorting, modal interactions, theme tokens, and W74-0 comment hygiene', async () => {
  const sampleItems = [
    {
      kind: 'skill',
      scope: 'user',
      id: 'z-dormant',
      name: 'Z Dormant',
      description: 'Old tool',
      status: 'active',
      enabled: true,
      canVault: true,
      catalogTokens: 80,
      estimatedTokens: 400,
      usageCount: 0,
      dormantDays: 60,
      isDormant: true
    },
    {
      kind: 'skill',
      scope: 'agents',
      id: 'a-hot',
      name: 'A Hot',
      description: 'Used daily',
      status: 'active',
      enabled: true,
      canVault: true,
      catalogTokens: 150,
      estimatedTokens: 900,
      usageCount: 25,
      dormantDays: 1,
      isDormant: false
    },
    {
      kind: 'skill',
      scope: 'user',
      id: 'm-vaulted',
      name: 'M Vaulted',
      description: 'Cold stored',
      status: 'vaulted',
      enabled: false,
      canVault: true,
      catalogTokens: 60,
      estimatedTokens: 300,
      usageCount: 2,
      dormantDays: 40,
      isDormant: true
    },
    {
      kind: 'plugin',
      scope: 'plugin',
      id: 'ext-plug',
      name: 'Ext Plugin',
      version: '1.0.0',
      description: 'Third party',
      status: 'active',
      enabled: true,
      canVault: false,
      canToggle: true,
      isSelf: false,
      catalogTokens: 120,
      estimatedTokens: 120,
      ruleFilesCount: 2,
      dormantDays: 5
    }
  ];

  assert.deepEqual(
    AGSkillsManagerUI.filterAndSortSkillsManagerItems(sampleItems, {
      filter: 'dormant',
      sortBy: 'dormant'
    }).map((x) => x.id),
    ['z-dormant']
  );
  assert.deepEqual(
    AGSkillsManagerUI.filterAndSortSkillsManagerItems(sampleItems, { filter: 'vaulted' }).map(
      (x) => x.id
    ),
    ['m-vaulted']
  );
  assert.deepEqual(
    AGSkillsManagerUI.filterAndSortSkillsManagerItems(sampleItems, { filter: 'plugins' }).map(
      (x) => x.id
    ),
    ['ext-plug']
  );
  assert.deepEqual(
    AGSkillsManagerUI.filterAndSortSkillsManagerItems(sampleItems, {
      filter: 'all',
      sortBy: 'tokens'
    }).map((x) => x.id),
    ['a-hot', 'ext-plug', 'z-dormant', 'm-vaulted']
  );
  assert.deepEqual(
    AGSkillsManagerUI.filterAndSortSkillsManagerItems(sampleItems, {
      filter: 'all',
      sortBy: 'usage'
    }).map((x) => x.id),
    ['a-hot', 'm-vaulted', 'z-dormant', 'ext-plug']
  );
  assert.deepEqual(
    AGSkillsManagerUI.filterAndSortSkillsManagerItems(sampleItems, {
      filter: 'all',
      query: 'cold stored'
    }).map((x) => x.id),
    ['m-vaulted']
  );

  const css = AGSkillsManagerUI.buildSkillsManagerCss();
  assert.ok(css.includes('--ag-panel-popover-bg'));
  assert.ok(css.includes('--ag-host-control-border'));
  assert.ok(css.includes('--ag-panel-row-bg'));
  assert.equal(/var\(\s*--popover\b/.test(css), false);
  assert.equal(/<select\b/i.test(css), false);

  const { doc, win } = createFakeDom();
  const calls = [];
  let itemsState = sampleItems.map((x) => ({ ...x }));
  const modal = AGSkillsManagerUI.createSkillsManagerModal({
    document: doc,
    window: win,
    invokeAction: async (payload) => {
      calls.push(payload);
      if (payload.action === 'set_skill_vault') {
        itemsState = itemsState.map((it) =>
          it.id === payload.id
            ? { ...it, status: payload.vaulted ? 'vaulted' : 'active', enabled: !payload.vaulted }
            : it
        );
      }
      return {
        ok: true,
        summary: {
          activeSkillsCount: itemsState.filter((x) => x.kind === 'skill' && x.status === 'active')
            .length,
          vaultedSkillsCount: itemsState.filter((x) => x.kind === 'skill' && x.status === 'vaulted')
            .length,
          activeCatalogTokens: 230,
          activeFullTokens: 1300,
          savedCatalogTokens: 60,
          pluginsCount: 1,
          enabledPluginsCount: 1,
          disabledPluginsCount: 0
        },
        items: itemsState
      };
    }
  });

  assert.equal(modal.open(), true);
  assert.equal(modal.isOpen(), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, 'list');

  const overlay = doc.getElementById(AGSkillsManagerUI.MODAL_ID);
  assert.ok(overlay);
  assert.equal(overlay.style.getPropertyValue('--ag-panel-popover-bg'), '#191c24');

  win._computedVars['--ag-panel-popover-bg'] = '#fafafa';
  win.dispatch('ag-host-theme-palette-change', {});
  assert.equal(overlay.style.getPropertyValue('--ag-panel-popover-bg'), '#fafafa');

  overlay.dispatch('click', {
    target: {
      closest: (sel) =>
        sel === '[data-ag-sm-action]'
          ? {
              disabled: false,
              getAttribute: (a) =>
                ({
                  'data-ag-sm-action': 'vault',
                  'data-ag-sm-scope': 'user',
                  'data-ag-sm-id': 'z-dormant',
                  'data-ag-sm-name': 'Z Dormant'
                })[a] || ''
            }
          : null
    }
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], {
    action: 'set_skill_vault',
    scope: 'user',
    id: 'z-dormant',
    vaulted: true
  });
  assert.equal(modal.getState().items.find((x) => x.id === 'z-dormant').status, 'vaulted');

  doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(modal.isOpen(), false);
  modal.dispose();

  const w56Src = fs.readFileSync(
    path.join(ROOT_DIR, 'tests', 'meter-w56-trace-requests-collab-collapse.test.js'),
    'utf8'
  );
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  const scanOrdinaryCommentsLexical = new Function(
    `${scannerBody}; return scanOrdinaryCommentsLexical;`
  )();

  for (const rel of [
    'lib/meter-skills-manager.js',
    'src/renderer/skills-manager-ui.js',
    'tests/meter-issue643-skills-plugins-manager.test.js'
  ]) {
    const src = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    const hits = scanOrdinaryCommentsLexical(src);
    assert.deepEqual(
      hits,
      [],
      `Unexpected ordinary comments in ${rel}: ${JSON.stringify(hits.slice(0, 5))}`
    );
    assert.equal(
      /\bObject\.prototype\.hasOwnProperty\.call\b/.test(src),
      false,
      `Legacy hasOwnProperty in ${rel}`
    );
  }
});
