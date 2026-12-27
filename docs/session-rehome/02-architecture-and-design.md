# 会话项目归属迁移（Session Rehome）系统架构与详细设计文档

- **文档版本**：v1.3（已通过双轮 EGM 终审 + Stage 0 实盘消息注入与四端防回弹全链路实证）
- **设计基线**：Antigravity Desktop 2.0 Hub + Codex Desktop 26.1218 对比实证 + `antigravity-context-viewer` 现有代码库
- **套件导航**：[总览索引](./README.md) · [01 需求与边界](./01-requirements-and-boundaries.md) · **02 架构与详细设计** · [03 安全护栏与验证](./03-safety-guardrails-and-verification.md) · [04 EGM 挑战与签核](./04-egm-challenge-report.md)

---

## 1. 双端底层架构实证对比（Antigravity 2.0 vs Codex 26.1218）

| 架构维度         | Antigravity Desktop 2.0 Hub（本机实证）                                                                                                                                                                   | Codex Desktop 26.1218（本机实证）                                                                                                          | 对本架构的直接决定                                                                                                                |
| :--------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------- |
| **项目注册表**   | `~/.gemini/config/projects/<project_id>.json`（`id`, `name`, `projectResources.resources[]` 支持多目录, `permissionGrants`）                                                                              | `state_5.sqlite` (`projects` + `project_roots` 1:N) + `.codex-global-state.json` (`local-projects`)                                        | 迁移目标必须经 `ListProjects` + `ReadProject` 锚定已注册 `project_id`                                                             |
| **空项目模型**   | 保留哨兵 `project_id = "outside-of-project"`, `workspace_uris = ""`                                                                                                                                       | `projectless-thread-ids` + `thread-projectless-output-directories` 一等公民                                                                | 将 `outside-of-project → 项目 B` 作为最高频一级路径，保护 `scratch/` 不越界覆盖仓库                                               |
| **会话归属存储** | 6 处冗余固化：`conv.db -> trajectory_metadata_blob` (`f1/f7/f18/f19`) + `conversation_summaries.db` (标量列 + `raw_summary` `f9/f17` + FTS5) + `agyhub_summaries_proto.pb` + `language_server.exe` 内存态 | 三层解耦：`thread-project-assignments`（UI 归属）+ `turnEnvironmentManagement`（Turn 级 `cwd`）+ `thread-writable-roots`（独立沙箱白名单） | **严禁单点修改或纯 DOM 假移动**；必须实现单会话 DB 与 LS 摘要单写者一致，并通过 `PreToolUse` Hook 补齐 Codex 级别的旧根目录写围栏 |
| **原生迁移 RPC** | 无（`UpdateConversation` 仅支持 `annotations`；`ForkConversation` 仅支持当前工作区/新 worktree/新工作区复制）                                                                                             | 原生 `setThreadProject` + `commitPlacement` + `replaceWritableRoots`                                                                       | 采用 **4 级常青 Driver（L0 未来原生 / L1 冷原地 / L2 LS 重载队列 / L3 纯 RPC 常青洁净交接）**，兼顾当下可用与长期抗升级           |

---

## 2. 全生态数据资产零丢失全景矩阵（28 类实证清单）

经代码库全量实证，以下穷举会话关联的 **11 类宿主资产 + 17 类插件持久化/缓存资产**，明确各车道下的处置策略与零丢失保障。_(注：Lane A 适用于尚未产生有效历史步的 0-turn 存根，直接创建新会话迁入草稿/书签/标签/状态并清理空存根，不触碰任何历史内容。)_

### 2.1 Antigravity 宿主原生数据资产（11 类）

|  #  | 宿主资产位置                                                                 | 索引键                      | 原地迁移（Lane B / C2，保持 `cascade_id`）处置                                                                                                                                                                                        | 洁净交接（Lane C1，新 `cascade_id`）处置                       |
| :-: | :--------------------------------------------------------------------------- | :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------- |
|  1  | `~/.gemini/config/projects/<project_id>.json`                                | `project_id`                | **只读锚点**（绝不修改源或目标项目配置；Phase 2 新建目录走官方 `CreateProject`）                                                                                                                                                      | 同左                                                           |
|  2  | `~/.gemini/antigravity/conversations/<id>.db`                                | `cascade_id`                | **`steps`/`gen_metadata`/`trajectory_meta` 100% 不可变原位保留**；仅以 `BEGIN IMMEDIATE` 按 Probe P9 锁定的主键更新 `trajectory_metadata_blob`（`f1/f7/f18/f19`）                                                                     | 原 `.db` 完整保留；新会话由 `StartCascade` 原生创建            |
|  3  | `~/.gemini/antigravity/conversation_summaries.db` (`conversation_summaries`) | `conversation_id`           | **严禁外部直写！** 唯一通过 Binary ConnectRPC `JetboxWriteSummary`（带 CAS 重试）由 LS 原子写穿                                                                                                                                       | 原生自动维护，原会话标归档                                     |
|  4  | `~/.gemini/antigravity/conversation_summaries.db` (`conversations_fts`)      | `conversation_id`           | **严禁外部直写！** 遵循严格单写者律；宿主 FTS 接受最终一致，实时精确项目检索由插件 `session_search_index` 立即同步提供                                                                                                                | 原生自动索引                                                   |
|  5  | `~/.gemini/antigravity/conversation_summaries.db` (`conversation_parents`)   | `conversation_id`           | 保持不变（整棵传递闭包树共迁保证父子项目严格一致）                                                                                                                                                                                    | 新会话独立，不挂旧树                                           |
|  6  | `~/.gemini/antigravity/agyhub_summaries_proto.pb`                            | `cascade_id`                | **严禁外部直写！** 由 `JetboxWriteSummary` 触发 LS 原生同步刷盘                                                                                                                                                                       | 原生自动维护                                                   |
|  7  | `~/.gemini/antigravity/brain/<id>/`                                          | `cascade_id`                | **100% 原位保留**（产物、`.system_generated/logs/transcript.jsonl`、媒体全部完整可用）；若发现旧插件伪造的 `workspace.json`/`.ag_workspace_binding.json`（严格校验同时含 `migratedAt` + `previousProjectUri`），先备份进 Vault 再清理 | 原位保留，交接简报附只读路径引用                               |
|  8  | `~/.gemini/antigravity/annotations/<id>.pbtxt`                               | `cascade_id`                | **100% 原位保留**；其 `side_question_cascade_ids` 纳入传递闭包树共迁                                                                                                                                                                  | 原位保留；新会话通过 `UpdateConversation` 继承清理后的标题前缀 |
|  9  | `~/.gemini/antigravity/chapter_titles/<id>.pb`                               | `cascade_id`                | **100% 原位保留**                                                                                                                                                                                                                     | 原位保留                                                       |
| 10  | `~/.gemini/antigravity/presence/<id>.lock` & `worktrees/<id>`                | `cascade_id` / `env_id`     | `presence` 锁用作热会话辅助信号；发现活跃 `worktrees/<id>` 直接硬拦截原地迁移（切 Lane C1）                                                                                                                                           | 原位保留不破坏                                                 |
| 11  | `%APPDATA%\Antigravity\app_storage.json`                                     | `project_id` / `cascade_id` | 按 `cascade_id` 索引的布局键（`antigravity-multi-conversation-layout-v3-<id>`）自动保留；前端展开目标项目组便于立即可见                                                                                                               | 自动展开目标项目组                                             |

### 2.2 本插件（`antigravity-context-viewer`）持久化存储与缓存全景（17 类）

> **目录归属实证**：`settingsDir`（`~/.gemini/antigravity` 或 `custom_plan_v1.json` 所在目录）存放 `session_status_v1.json`、`composer_drafts_v1.json` 等；`stateDir`（`~/.gemini/antigravity-context-viewer` 或平台状态目录）存放 `session_bookmarks_v1.json`、`session_user_tags_v1.json`、`session_batch_meta_v1.json`（含 `rehomeFloorBySession`、`rehomeLinks`、`rehomeTransactions`）及 `rehome_vault/`；`autoGuardStateDir`（`resolveAutoGuardStateDir()`，Windows 默认 `%LOCALAPPDATA%/AntigravityContextMeter`）存放 `rehome_quarantine_v1.json`。
> **17 类资产中 11 类 0 写入自动保活，仅 6 处精准联动（①–⑥）**。

|  #  | 插件存储 / 内存缓存（实证路径与行号）                                                                                                                                          | 索引键                                 |           归类            | 迁移联动精准处置                                                                                                                                                                                                                                                                                                                                 |
| :-: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------- | :-----------------------: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|  1  | `pricing_ledger_v1.sqlite` (`lib/meter-storage.js:2902-2986`, 5 张表：`ledger_meta`/`calls`/`quota_boundary_snapshots`/`quota_slot_ledger`/`quota_ledger_cursors`)             | `cascade_id_lower`                     |      **0 写入保活**       | **不改表结构、不写 `rehome_overrides`**；`lib/meter-collector.js:23972-24006` 已动态优先采用 `conversationWorkspaces > conversationSummariesIndex > sessionMetaHints > calls.payload`                                                                                                                                                            |
|  2  | `pricing_ledger_v1.cold-archive.sqlite` & `pricing_ledger_v1.json` (`lib/meter-storage.js:2632`, `meter-collector.js:4611`)                                                    | `cascade_id_lower`                     |      **0 写入保活**       | 冷归档历史账本保持不可变，读时动态关联最新摘要归属                                                                                                                                                                                                                                                                                               |
|  3  | `token_usage_archive_v2.json` / `v1.json` / `daily_usage_compare_v1.json` / `account_ledgers/*.json` (`meter-collector.js:24755, 6935`)                                        | 日期/模型/`accountScopeKey`            |      **0 写入保活**       | 无单会话项目字段或读时自动覆盖，无需写入                                                                                                                                                                                                                                                                                                         |
|  4  | `db_speed_meta_cache_v1.json` & `transcript_scan_cache_v1.json` (`meter-collector.js:21750, 23102`)                                                                            | 规范化文件路径                         |      **0 写入保活**       | 不含任何项目字段，无需写入                                                                                                                                                                                                                                                                                                                       |
|  5  | `task_quota_history_v1.json` (`lib/meter-task-quota.js:1557`)                                                                                                                  | `sessionId`                            |      **0 写入保活**       | 原地迁移自动保活；洁净交接保留原记录                                                                                                                                                                                                                                                                                                             |
|  6  | `session_bookmarks_v1.json` (`lib/meter-session-bookmarks.js:13`)                                                                                                              | `cascadeId`                            |      **0 写入保活**       | 原地迁移自动保活；Lane C1 支持勾选**复制**书签到新会话（源保留）                                                                                                                                                                                                                                                                                 |
|  7  | `session_status_v1.json` + `localStorage['ag_session_status_map_v1']` (`sidebar-status.js:46`)                                                                                 | `cascadeId`                            |      **0 写入保活**       | 原地迁移自动保活；Lane C1 支持勾选**复制**状态到新会话                                                                                                                                                                                                                                                                                           |
|  8  | `session_user_tags_v1.json` (`meter-session-batch.js:39`)                                                                                                                      | `sessionId`                            |      **0 写入保活**       | 原地迁移自动保活；Lane C1 支持勾选**复制** `#tag` 到新会话                                                                                                                                                                                                                                                                                       |
|  9  | `meter-next-prompt.js` (`predictionLruCache`) & `meter-step-translator.js` (`work-steps-i18n-cache.json`)                                                                      | CloudCode `projectId` / `(lang, text)` |      **0 写入保活**       | 与桌面工作区 `project_id` 无关，无需操作                                                                                                                                                                                                                                                                                                         |
| 10  | `session_batch_backups/` & `storage_reclaim_vault/` (`meter-session-batch.js:43`, `storage-stats.js:38`)                                                                       | `txId`                                 |      **0 写入保活**       | 历史备份保留只读不变                                                                                                                                                                                                                                                                                                                             |
| 11  | `meter-config-sync.js` (`antigravity-context-viewer-backup.json`)                                                                                                              | 聚合同步配置                           |      **0 写入保活**       | 随上游元数据文件变动按既有周期同步                                                                                                                                                                                                                                                                                                               |
| 12  | **`project-memory`**（`<ws>/.agents/rules/agy-project-memory.md`、`scratch/.agy-outside-of-project/.agents/rules/...`，`meter-collector.js:3494, 3763, 32174`）                | `memoryScope` + `turn.at`              |    **① 防泄漏水位线**     | **闭环 04 C-06 / 03 T-09 & G-11**：在 `session_batch_meta_v1.json` 持久化 `rehomeFloorBySession[cidLower] = epochMs`；扩展 `captureProjectPreferences(..., cascadeId)` 并在 `L3494`/`L3764` 传入 `session.cascadeId`；当 `floorMs > 0` 时对 `!Number.isFinite(turn.at) \|\| turn.at <= 0 \|\| turn.at < floorMs` 的轮次严格 **Fail-Closed 丢弃** |
| 13  | **`composer_drafts_v1.json` + `.data/` + `composer_drafts_location_v1.json` + `localStorage['ag_composer_drafts_cache_v1']`** (`composer-drafts.js:88, 322, 5778`)             | `sessionId` / `draft:new:<proj>`       |  **② 无损 Flush + 隔离**  | **闭环 04 C-05 / 03 T-10 & G-12**：禁用丢弃编辑的 `ag:composer-drafts-will-reclaim`；新增无损 `ag:composer-drafts-flush` 落盘；Lane B/C1 及含相对路径命令或源库绝对路径的草稿自动移入只读“迁前草稿暂存条”并清空发送框                                                                                                                            |
| 14  | **`meter-collector.js` 后端内存缓存与磁盘快照**（`conversationWorkspaces`、`conversationSummariesDbCache`、`conversationDbMetaCache`、`token_history_snapshot_cache_v1.json`） | `cidLower` / 磁盘签名                  | **③ 定向失效 + WAL 修复** | 1. 修补 `loadConversationSummariesIndex` (`L19374`) 与 `computeTokenHistoryDiskStateAsync` (`L25113`) 将 `conversation_summaries.db-wal` 纳入签名；<br>2. 提交/撤销后显式删除 3 个 Map 的目标 `cidLower` 并重置 `cachedTokenHistoryDiskSig`                                                                                                      |
| 15  | **`session_storage_stats_cache_v1.json`** (`meter-session-storage-stats.js:2718, 7186`)                                                                                        | `conversationId`                       |    **④ 1 行复用失效**     | 直接调用已导出的 `invalidateStorageStatsCache(cid)`                                                                                                                                                                                                                                                                                              |
| 16  | **`session_search_index`**（纯内存倒排索引，`meter-session-search-index.js:1571-1595, 3263`）                                                                                  | `sessionId`                            |   **⑤ 权威描述符刷新**    | 刷新目标条目时**必须注入权威 `conversation_summaries.db` 描述符**（覆盖从旧 transcript 抓取的 `workspaceHint`），并重置 `lastIndexedAt`                                                                                                                                                                                                          |
| 17  | **`session_batch_meta_v1.json` + 渲染层侧栏状态**（`AGSidebarStatus` + `sidebar-recent.js:9001`）                                                                              | `sessionId`                            |  **⑥ 元数据与 UI 刷新**   | 清理目标 `workspaceMap[sid]`，追加 `rehomeTransactions`/`rehomeLinks`；前端调用 `AGSidebarStatus.invalidateHostSidebarContextCache(doc)`，并在 `sidebar-recent.js` 的 `onBatchMutated` 新增 `rehome` 分支执行 `breakOrderFreeze()` + `syncAll()`                                                                                                 |

---

## 3. 精简 3 模块分层架构与核心机制

```mermaid
flowchart TB
    subgraph UI["Renderer 前端层 (src/renderer/)"]
        U_MENU["单会话右键菜单「更改所属项目」&<br/>空项目顶部「并入项目」胶囊"]
        U_MODAL["项目选择器 (官方 ListProjects+ReadProject)<br/>+ 风险/车道预检卡片 + 迁前草稿暂存条"]
        U_UNDO["无损撤销条 (U1/U2) + 围栏解除按钮"]
    end

    subgraph IPC["前置分流传输层 (零 app.asar Preload 断链 · 无双锁冲突)"]
        T_IPC["复用 context-meter:session-batch-action / POST /session-batch-action<br/>在 meter-main.js & live-host.js 入口前置拦截 rehome_* / migrate*<br/>直接注入 lsApi + collectorLease (绕过 batch 全程粗锁)"]
    end

    subgraph Core["核心 3 文件内核 (lib/)"]
        M1["1. lib/proto-patch.js (~120 LOC)<br/>复用 meter-accounts/collector TLV 原语<br/>WireSafeProtoPatcher + 往返逐字节断言 + 双格式 URI 规范化"]
        M2["2. lib/rehome-drivers.js (~300 LOC)<br/>跨会话差分定位金丝雀 (DifferentialCanary)<br/>api.callBinary (application/proto) + VACUUM INTO / 系统 Node 兜底<br/>4 级常青 Driver: L0 Native | L1 InPlace | L2 LS-Recycle | L3 Pure-RPC"]
        M3["3. lib/meter-session-rehome.js (~420 LOC)<br/>3 车道零脑裂路由器 + 三源 BFS 闭包 + 信任单调性 & Fail-Closed 风险评估<br/>跨进程锁 + acquireCollectorPauseLease 排空 + worker_threads 异步 I/O<br/>3+2 状态机 + 双模纪元 LIFO 撤销 + 6 处精准联动"]
    end

    subgraph Guard["宿主原生 Hook 双层围栏"]
        H1["autoguard/auto_guard_hook.js (PreToolUse)<br/>读 resolveAutoGuardStateDir()/rehome_quarantine_v1.json<br/>提取文件目标与 run_command Cwd，确定性 deny 旧工作区写操作"]
        H2["rehydrate/rehydrate_after_compact.py (PreInvocation)<br/>首轮及每次 /compact 后原生 injectSteps 提醒边界 (纯 UX 辅助)"]
    end

    U_MENU --> U_MODAL --> T_IPC --> M3
    U_UNDO --> T_IPC
    M3 --> M1
    M3 --> M2
    M3 --> H1
    M3 --> H2
```

### 3.1 四级常青 Driver（`lib/rehome-drivers.js`）

- **L0 (`NativeHostRpcDriver`)**：启动探测 `language_server.exe` RPC；若未来官方发布原生 Move/Rebind RPC，自动升级接管、零私有写盘。
- **L1 (`InPlaceSqliteProtoDriver`)**：MVP 主力冷迁驱动（跨进程锁 + 暂停排空采集器 + `VACUUM INTO` + Wire-Safe TLV 行级更新 + Binary ConnectRPC `JetboxWriteSummary` + 核验）。受差分定位金丝雀守护，漂移自动熔断。
- **L2 (`ColdCloneRekeyDriver` / `QueuedLsRecycleDriver`)**：**经 Stage 0 P1-Send & P2b-Send 全链路实盘验证晋级为热会话零重启主力通道！** 对热态、低/中风险且满足信任门槛的平树会话，执行 **Spatial Cold-Clone & Atomic Re-Key（Lane B2）**：只读 `VACUUM INTO` 克隆 `.db` 为全新冷 UUID `C_new`（源 `.db` 原封不动）→ 重键 `trajectory_meta` + 补丁 `trajectory_metadata_blob`（剥离 `f19/f26`）→ 同步复制 `annotations`/`chapter_titles`、保留 `brain/<C_old>` 只读防历史断链并重绑插件书签/标签/状态/草稿 → Binary `JetboxWriteSummary(C_new)` 推送左侧栏 → 归档/清理源 `C_old` → 跳转 `/c/<C_new>`。零重启、零脑裂、100% 保留完整多轮历史；深层多级子代理热会话若需保留原 `cascade_id`，仍可通过 `QueuedLsRecycleDriver`（先停 LS 后冷写）兜底。
- **L3 (`PureRpcCleanHandoffDriver`)**：MVP 常青兜底与高风险默认驱动（仅用官方稳定 RPC，**100% 免疫私有存储重构**，永不断线）。

### 3.2 三车道零脑裂精确执行契约

1. **Lane A（0-turn / 纯草稿纠偏 — 0 磁盘修改）**：
   - **子场景 A1（未实例化 `/c/_new`，无 `cascadeId`）**：纯渲染层快捷切换——无损 Flush `draft:new:<srcProj>`，将草稿与附件搬至 `draft:new:<dstProj>` 并切换宿主新会话项目选择器（不触发后端 `rehome_commit`）。
   - **子场景 A2（已实例化 `cascadeId`）**：准入条件为 `userInputStepCount === 0 && nonSystemInitStepCount === 0 && closureIds.length === 1 && !hasWorktree && !isRemote`。流程：调用官方 `StartCascade({ source: 1, trajectoryType: 4, projectEnvConfig: { projectId }, workspaceUris })`（Stage 0 实证原生零配额建空会话）→ 将草稿（若不含 `./`/`../`/`.\` 相对路径命令及源库绝对路径，豁免 G-12 隔离直接带入活跃输入框，否则走 G-12 隔离）、书签、标签、状态**移动**至 `newSessionId` → 尝试调用 `DeleteCascadeTrajectory({ cascadeId: oldId })` + Binary `JetboxDeleteSummary`（`f1 = oldId`）；若删除失败**不回滚提交**，降级调用 `batchSetArchived([oldId], true)` 并返回 `stubCleanup: 'archived_fallback'` → 跳转 `/c/<newSessionId>`。
2. **Lane B（冷会话原地重绑 — Driver L1）**：
   - 通过差分金丝雀 + 全部硬门槛 + 锁内 TOCTOU 指纹复核 → 排空 `meter-collector` 租约 → `worker_threads` 内 `VACUUM INTO` 备份 → 落盘 `journal.json(PREPARED)` → 行级更新 `conv.db` + `quick_check` → Binary ConnectRPC `JetboxWriteSummary` → 一致性核验通过标 `COMMITTED` → 写 `rehomeFloorBySession`、`rehome_quarantine_v1.json` 及 4 类缓存失效。
   - **任一步异常或意外探测到 LS 热缓存** → 立即 SQLite 事务内行级原子还原至 `ROLLED_BACK` 并返 `ERR_REHOME_HOT_ROLLBACK`，绝不留半成品脑裂态。
3. **Lane C1（热会话 / 高风险 / Worktree / 逆向提权 — Driver L3 自动化洁净交接）**：
   - **脱敏简报生成**：复用 `lib/meter-session-export.js` 解析器生成结构化 Markdown（上限 **16 KB UTF-8**，超出附 `[truncated]` 注脚），强制正则脱敏 `.env` `KEY=VALUE`、`Bearer /sk-/ghp_/AIza/AKIA` 凭据、`-----BEGIN .* PRIVATE KEY-----` 块，并将源项目绝对路径替换为 `<former-project>/...`。
   - **草稿无竞态注入**：调用 `StartCascade({ source: 1, trajectoryType: 4, projectEnvConfig: { projectId }, workspaceUris })` 拿到 `newSessionId`（Stage 0 实证零自动发送、零扣配额）→ 后端将简报写入 `composer_drafts_v1.json`（规范更新 `version`/`updatedAt`）并在响应中返回 `handoffDraft: { scopeKey: newSessionId, text, updatedAt, truncated }` → 前端派发 `ag:composer-drafts-changed`（`{ restored: true, scopeKeys: [newSessionId] }`）后再跳转 `/c/<newSessionId>`。
   - **双向溯源、归档与复制**：在 `session_batch_meta_v1.json -> rehomeLinks` 写入双向指针（`{ [newLower]: { from, txId, lane: 'C1', at }, [srcLower]: { to, txId, lane: 'C1', at } }`，绝不篡改宿主 `annotations`）；`archiveSource: true` 调插件 `batchSetArchived(closureIds, true)`；`inheritTags`/`inheritBookmarks`/`inheritStatus` 采用**复制（Copy）**语义保留源会话原貌。

### 3.3 Wire-Safe TLV 补丁、Binary ConnectRPC 与采集器排空契约（闭环 04 C-03 / C-08，03 T-06 & G-07）

- **TLV 字节保真补丁（`lib/proto-patch.js`）**：复用 `lib/meter-accounts.js:1993-2065` 与 `lib/meter-collector.js:19751-19790` 原语，仅定向替换 `CortexTrajectoryMetadata` 的 `f1/f7/f18`（并**删除 `f19: environment_id` 与 Stage 0 P9 实证发现的 `f26: memory_snapshot`**，防止旧项目原生记忆快照泄漏）与 `CascadeTrajectorySummary` 的 `f9/f17`（同时适度微增 `f3: last_modified_time` 确保通过 LS 更新判定），其余所有字节原样透传并做往返逐字节断言。
- **双格式 URI 规范化**：`CortexTrajectoryMetadata.f7` 直接取自项目 JSON `folderUri`（如 `file:///d%3A/...`）；`workspaces`（`f1`/`f9`）内部 `CortexWorkspaceMetadata` 的 `workspaceFolderAbsoluteUri`（子字段 `f1`）/ `gitRootAbsoluteUri`（子字段 `f2`）派生自同一规范化路径（如 `file:///d:/...`），并强检两者 `fs.realpathSync` 指向同一物理目录。
- **Binary ConnectRPC 契约（`lib/local-api.js`）**：
  ```js
  callBinary(
    method,
    protoRequestBuffer,
    ({ service = 'exa.language_server_pb.LanguageServerService', timeoutMs = 20000 } = {})
  ); // => Promise<Buffer>
  ```
  发送 `Content-Type: application/proto`、`Accept: application/proto`、`Connect-Protocol-Version: 1`、`X-Codeium-Csrf-Token`；遇 HTTP 401/403 复用 `refreshLocalLsCsrfToken()` 重试 1 次；**非 2xx 响应按 JSON 解析 Connect 错误体 `{ code, message }`**（Stage 0 P10 已实证）。`JetboxWriteSummaryRequest` 锁定为 `f1 = cascade_id (string)` + `f2 = summary (CascadeTrajectorySummary bytes)`，`JetboxDeleteSummaryRequest` 锁定为 `f1 = cascade_id (string)`。由于 Stage 0 实测 LS 对 `JetboxWriteSummary`/`JetboxDeleteSummary` 存在 **~980ms 异步防抖落盘窗口**，写后落盘核验须轮询等待（间隔 150ms、超时 3000ms），并对并发标题更新实施乐观 CAS 重试（最多 2 次）。
- **观测效应禁令（Stage 0 P8 实证硬规则）**：`GetCascadeTrajectory(verbosity=0)` 会立即将冷会话加载进 LS `CascadeManager` 内存变热，因此 **`rehome_preflight` 严禁调用 `GetCascadeTrajectory`**！冷/热预判仅允许读取 `presence/<id>.lock`、`GetAllCascadeTrajectories` 与本地 `.db-wal` 状态。
- **`meter-collector` 暂停与排空租约（`lib/meter-collector.js`）**：
  ```js
  acquireCollectorPauseLease(cascadeIds, ({ ttlMs = 30000, drainTimeoutMs = 5000 } = {}));
  // => Promise<{ release() }>
  ```
  立即将 `cascadeIds` 加入带 `ttlMs` 过期的 `pausedCascadeLeases`（阻断新轮询与 `?immutable=1` 打开），并 **await 已在途触及目标 ID 的采集 Promise 排空**；超时未排空立即抛 `ERR_REHOME_LOCK_BUSY`，`finally` 中调用 `release()`。

### 3.4 `3+2` 状态机、行级回滚、双模 LIFO 撤销与精确 Schema（闭环 04 C-01 / C-04 / C-14，03 T-04 / T-05 / T-12）

状态机由 **3 个常规态 + 2 个异常补偿/对账态**构成：

```text
PREPARED (锁内 TOCTOU 复核通过；VACUUM INTO 备份及原始 metadata/summary 字节已落盘)
  ├─(全树 DB 行级写入 + Binary JetboxWriteSummary + 核验通过)───────────> COMMITTED
  ├─(失败或探测热缓存 → SQLite 事务内行级还原 + 重推原摘要)────────────> ROLLED_BACK
  │   └─(回滚时 LS 断联无法重推原摘要)─────────────────────────────────> ROLLBACK_PENDING_SUMMARY_SYNC
  └─(启动恢复见遗留 PREPARED 且 maxStepIdx 增长或 Canary 漂移)─────────> NEEDS_MANUAL_RECONCILE
```

- **行级原子回滚（解决 03 T-04 / 04 C-04 WAL 撕裂与 Windows 句柄锁）**：使用 `BEGIN IMMEDIATE` → 按 Probe P9 锁定的主键更新恢复 `trajectory_metadata_blob` 原始精确字节 → `PRAGMA wal_checkpoint(TRUNCATE)` → `COMMIT` → `PRAGMA quick_check`。`VACUUM INTO` 整库快照仅作极端文件级损坏的灾难冷备。
- **双模纪元 LIFO 撤销（解决 03 T-05 / 04 C-01 覆写丢新消息）**：
  - **LIFO 与幂等**：仅当 `txId` 为闭包树内全部 `cascadeId` 的最新未撤销 `COMMITTED` 事务时允许撤销（否则返 `ERR_REHOME_UNDO_NOT_LATEST`）；重复撤销返 `ERR_REHOME_ALREADY_UNDONE`。
  - **分车道语义**：Lane A `undoAvailable: false`；Lane C1 仅轻取消归档源会话（并可选归档仍为 0 步的空新会话，返 `ERR_REHOME_UNDO_UNSUPPORTED_LANE` 若尝试整库还原）；Lane B 视当前 `conv.db` 是否漂移自动走 **`U1_PRISTINE`**（0 新轮次：行级还原原字节 + 重推原摘要 + 删除 `rehome_quarantine_v1.json` 项）或 **`U2_COMPENSATING`**（已增新轮次：先重跑目标存在性、IDLE、冷态与信任单调性检查，通过后执行前向补偿迁移保留全部新 `steps`，互换 `rehome_quarantine_v1.json` 新旧根并刷新 `rehomeFloorBySession`）。
- **核心持久化文件 Schema（冻结）**：
  1. **`<batchStateDir>/rehome_vault/<txId>/journal.json`**：
     ```json
     {
       "version": 1,
       "txId": "rh_<epochMs>_<rand6>",
       "state": "PREPARED|COMMITTED|ROLLED_BACK|ROLLBACK_PENDING_SUMMARY_SYNC|NEEDS_MANUAL_RECONCILE",
       "lane": "A|B|C1|C2",
       "rootCascadeId": "<uuid>",
       "closureIds": ["<uuid>"],
       "sourceProjectId": "<id|outside-of-project>",
       "targetProjectId": "<id|outside-of-project>",
       "targetWorkspaceUris": ["file:///..."],
       "hostAppVersion": "<ver>",
       "lsBinarySha256": "<hex>",
       "createdAt": "ISO-8601",
       "updatedAt": "ISO-8601",
       "undoneByTxId": null,
       "items": [
         {
           "cascadeId": "<uuid>",
           "dbPath": "<absPath>",
           "metadataRows": [{ "pk": "main", "preBlobHex": "<hex>" }],
           "preRawSummaryHex": "<hex>",
           "backupFile": "<cidLower>.vacuum.sqlite",
           "backupSha256": "<hex>",
           "postCommit": { "maxStepIdx": 0, "stepCount": 0, "metadataBlobSha256": "<hex>" }
         }
       ]
     }
     ```
  2. **`<autoGuardStateDir>/rehome_quarantine_v1.json`**（路径统一由 `resolveAutoGuardStateDir()` 解析）：
     ```json
     {
       "version": 1,
       "entries": {
         "<cascadeIdLower>": {
           "txId": "rh_...",
           "formerWorkspaceRoots": ["<canonicalRealPath>"],
           "activeWorkspaceRoots": ["<canonicalRealPath>"],
           "createdAt": "ISO-8601",
           "liftedAt": null,
           "liftedReason": null
         }
       }
     }
     ```
     `autoguard/auto_guard_hook.js` 扩展 `extractToolTarget` 提取 `run_command` 的 `Cwd`/`cwd`/`workingDirectory` 与删改工具路径，优先级高于 `allowRules`/`workspace_file` 自动放行；提供 `rehome_quarantine_lift` 供用户显式解除围栏（写入 `liftedAt`）；若 Stage 0 Probe P13 发现 `PreToolUse` stdin 不携带会话 ID，则置 `hookSessionScoped: false`，禁止全局误拦截并默认引导跨库迁移走 Lane C1。

---

## 4. 全链路传输、前置分流与错误码契约（闭环 04 C-11 / C-14，03 T-11 & G-13）

为免重打静态 `app.asar` preload，全部 Rehome 动作多路复用现有已暴露的 `context-meter:session-batch-action` / `POST /session-batch-action`，同步覆盖 **5 层代码注册点**，并在入口处**前置分流绕过 `dispatchSessionBatchAction` 全程粗锁**（解决双锁死锁与缺 `lsApi` 问题）：

1. **`lib/live-host.js`**：复用 `ALLOWED_ROUTES` / `MUTATING_ROUTES` 中的 `POST /session-batch-action`，对 `rehome_*` 与旧 `migrate*` 动作前置拦截，强验 `Origin` / `Sec-Fetch-Site` / CSRF Header 后直接分发至 `lib/meter-session-rehome.js`；
2. **`lib/meter-main.js`**：在 `ipcMain.handle('context-meter:session-batch-action', ...)` 内前置拦截 `action.startsWith('rehome_')` 及旧 `migrate`/`migrate_project`/`batch_migrate`，注入 `{ lsApi, collectorLease, stateDir, settingsDir, autoGuardStateDir }` 直调 `lib/meter-session-rehome.js`；锁序严格锁定为 `acquireVaultOperationLock` → 仅毫秒级写 `session_batch_meta_v1.json` 时短拿 `withBatchStateLock`（`rehome_status` 与 `rehome_preflight` 零写锁）；Phase 2 选本地目录仅允许经主进程原生 `dialog.showOpenDialog`；
3. **`lib/modular-installer.js`**：静态 preload 已暴露 `contextMeterAPI.sessionBatchAction`，零改动兼容所有热更新客户端；
4. **`src/renderer/host-transport.js`**：沿用既有 `/session-batch-action` 传输能力映射，无需新增未暴露的 IPC 通道；
5. **`lib/ide-bridge.js`**：对嵌入式 IDE 面板收到 `rehome_*` 动作显式返回 `ERR_DESKTOP_HUB_ONLY`。

### 4.1 动作契约表（挂于 `POST /session-batch-action`）

| `action`                 | 请求核心字段                                                                                       | 响应核心字段                                                                                                                                                                                           |
| :----------------------- | :------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rehome_status`          | `{}`                                                                                               | `{ ok, capabilities: { L0, L1, L2, L3 }, canaryVerdict, hookSessionScoped, activeHookFence, recentTransactions[] }`                                                                                    |
| `rehome_preflight`       | `{ sessionId, targetProjectId }`                                                                   | `{ ok, confirmToken, expiresAt, targetProject, closureTree[], riskReport, trustCheck, warmthHint, recommendedLane: 'A'\|'B'\|'C1'\|'C2', blockedCode? }`                                               |
| `rehome_commit`          | `{ confirmToken, lane, options: { inheritTags, inheritBookmarks, inheritStatus, archiveSource } }` | `{ ok, txId, state: 'COMMITTED'\|'ROLLED_BACK'\|'ROLLBACK_PENDING_SUMMARY_SYNC', laneUsed, migratedIds[], newSessionId?, handoffDraft?, stubCleanup?, draftQuarantined, verifyReport, undoAvailable }` |
| `rehome_undo`            | `{ txId }`                                                                                         | `{ ok, undoMode: 'U1_PRISTINE'\|'U2_COMPENSATING'\|'C1_UNARCHIVE', restoredIds[], preservedNewTurns, verifyReport }`                                                                                   |
| `rehome_quarantine_lift` | `{ sessionId, reason? }`                                                                           | `{ ok, sessionId, liftedAt }`                                                                                                                                                                          |

### 4.2 冻结错误码枚举（`ERR_REHOME_*`）

- 环境与宿主类：`ERR_DESKTOP_HUB_ONLY`、`ERR_HOST_SCHEMA_DRIFT`、`ERR_SQLITE_BACKUP_UNAVAILABLE`
- 预检拦截类：`ERR_REHOME_SAME_PROJECT`、`ERR_REHOME_TARGET_NOT_FOUND`、`ERR_REHOME_TARGET_NO_LOCAL_FOLDER`、`ERR_REHOME_UNSUPPORTED_ENV`、`ERR_REHOME_TRUST_ESCALATION`、`ERR_REHOME_NOT_IDLE`、`ERR_REHOME_SUBAGENT_ROOT_REQUIRED`
- 事务与并发类：`ERR_REHOME_TOKEN_EXPIRED`、`ERR_REHOME_STATE_DRIFT`、`ERR_REHOME_DISK_SPACE_LOW`、`ERR_REHOME_LOCK_BUSY`、`ERR_REHOME_HOT_ROLLBACK`、`ERR_REHOME_NEEDS_MANUAL_RECONCILE`
- 撤销约束类：`ERR_REHOME_UNDO_NOT_LATEST`、`ERR_REHOME_ALREADY_UNDONE`、`ERR_REHOME_UNDO_UNSUPPORTED_LANE`
