'use strict';

const os = require('node:os');
const { execFileSync } = require('node:child_process');

const DEFAULT_WORKER_MEM_MB = 1536;
const MIN_WORKER_MEM_MB = 256;
const MAX_WORKER_MEM_MB = 8192;
const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 16;
const AUTO_CONCURRENCY_CAP = 6;
const FAST_CONCURRENCY_CAP = 8;
const MAX_BATCH_SIZE = 500;
const MIN_TEST_TIMEOUT_MS = 5000;
const MAX_TEST_TIMEOUT_MS = 600000;
const MIN_BATCH_TIMEOUT_SEC = 10;
const MAX_BATCH_TIMEOUT_SEC = 3600;
const CONCURRENCY_PROFILES = Object.freeze(['low', 'balanced', 'fast']);

const ASPECT_DEFINITIONS = Object.freeze([
  {
    id: 'watchdog',
    label: 'Watchdog, Stall Rescue & Recovery',
    description:
      'LS watchdog, stall rescue, subagent abort, host-guard, autoguard, error recovery & rehydrate',
    patterns: [
      /watchdog/i,
      /host-guard/i,
      /hostguard/i,
      /autoguard/i,
      /session-error-recovery/i,
      /sidebar-rescue/i,
      /rehydrate/i,
      /turn-footer-recovery/i,
      /recovery-enhance/i,
      /first-install-recovery/i,
      /nudge-bridge/i
    ]
  },
  {
    id: 'composer',
    label: 'Composer, Drafts & Compacting',
    description:
      'Composer drafts vault, typing predictor/FX/glow, slash commands, compacting indicator & orb TTFT',
    patterns: [
      /composer/i,
      /draft/i,
      /typing/i,
      /predict/i,
      /next-prompt/i,
      /nextprompt/i,
      /voice-input/i,
      /compacting/i,
      /autocompact/i,
      /slash-guard/i,
      /orb-/i,
      /-orb-/i,
      /tab-fill/i,
      /force-tab/i,
      /multiline-predict/i,
      /vault-safety/i
    ]
  },
  {
    id: 'sidebar-nav',
    label: 'Sidebar, Navigation, Context Menu & Split Panes',
    description:
      'Sidebar recent/status/pin/decorations, Ctrl+K nav, bookmarks, search-tags, context menu & split panes',
    patterns: [
      /sidebar/i,
      /cmdk/i,
      /cmdnav/i,
      /nav-capsule/i,
      /nav-/i,
      /-nav/i,
      /context-menu/i,
      /bookmark/i,
      /search-tags/i,
      /session-search/i,
      /split-?pane/i,
      /dualpane/i,
      /right-?pane/i,
      /compact-right-pane/i,
      /compact-pane/i,
      /compact-file-sidebar/i,
      /compact-switch/i,
      /compact-footer/i,
      /compact-click/i,
      /compact-unified/i,
      /aux-/i,
      /file-reveal/i,
      /workspace-fs/i,
      /wsfs/i,
      /splitter/i,
      /context-jump/i,
      /scroll-position/i,
      /scroll-arrow/i,
      /status-pill/i,
      /pill-/i,
      /topbar/i,
      /decoupled-dock/i,
      /overview/i,
      /project-memory/i,
      /session-status/i
    ]
  },
  {
    id: 'batch-storage',
    label: 'Session Batch, Rehome & Storage Center',
    description:
      'Batch session actions, archive box, session rehome, storage center, storage stats & safe-delete reclaim',
    patterns: [
      /batch/i,
      /rehome/i,
      /archive-box/i,
      /storage/i,
      /session-health-advisor/i,
      /safe-delete/i,
      /snapshot-retention/i
    ]
  },
  {
    id: 'theme-ui',
    label: 'Theme Engine, Overlays & UI Polish',
    description:
      'Host theme palette #350, light/dark polarity, modals/popovers/lightbox, dynamic bg, motion & UI token gates',
    patterns: [
      /theme/i,
      /colors/i,
      /palette/i,
      /polarity/i,
      /ui-feedback/i,
      /ui-polish/i,
      /ui-gate/i,
      /ui-lead/i,
      /motion/i,
      /dynbg/i,
      /dynamic-bg/i,
      /lightbox/i,
      /popover/i,
      /modal/i,
      /portal/i,
      /slider/i,
      /checkbox/i,
      /glass/i,
      /contrast/i,
      /lite-mode/i,
      /overlay/i,
      /skyline-layout/i,
      /toolbar/i,
      /star-guide/i,
      /browser-hole/i,
      /titlebar/i,
      /basewindow/i,
      /hover-cards/i,
      /four-?views/i,
      /minimal-defaults/i,
      /native-typography/i,
      /appearance/i,
      /real-device-ux/i,
      /chromium-ui/i,
      /secondary-panels/i,
      /smooth-refresh/i,
      /dashboards-modals/i,
      /subpages/i,
      /fx-idle/i,
      /visual-overlap/i,
      /layout-sidebar/i,
      /topright/i
    ]
  },
  {
    id: 'settings-i18n',
    label: 'Settings, 32-Locale i18n & Config Sync',
    description:
      'Host/context settings, 32 locales, work-steps translator, config backup/sync & visibility switches',
    patterns: [
      /settings/i,
      /i18n/i,
      /lang/i,
      /locale/i,
      /translator/i,
      /work-steps/i,
      /config-sync/i,
      /config-backup/i,
      /switches/i,
      /visibility-toggles/i,
      /modules-config/i,
      /auto-status/i
    ]
  },
  {
    id: 'quota-billing',
    label: 'Quota, Ledger, SQLite & Billing',
    description:
      'Quota board/pools, SQLite ledger & cold archive, billing center, pricing, subscription & context math',
    patterns: [
      /quota/i,
      /ledger/i,
      /billing/i,
      /pricing/i,
      /subscription/i,
      /sqlite/i,
      /cachewrite/i,
      /cache-guard/i,
      /incremental/i,
      /reconciler/i,
      /collector/i,
      /data-02-07/i,
      /history-input/i,
      /history-request/i,
      /unattributed/i,
      /ctx-breakdown/i,
      /context-inspector/i,
      /breakdown-hstrip/i,
      /plan-page/i,
      /plan-dropdown/i,
      /plan-portal/i,
      /cockpit/i,
      /attribution/i
    ]
  },
  {
    id: 'reports-telemetry',
    label: 'Usage Reports, Heatmap, Insights & OTLP',
    description:
      'Usage report studio/export, activity heatmap, insights/profile charts, daily compare, metrics, OTLP & webhook',
    patterns: [
      /usage-report/i,
      /usage-chart/i,
      /usage-breakdown/i,
      /v089-usage/i,
      /heatmap/i,
      /insights/i,
      /profile/i,
      /daily-/i,
      /chart-hit/i,
      /otlp/i,
      /webhook/i,
      /metrics/i
    ]
  },
  {
    id: 'session-panel',
    label: 'Full Session Panel, Trace & Code Collapse',
    description:
      'FSP 12-cards, execution trace, timeline, Kernel X-Ray, requests table, annotations, replay, code collapse & media',
    patterns: [
      /fsp/i,
      /full-session/i,
      /full-panel/i,
      /trace/i,
      /timeline/i,
      /xray/i,
      /requests-table/i,
      /reqtable/i,
      /annotations/i,
      /replay/i,
      /code-block/i,
      /code-collapse/i,
      /media-preview/i,
      /host-media/i,
      /pdf-viewer/i,
      /session-export/i,
      /session-redaction/i,
      /export-branch/i,
      /turn-branch/i,
      /branch-export/i,
      /fork-thinking/i,
      /mixed-session/i,
      /proto-pack/i,
      /protos/i,
      /session-digest/i
    ]
  },
  {
    id: 'accounts-models',
    label: 'Accounts, Models, Speed & Swarm/MCP',
    description:
      'Account refresh pool, custom/external models, model speed compare, swarm/agent collab, subagent rollup, proxy & MCP',
    patterns: [
      /account/i,
      /model/i,
      /ext-?models/i,
      /custom-gen/i,
      /custom-sse/i,
      /custom-provider/i,
      /speed/i,
      /swarm/i,
      /agent-fleet/i,
      /collab/i,
      /subagent/i,
      /mcp/i,
      /helium/i,
      /proxy/i,
      /cloudcode/i,
      /outbound-http/i,
      /acp-discovery/i
    ]
  },
  {
    id: 'installer-update',
    label: 'Installer, ASAR, Updater & OS Compat',
    description:
      'ASAR install/restore, backup guards, deferred updates, hotreload, autostart, launcher & Windows/macOS compat',
    patterns: [
      /install/i,
      /asar/i,
      /restore/i,
      /update/i,
      /hotload/i,
      /hotreload/i,
      /unlock/i,
      /rebind/i,
      /launcher/i,
      /autostart/i,
      /macos/i,
      /mac-/i,
      /win-/i,
      /windows/i,
      /compat/i,
      /enhance/i,
      /boot-anti-hijack/i,
      /brand-and-plugin/i
    ]
  },
  {
    id: 'bridge-ide-cli',
    label: 'Live-Host, CDP, Sidecar, Rust, CLI & IDE',
    description:
      'Live-host HTTP/CDP bridge, native sidecar & Rust engine, VS Code extension/IDE bridge, CLI & skills/plugins manager',
    patterns: [
      /live-host/i,
      /livehost/i,
      /live-mount/i,
      /live-source/i,
      /cdp/i,
      /sidecar/i,
      /native/i,
      /rust/i,
      /ide-/i,
      /vscode/i,
      /cli-/i,
      /-cli-/i,
      /skills/i,
      /plugin/i,
      /integration/i,
      /main-ipc/i,
      /renderer\.test/i,
      /dashboard-gesture/i
    ]
  },
  {
    id: 'community-star',
    label: 'Community Lounge, Star & GitHub Portal',
    description:
      'Community lounge, star badge/verify, quick issue/PR portal, GitHub auth/ETag & README link gates',
    patterns: [
      /community/i,
      /lounge/i,
      /star-/i,
      /-star-/i,
      /founders-badge/i,
      /github/i,
      /issue-pr/i,
      /readme/i,
      /canonical-repo/i,
      /repo-rename/i
    ]
  },
  {
    id: 'perf',
    label: 'Performance, 120Hz, Memory & Switch FPS',
    description:
      '120Hz scroll/typing perf, zero-waste waves, long-session switch latency, idle disk/GPU & scale KPIs',
    patterns: [
      /perf/i,
      /120hz/i,
      /fps/i,
      /latency/i,
      /memory/i,
      /idle/i,
      /scale-kpi/i,
      /zero-waste/i,
      /instant-switch/i,
      /cold-start/i,
      /long-session/i,
      /fast-switch/i,
      /gpu-throttle/i,
      /webgl-loop/i,
      /single-reflow/i,
      /high-refresh/i,
      /issue516/i,
      /chat-burst/i
    ]
  },
  {
    id: 'lint-gates',
    label: 'Lint, Format, Core & Contract Gates',
    description:
      'Prettier format gate, dead-function gate, CI workflow, release manifest, core utils & audit regressions',
    patterns: [
      /check-changed-format/i,
      /lint-workflow/i,
      /check-dead-functions/i,
      /runtime-utils/i,
      /release-workflow/i,
      /contract-gate/i,
      /isolated-runner/i,
      /external-launch/i,
      /testmode-guard/i,
      /no-windows-color-emoji/i,
      /meter-core\.test/i,
      /test-aspects-runner/i,
      /audit/i,
      /gap-closure/i,
      /convergence/i,
      /followup/i,
      /rework/i,
      /closeout/i,
      /supp3-supp4/i,
      /elv98-99/i,
      /v083-fixes/i,
      /v085-fixes/i,
      /v105-fixes/i,
      /v238-three-layer/i,
      /issues-619/i,
      /pr579|pr581|pr582|pr584|pr585|pr587|pr588|pr591|pr598|pr559/i,
      /backend-atomic/i,
      /renderer-race/i,
      /main-cache-metrics/i
    ]
  }
]);

const ASPECT_MAP = new Map(ASPECT_DEFINITIONS.map((def) => [def.id, def]));

const SOURCE_PATH_ASPECT_RULES = [
  {
    re: /^lib\/(?:ls-watchdog-probe|host-guard|meter-autoguard|meter-rehydrate|session-recovery-coordinator)\.js$/i,
    aspects: ['watchdog']
  },
  { re: /^src\/renderer\/(?:ls-watchdog|session-error-recovery)\.js$/i, aspects: ['watchdog'] },
  { re: /^(?:rehydrate|autoguard)\//i, aspects: ['watchdog'] },
  {
    re: /^src\/renderer\/(?:composer-drafts|composer-glow|composer-dom-heuristics|typing-predictor|typing-prediction-fx|next-prompt|orb-positioning)\.js$/i,
    aspects: ['composer']
  },
  { re: /^lib\/meter-next-prompt\.js$/i, aspects: ['composer'] },
  {
    re: /^src\/renderer\/(?:context-menu-hub|command-palette-and-nav|sidebar-recent|sidebar-status|sidebar-quick-pin|compact-right-pane|aux-file-tabs|aux-quick-switch|status-pill|morph-indicator-toolbar)\.js$/i,
    aspects: ['sidebar-nav', 'watchdog']
  },
  {
    re: /^lib\/(?:meter-session-bookmarks|meter-session-search-index|meter-sidebar-decorations|meter-file-reveal|meter-workspace-fs)\.js$/i,
    aspects: ['sidebar-nav']
  },
  {
    re: /^lib\/(?:meter-session-batch|meter-session-storage-stats|meter-storage|meter-session-rehome|rehome-drivers|session-lifecycle-service)\.js$/i,
    aspects: ['batch-storage']
  },
  {
    re: /^src\/renderer\/(?:session-batch-manager|session-storage-ui)\.js$/i,
    aspects: ['batch-storage']
  },
  {
    re: /^src\/renderer\/(?:colors|ui-feedback|theme-tri-switch|dynamic-bg|media-lightbox|dropdown|styles\.css|template\.html)$/i,
    aspects: ['theme-ui', 'watchdog']
  },
  { re: /^scripts\/check-ui-theme-tokens\.js$/i, aspects: ['theme-ui', 'lint-gates'] },
  {
    re: /^src\/renderer\/(?:context-settings-ui|host-settings|config-backup-sync-ui|i18n|work-steps-translator)\.js$/i,
    aspects: ['settings-i18n']
  },
  { re: /^(?:src\/renderer\/locales\/|src\/i18n\/|i18n\/)/i, aspects: ['settings-i18n'] },
  {
    re: /^lib\/(?:live-i18n|meter-step-translator|meter-config-sync|modules-config)\.js$/i,
    aspects: ['settings-i18n']
  },
  {
    re: /^lib\/(?:meter-quota-ledger|meter-task-quota|meter-ledger-export|meter-ledger-filter)\.js$/i,
    aspects: ['quota-billing']
  },
  {
    re: /^src\/renderer\/(?:quota-board|quota-activity|usage-billing-center|ledger-export-controller|plan-page-redesign|dashboard-grid)\.js$/i,
    aspects: ['quota-billing']
  },
  {
    re: /^lib\/(?:meter-metrics-spec|meter-otlp-exporter|meter-webhook|meter-usage-report)\.js$/i,
    aspects: ['reports-telemetry']
  },
  {
    re: /^src\/renderer\/(?:heatmap|daily-usage-compare|insights-and-views|activity-dashboard)\.js$/i,
    aspects: ['reports-telemetry']
  },
  {
    re: /^src\/renderer\/(?:full-session-panel|execution-trace|kernel-xray|requests-table|request-replay-drawer|code-block-collapse|session-export|fsp-proto\/)/i,
    aspects: ['session-panel']
  },
  {
    re: /^lib\/(?:meter-annotations|request-replay|meter-session-export|meter-session-redaction|meter-redaction|meter-media-preview)\.js$|^lib\/attachment_scan\.py$/i,
    aspects: ['session-panel']
  },
  {
    re: /^lib\/(?:meter-accounts|custom-models|custom-generation|cloudcode-proxy|meter-proxy|meter-mcp|model-icons)\.js$/i,
    aspects: ['accounts-models']
  },
  {
    re: /^src\/renderer\/(?:sidebar-account|external-models-ui|model-speed-compare|agent-collab-hub|preset-board-upgrades)\.js$/i,
    aspects: ['accounts-models']
  },
  {
    re: /^lib\/(?:install|restore|modular-installer|native-plugin-installer|asar-engine|launcher-config|meter-enhance|meter-context-unlock|host-recovery|wsl-bridge-utils|runtime-manifest|runtime-utils)/i,
    aspects: ['installer-update']
  },
  {
    re: /^lib\/(?:live-host|local-api|ide-bridge|native-bin|meter-cli-)/i,
    aspects: ['bridge-ide-cli']
  },
  { re: /^(?:cli\.js|ide\/|sidecars\/|native\/)/i, aspects: ['bridge-ide-cli'] },
  { re: /^src\/renderer\/host-transport\.js$/i, aspects: ['bridge-ide-cli', 'watchdog'] },
  { re: /^lib\/(?:meter-community-submit|meter-star-badge)\.js$/i, aspects: ['community-star'] },
  {
    re: /^src\/renderer\/(?:community-lounge|quick-issue-pr-portal)\.js$/i,
    aspects: ['community-star']
  },
  { re: /^lib\/meter-core\.js$/i, aspects: ['lint-gates', 'quota-billing'] },
  {
    re: /^scripts\/(?:run-tests|test-aspects|check-changed-format|check-dead-functions|check-clean|check-locales|check-i18n-strict|check-release-manifest|build-renderer|build-vscode|package-release)\.js$/i,
    aspects: ['lint-gates']
  },
  { re: /^\.github\/workflows\//i, aspects: ['lint-gates'] },
  { re: /^package\.json$/i, aspects: ['lint-gates'] }
];

const HUB_SOURCE_FILES = new Set([
  'lib/meter-main.js',
  'lib/meter-collector.js',
  'src/renderer/main.js',
  'lib/meter-renderer.js'
]);

const DIFF_HINT_ASPECT_RULES = [
  {
    re: /lsWatchdog|abortStalledSubagent|subagent_startup_stalled|showBackgroundDesktopNotification|sendSystemNotificationAsync|ls_health_alert|ls-health-alert|triggerLsHotRestart|rescueHotRestart|ag-panel-rescue/i,
    aspects: ['watchdog']
  },
  {
    re: /composerDraft|PENDING_SEND_VAULT|detectProtoCompact|beginCompactingTransition|isCompactCommandOnlyUserNode|typingPredictor|nextPrompt/i,
    aspects: ['composer']
  },
  { re: /contextMenuHub|cmdk|sidebarRecent|sidebarStatus|navCapsule/i, aspects: ['sidebar-nav'] },
  { re: /sessionBatch|rehome|storageReclaim|archiveBox/i, aspects: ['batch-storage'] },
  {
    re: /showShadowDialog|showLsHealthAlertBanner|themePalette|ag-host-theme-palette-change|dynamicBg/i,
    aspects: ['theme-ui']
  },
  {
    re: /lsWatchdogDesktopNotifyMode|lsWatchdogAutoAbortStartingSubagent|context-settings-ui|i18n|locale/i,
    aspects: ['settings-i18n']
  },
  { re: /quotaLedger|billingCenter|sqlite|pricing_ledger/i, aspects: ['quota-billing'] },
  { re: /usageReport|otlp|heatmap|insights/i, aspects: ['reports-telemetry'] },
  {
    re: /fullSessionPanel|codeBlockCollapse|executionTrace|requestReplay/i,
    aspects: ['session-panel']
  },
  {
    re: /customModels|cloudcodeProxy|modelSpeed|agentCollab|meterAccounts/i,
    aspects: ['accounts-models']
  },
  { re: /asar|modular-installer|restoreBackup|hostGuard/i, aspects: ['installer-update'] },
  { re: /liveHost|sidecar|ideBridge|hostTransport|cliMonitor/i, aspects: ['bridge-ide-cli'] },
  { re: /communityLounge|starBadge|quickIssuePr/i, aspects: ['community-star'] }
];

function normalizeTestPath(rawPath) {
  return String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .trim();
}

function classifyTestFile(filePath, options = {}) {
  const norm = normalizeTestPath(filePath);
  const matched = [];
  for (const def of ASPECT_DEFINITIONS) {
    if (def.patterns.some((re) => re.test(norm))) {
      matched.push(def.id);
    }
  }
  if (matched.length === 0 && options.noFallback !== true) {
    matched.push('lint-gates');
  }
  return matched;
}

function buildAspectIndex(testFiles, serialSet = new Set()) {
  const byAspect = new Map();
  for (const def of ASPECT_DEFINITIONS) {
    byAspect.set(def.id, []);
  }
  const fileAspects = new Map();
  for (const rawFile of testFiles) {
    const file = normalizeTestPath(rawFile);
    const aspects = classifyTestFile(file);
    fileAspects.set(file, aspects);
    for (const aspect of aspects) {
      byAspect.get(aspect).push(file);
    }
  }
  const summary = ASPECT_DEFINITIONS.map((def) => {
    const files = byAspect.get(def.id) || [];
    const serialCount = files.filter((f) => serialSet.has(f)).length;
    return {
      id: def.id,
      label: def.label,
      description: def.description,
      totalCount: files.length,
      parallelCount: files.length - serialCount,
      serialCount,
      files
    };
  });
  return { byAspect, fileAspects, summary };
}

function parseAspectSpecList(rawList) {
  const out = [];
  const seen = new Set();
  for (const raw of rawList || []) {
    for (const part of String(raw || '').split(',')) {
      const id = part.trim().toLowerCase();
      if (!id) continue;
      if (!ASPECT_MAP.has(id)) {
        const valid = ASPECT_DEFINITIONS.map((d) => d.id).join(', ');
        throw new Error(`Unknown test aspect "${id}". Valid aspects: ${valid}`);
      }
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

function selectTestsByAspects(
  testFiles,
  includeAspects = [],
  excludeAspects = [],
  extraDirectFiles = []
) {
  const { byAspect } = buildAspectIndex(testFiles);
  const registered = new Set(testFiles.map(normalizeTestPath));
  const excludedSet = new Set();
  for (const ex of parseAspectSpecList(excludeAspects)) {
    for (const f of byAspect.get(ex) || []) {
      excludedSet.add(f);
    }
  }
  let pool;
  const parsedIncludes = parseAspectSpecList(includeAspects);
  if (parsedIncludes.length > 0 || (extraDirectFiles && extraDirectFiles.length > 0)) {
    const picked = new Set();
    for (const inc of parsedIncludes) {
      for (const f of byAspect.get(inc) || []) {
        picked.add(f);
      }
    }
    for (const rawDirect of extraDirectFiles || []) {
      const norm = normalizeTestPath(rawDirect);
      if (registered.has(norm)) picked.add(norm);
    }
    pool = testFiles.filter((f) => picked.has(normalizeTestPath(f)));
  } else {
    pool = testFiles.slice();
  }
  if (excludedSet.size > 0) {
    const directKeep = new Set((extraDirectFiles || []).map(normalizeTestPath));
    pool = pool.filter((f) => {
      const norm = normalizeTestPath(f);
      return directKeep.has(norm) || !excludedSet.has(norm);
    });
  }
  return pool;
}

function resolveDefaultDiffBase(cwd) {
  for (const candidate of ['origin/main', 'HEAD']) {
    try {
      execFileSync('git', ['rev-parse', '--verify', '--quiet', candidate], {
        cwd,
        stdio: 'ignore',
        windowsHide: true
      });
      return candidate;
    } catch {}
  }
  return '';
}

function collectChangedRepoFiles(cwd, explicitBase = '') {
  const rawExplicit = explicitBase ? String(explicitBase).trim() : '';
  const base = rawExplicit
    ? !rawExplicit.startsWith('-')
      ? rawExplicit
      : ''
    : resolveDefaultDiffBase(cwd);
  const files = new Set();
  if (base && !base.startsWith('-')) {
    try {
      const diffOut = execFileSync('git', ['diff', '--name-only', base, '--'], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024
      });
      for (const line of String(diffOut || '').split(/\r?\n/)) {
        const norm = normalizeTestPath(line);
        if (norm) files.add(norm);
      }
    } catch {}
  }
  try {
    const statusOut = execFileSync('git', ['status', '--porcelain', '-uall'], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024
    });
    for (const line of String(statusOut || '').split(/\r?\n/)) {
      if (!line || line.length < 4) continue;
      let raw = line.slice(3).trim();
      const arrowIdx = raw.lastIndexOf(' -> ');
      if (arrowIdx >= 0) raw = raw.slice(arrowIdx + 4).trim();
      if (raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);
      const norm = normalizeTestPath(raw);
      if (norm) files.add(norm);
    }
  } catch {}
  return { base, files: [...files].sort() };
}

function inspectHubDiffAspects(cwd, base, hubFiles) {
  const matched = new Set();
  const inspectTargets = hubFiles.filter(
    (f) =>
      f === 'lib/meter-main.js' || f === 'lib/meter-collector.js' || f === 'src/renderer/main.js'
  );
  if (inspectTargets.length === 0) return matched;
  try {
    const safeBase = base && !String(base).trim().startsWith('-') ? String(base).trim() : '';
    const args = safeBase
      ? ['diff', '-U0', safeBase, '--', ...inspectTargets]
      : ['diff', '-U0', '--', ...inspectTargets];
    const diffText = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024
    });
    for (const rule of DIFF_HINT_ASPECT_RULES) {
      if (rule.re.test(diffText)) {
        for (const a of rule.aspects) matched.add(a);
      }
    }
  } catch {}
  return matched;
}

function mapChangedFilesToSelection(changedFiles, testFiles, options = {}) {
  const registered = new Set(testFiles.map(normalizeTestPath));
  const matchedAspects = new Set();
  const directTests = new Set();
  const hubTouched = [];
  const unmappedSources = [];

  for (const rawFile of changedFiles || []) {
    const file = normalizeTestPath(rawFile);
    if (!file) continue;
    if (registered.has(file)) {
      directTests.add(file);
      continue;
    }
    if (HUB_SOURCE_FILES.has(file)) {
      hubTouched.push(file);
      continue;
    }
    let hit = false;
    for (const rule of SOURCE_PATH_ASPECT_RULES) {
      if (rule.re.test(file)) {
        for (const a of rule.aspects) matchedAspects.add(a);
        hit = true;
      }
    }
    if (!hit && !/^docs\/|^README|\.md$/i.test(file)) {
      unmappedSources.push(file);
    }
  }

  if (hubTouched.length > 0 && options.cwd) {
    const hubAspects = inspectHubDiffAspects(options.cwd, options.base || '', hubTouched);
    for (const a of hubAspects) matchedAspects.add(a);
  }

  if (
    matchedAspects.size === 0 &&
    directTests.size === 0 &&
    (hubTouched.length > 0 || unmappedSources.length > 0)
  ) {
    matchedAspects.add('lint-gates');
    matchedAspects.add('bridge-ide-cli');
  }

  const aspects = ASPECT_DEFINITIONS.map((d) => d.id).filter((id) => matchedAspects.has(id));
  const directList = [...directTests].sort();
  const selectedFiles = selectTestsByAspects(
    testFiles,
    aspects,
    options.excludeAspects || [],
    directList
  );
  return {
    aspects,
    directTests: directList,
    hubTouched,
    unmappedSources,
    selectedFiles
  };
}

function formatAspectListTable(summary) {
  const lines = ['Available test aspects (use --aspect <id[,id...]> or --changed):', ''];
  for (const item of summary) {
    const idCol = item.id.padEnd(18);
    const countCol = `${String(item.totalCount).padStart(3)} files (${item.parallelCount}p/${item.serialCount}s)`;
    lines.push(`  ${idCol} ${countCol.padEnd(22)} ${item.description}`);
  }
  return lines.join('\n');
}

function detectHostHardware() {
  const cpus = typeof os.cpus === 'function' ? os.cpus() : [];
  const cpuCount = Array.isArray(cpus) && cpus.length > 0 ? cpus.length : 4;
  const totalBytes = typeof os.totalmem === 'function' ? os.totalmem() : 8 * 1024 ** 3;
  const freeBytes = typeof os.freemem === 'function' ? os.freemem() : 4 * 1024 ** 3;
  return {
    cpuCount,
    totalMemMb: Math.round(totalBytes / (1024 * 1024)),
    freeMemMb: Math.round(freeBytes / (1024 * 1024))
  };
}

function parseWorkerMemMb(rawSpec) {
  const trimmed = String(rawSpec ?? '').trim();
  if (!trimmed) return DEFAULT_WORKER_MEM_MB;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Expected --worker-mem-mb <${MIN_WORKER_MEM_MB}..${MAX_WORKER_MEM_MB}> (or AG_TEST_WORKER_MEM_MB)`
    );
  }
  const value = Number.parseInt(trimmed, 10);
  if (value < MIN_WORKER_MEM_MB || value > MAX_WORKER_MEM_MB) {
    throw new Error(
      `Expected --worker-mem-mb <${MIN_WORKER_MEM_MB}..${MAX_WORKER_MEM_MB}> (or AG_TEST_WORKER_MEM_MB)`
    );
  }
  return value;
}

function parseBatchSize(rawSpec) {
  const trimmed = String(rawSpec ?? '').trim();
  if (!trimmed || trimmed === '0') return 0;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Expected --batch-size <0..${MAX_BATCH_SIZE}> (or AG_TEST_BATCH_SIZE)`);
  }
  const value = Number.parseInt(trimmed, 10);
  if (value < 0 || value > MAX_BATCH_SIZE) {
    throw new Error(`Expected --batch-size <0..${MAX_BATCH_SIZE}> (or AG_TEST_BATCH_SIZE)`);
  }
  return value;
}

function parseTestTimeoutMs(rawSpec) {
  const trimmed = String(rawSpec ?? '').trim();
  if (!trimmed || trimmed === '0') return 0;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Expected --test-timeout <0|${MIN_TEST_TIMEOUT_MS}..${MAX_TEST_TIMEOUT_MS}> ms (or AG_TEST_TIMEOUT_MS)`
    );
  }
  const value = Number.parseInt(trimmed, 10);
  if (value < MIN_TEST_TIMEOUT_MS || value > MAX_TEST_TIMEOUT_MS) {
    throw new Error(
      `Expected --test-timeout <0|${MIN_TEST_TIMEOUT_MS}..${MAX_TEST_TIMEOUT_MS}> ms (or AG_TEST_TIMEOUT_MS)`
    );
  }
  return value;
}

function parseBatchTimeoutSec(rawSpec) {
  const trimmed = String(rawSpec ?? '').trim();
  if (!trimmed || trimmed === '0') return 0;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Expected --batch-timeout <0|${MIN_BATCH_TIMEOUT_SEC}..${MAX_BATCH_TIMEOUT_SEC}> s (or AG_TEST_BATCH_TIMEOUT_SEC)`
    );
  }
  const value = Number.parseInt(trimmed, 10);
  if (value < MIN_BATCH_TIMEOUT_SEC || value > MAX_BATCH_TIMEOUT_SEC) {
    throw new Error(
      `Expected --batch-timeout <0|${MIN_BATCH_TIMEOUT_SEC}..${MAX_BATCH_TIMEOUT_SEC}> s (or AG_TEST_BATCH_TIMEOUT_SEC)`
    );
  }
  return value;
}

function computeHardwareConcurrencyBounds(hardware, workerMemMb) {
  const cpuCount = Math.max(1, Math.floor(Number(hardware?.cpuCount) || 1));
  const totalMemMb = Math.max(512, Math.floor(Number(hardware?.totalMemMb) || 512));
  const freeMemMb = Math.max(0, Math.floor(Number(hardware?.freeMemMb) || 0));

  const cpuBalanced =
    cpuCount <= 2 ? 1 : cpuCount <= 4 ? 2 : cpuCount <= 8 ? 3 : Math.floor(cpuCount / 4);
  const cpuFast = cpuCount <= 2 ? 1 : Math.max(2, Math.floor(cpuCount / 2));

  const totalMemBudget = Math.floor(Math.max(0, totalMemMb - 2048) / workerMemMb);
  const freeMemBudget = Math.floor(Math.max(0, freeMemMb - 1024) / workerMemMb);
  const memSafeLimit = Math.max(1, Math.min(totalMemBudget, freeMemBudget));

  const lowSpecGuard = cpuCount <= 2 || totalMemMb < 6144 || freeMemMb < 2560;
  const balanced = lowSpecGuard
    ? 1
    : Math.max(1, Math.min(AUTO_CONCURRENCY_CAP, cpuBalanced, memSafeLimit));
  const low = lowSpecGuard ? 1 : Math.max(1, Math.min(2, balanced));
  const fast = lowSpecGuard
    ? 1
    : Math.max(balanced, Math.min(FAST_CONCURRENCY_CAP, cpuFast, memSafeLimit));

  const guardReason = lowSpecGuard
    ? cpuCount <= 2
      ? 'low-cpu-guard'
      : totalMemMb < 6144
        ? 'low-total-ram-guard'
        : 'low-free-ram-guard'
    : 'cpu-and-ram-adaptive';

  return {
    hardware: { cpuCount, totalMemMb, freeMemMb },
    low,
    balanced,
    fast,
    memSafeLimit,
    lowSpecGuard,
    guardReason
  };
}

function resolveHardwareConcurrency(options = {}) {
  const workerMemMb = parseWorkerMemMb(options.workerMemMb);
  const hardware = options.hardware || detectHostHardware();
  const bounds = computeHardwareConcurrencyBounds(hardware, workerMemMb);

  const cliConcurrency = String(options.cliConcurrency ?? '')
    .trim()
    .toLowerCase();
  const cliProfile = String(options.cliProfile ?? '')
    .trim()
    .toLowerCase();
  const envConcurrency = String(options.envConcurrency ?? '')
    .trim()
    .toLowerCase();
  const envProfile = String(options.envProfile ?? '')
    .trim()
    .toLowerCase();

  let source = 'default';
  let rawSpec = '';
  if (cliConcurrency) {
    source = 'cli:--concurrency';
    rawSpec = cliConcurrency;
  } else if (cliProfile) {
    source = 'cli:--profile';
    rawSpec = cliProfile;
  } else if (envConcurrency) {
    source = 'env:AG_TEST_CONCURRENCY';
    rawSpec = envConcurrency;
  } else if (envProfile) {
    source = 'env:AG_TEST_PROFILE';
    rawSpec = envProfile;
  }

  if (!rawSpec) {
    return {
      concurrency: 1,
      mode: 'serial-default',
      profile: null,
      source,
      reason: 'default-backward-compatible-serial',
      recommendedAuto: bounds.balanced,
      workerMemMb,
      hardware: bounds.hardware,
      warning: ''
    };
  }

  if (rawSpec === 'auto' || CONCURRENCY_PROFILES.includes(rawSpec)) {
    const profile = rawSpec === 'auto' ? 'balanced' : rawSpec;
    const concurrency = bounds[profile];
    return {
      concurrency,
      mode: rawSpec === 'auto' ? 'auto' : 'profile',
      profile,
      source,
      reason: bounds.guardReason,
      recommendedAuto: bounds.balanced,
      workerMemMb,
      hardware: bounds.hardware,
      warning: ''
    };
  }

  if (/^\d+$/.test(rawSpec)) {
    const parsed = Number.parseInt(rawSpec, 10);
    if (parsed >= MIN_CONCURRENCY && parsed <= MAX_CONCURRENCY) {
      const warning =
        parsed > bounds.fast
          ? `Requested concurrency ${parsed} exceeds hardware-safe ceiling ${bounds.fast} (${bounds.hardware.cpuCount} CPUs, ${(bounds.hardware.freeMemMb / 1024).toFixed(1)} GB free / ${(bounds.hardware.totalMemMb / 1024).toFixed(1)} GB total RAM). Use --profile=low or --batch-size=40 if host responsiveness degrades.`
          : '';
      return {
        concurrency: parsed,
        mode: 'explicit',
        profile: null,
        source,
        reason: 'explicit-override',
        recommendedAuto: bounds.balanced,
        workerMemMb,
        hardware: bounds.hardware,
        warning
      };
    }
  }

  throw new Error(
    `Expected --concurrency <${MIN_CONCURRENCY}..${MAX_CONCURRENCY}|auto|low|balanced|fast> or --profile <low|balanced|fast>`
  );
}

function chunkTestFiles(files, batchSize = 0) {
  const list = Array.isArray(files) ? files : [];
  if (list.length === 0) return [];
  const size = parseBatchSize(batchSize);
  if (!size || list.length <= size) return [list.slice()];
  const chunks = [];
  for (let i = 0; i < list.length; i += size) {
    chunks.push(list.slice(i, i + size));
  }
  return chunks;
}

module.exports = {
  ASPECT_DEFINITIONS,
  CONCURRENCY_PROFILES,
  buildAspectIndex,
  chunkTestFiles,
  classifyTestFile,
  collectChangedRepoFiles,
  detectHostHardware,
  formatAspectListTable,
  mapChangedFilesToSelection,
  parseAspectSpecList,
  parseBatchSize,
  parseBatchTimeoutSec,
  parseTestTimeoutMs,
  parseWorkerMemMb,
  resolveHardwareConcurrency,
  selectTestsByAspects
};
