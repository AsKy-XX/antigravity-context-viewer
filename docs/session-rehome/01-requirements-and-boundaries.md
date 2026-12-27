# 会话项目归属迁移（Session Rehome）需求文档与功能边界

- **文档版本**：v1.1（已通过 Round 1 & Round 2 EGM 终审签核）
- **适用产品**：`antigravity-context-viewer`（适配 Antigravity Desktop 2.0 Hub）
- **运行环境基线**：Node.js `>=22.4.0`（零 `npm install`，仅用 Node.js built-ins；支持 Electron 主进程无 `node:sqlite` 时自动探测系统 `node` 兜底）
- **套件导航**：[总览索引](./README.md) · **01 需求与边界** · [02 架构与详细设计](./02-architecture-and-design.md) · [03 安全护栏与验证](./03-safety-guardrails-and-verification.md) · [04 EGM 挑战与签核](./04-egm-challenge-report.md)

---

## 1. 背景、痛点与现状实证诊断

### 1.1 Antigravity 原生痛点

Antigravity Desktop 2.0 Hub 在创建会话（`StartCascade`）时即将 `project_id` 与 `workspace_uris` 冗余固化在单会话库、全局摘要库、二进制快照与语言服务器内存中，且 1135 个官方服务端 RPC 中没有任何原生修改会话所属项目的接口（`/jetski.product.v1.ConversationService/UpdateConversation` 仅支持修改 `annotations`）。用户长期面临两大核心痛点：

1. **首轮选错无法纠偏**：新建会话不慎选错项目后，即便只发了 0–2 轮消息，也无法将已有会话改归到正确项目。
2. **空项目会话无法并入项目**：在 `outside-of-project` 下讨论成形的任务与上下文无法直接归入既有项目或新建项目统一管理，造成左侧栏碎片化与续聊路径割裂。

### 1.2 现有插件能力的实证缺口与定位重构

对本仓库现有源码的实证审计确认：

- **现有“跨项目迁移”（`lib/meter-session-batch.js:4452`, `batchMigrateSessionsProject`）**：仅往插件私有账本 `session_batch_meta_v1.json` 的 `workspaceMap` 写记录，并向 `brain/<id>/` 下匹配 `WORKSPACE_META_CANDIDATES`（`workspace.json` / `metadata.json` / `session_meta.json` / `.ag_workspace_binding.json`）的文件写入宿主完全不读取的 JSON。前端 `src/renderer/session-batch-manager.js:3349-3422` 与 `src/renderer/sidebar-recent.js:9001-9034` 对 `migrate` 事件未执行任何宿主同步或侧栏刷新。它仅影响导出文本和交接简报里的“工作区”文字。
- **现有“交接简报 / 导出”**：本质是**复制并新开会话（Copy & Spawn）**，适用于历史已深度耦合旧代码库时的主动切段，与本需求要实现的**会话归属变更（Session Rehome）**构成互补的两档安全通道。
- **可复用资产**：仓库已具备 `lib/meter-accounts.js` 的 Protobuf varint/TLV 原语与 `resolveSystemNodeBinary` 兜底、`lib/local-api.js` 的 ConnectRPC 客户端、`lib/meter-enhance.js` 的跨平台 LS 重启器（`restartLanguageServersAsync`）、`lib/meter-session-storage-stats.js` 的 PID 校验跨进程锁（`acquireVaultOperationLock`）与 `invalidateStorageStatsCache`、`lib/meter-session-batch.js` 的确认令牌与 SHA-256 校验工具，以及 `autoguard/auto_guard_hook.js`（`PreToolUse`）与 `rehydrate/rehydrate_after_compact.py`（`PreInvocation`）两条宿主原生 Hook 通道。

---

## 2. 产品目标与不可妥协的红线（Hard Invariants）

### 2.1 四大一级目标

1. **真迁移（左侧栏 UI + 工作路径 + 权限沙箱三位一体）**：迁移完成后，左侧栏项目分组由 Antigravity 原生摘要流实时驱动归位，续聊时的 `Active Workspaces`、命令工作目录与文件边界严格切换至目标项目。
2. **全量资产零丢失（Zero Data & Plugin Asset Loss）**：严禁出现“UI 迁移了但会话历史、产物或插件数据丢失/错乱”。原地迁移保持 `cascade_id` 不变，宿主 11 类资产与插件 17 类存储/缓存全部完整保活并准确联动；洁净交接通道保留并归档原会话全部资产，提供可选元数据复制与双向溯源。
3. **零脑裂、零破坏、永远可逆**：绝不在热语言服务器（LS）下留下磁盘与内存分裂的半迁移状态；任意故障自动行级回滚；提交后撤销（Undo）绝不覆写销毁迁移后新增的用户对话。
4. **防越界、防串台、防泄漏**：通过“信任单调性门槛 + `PreToolUse` 旧目录硬围栏 + `project-memory` 水位线隔离 + 活草稿防引爆隔离 + Fail-Closed 风险评估”构建五重纵深防御，不依赖脆弱的 DOM 遮罩或口头 Prompt 承诺。

### 2.2 六条不可妥协红线

1. **绝不纯 DOM 欺骗移动**：左侧栏渲染唯一事实源是 `language_server.exe` 权威推送的 `project_id`。
2. **绝不外部直写 `conversation_summaries.db` 与 `agyhub_summaries_proto.pb`**：`language_server.exe`（经 Binary ConnectRPC `JetboxWriteSummary`）是全局摘要库与二进制快照的**唯一写者**。
3. **绝不丢失未知 Protobuf 字段**：全链路采用 Wire-Safe TLV 字节保真补丁 + `Content-Type: application/proto` 二进制 RPC 透传，禁止任何经 ProtoJSON 转码抹除未知字段的路径。
4. **绝不强杀 Antigravity 主窗口进程**：严禁杀掉 Electron 主进程；仅允许在用户显式确认下通过经过祖先保护的 `restartLanguageServersAsync({ includeCli: false })` 平滑重载 LS。
5. **绝不留存热会话脑裂态**：绝不允许“磁盘已改项目 B、LS 内存仍是项目 A 且放任用户继续发消息”的状态存在；未冷态则走原生 0-turn 重生、原生洁净交接或“先停 LS 后冷写”队列。
6. **绝不盲写未知宿主版本**：写入类驱动（L1/L2）受**跨会话差分定位金丝雀**守护，检测到宿主新增持久化位置或 Schema 漂移时自动只读熔断，而纯官方 RPC 洁净交接驱动（L3）始终常青可用。

---

## 3. 核心用户场景与分期路线（MVP vs Phase 2）

| 编号      | 场景名称                                              | 触发条件                                                                                        | 目标归属与行为                                                                                                                                                                                               | 路由车道                                                                  |     交付分期      |
| :-------- | :---------------------------------------------------- | :---------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------ | :---------------: |
| **US-01** | **空项目并入既有项目**                                | `outside-of-project` 会话聊出方案，点顶部引导条或右键选择“并入项目 → 项目 B”                    | 会话（含闭包子会话）迁入项目 B；左侧栏实时归入项目 B；续聊激活项目 B 全部 `folderUri`；历史、`brain/` 产物、插件资产 100% 保留                                                                               | 0-turn 走 Lane A；冷会话走 Lane B；热会话走 Lane C1（或 Phase 2 Lane C2） | **Phase 1 (MVP)** |
| **US-02** | **错选项目首轮极速纠偏**                              | 新建会话 0 轮（未实例化 `/c/_new` 或已实例化 0 用户步）发现选错项目 A                           | 子场景 A1 纯前端转移 `draft:new:<proj>` 并切项目；子场景 A2 调官方 `StartCascade(targetProject)` 建原生会话、移入草稿/书签/标签/状态并清理空存根；0 磁盘修改、0 重启                                         | **Lane A**（原生重生）                                                    | **Phase 1 (MVP)** |
| **US-03** | **错选项目已发消息纠偏**                              | 已发 1–N 轮消息，发现选错项目 A，需切往项目 B                                                   | 若会话为冷态且通过信任与风险门槛，执行 Lane B 原地重绑；若为热态，MVP 默认一键引导 **Lane C1 原生洁净交接**（0 毁库、0 重启），Phase 2 额外提供 **Lane C2 先停 LS 后冷迁**                                   | Lane B / Lane C1 (MVP) / Lane C2 (Phase 2)                                | **Phase 1 (MVP)** |
| **US-04** | **项目间安全迁移（含中/高污染、Worktree、逆向提权）** | 项目 A 深度耦合代码、含活跃 Worktree、含敏感凭据/图片附件、或从低信任项目迁往高信任自动执行项目 | 预检自动识别高风险或违反信任单调性，拦截不安全的原地写入，一键引导 **Lane C1 自动化洁净交接**（16 KB 脱敏摘要预填新会话草稿箱 + `StartCascade` 原生建会话 + 归档源会话 + 双向溯源 + 可选复制标签/书签/状态） | **Lane C1**（Driver L3 常青纯 RPC）                                       | **Phase 1 (MVP)** |
| **US-05** | **逆向移出至无项目**                                  | 将误建在某项目内的通用闲聊移回 `outside-of-project`                                             | 清除 `workspaces`/`workspace_uris`/`environment_id`，将 `project_id` 置为 Stage 0 Probe P9 实证确认的空项目线编码                                                                                            | Lane B（原地逆向重绑）                                                    | **Phase 1 (MVP)** |
| **US-06** | **无损双模撤销（Undo）**                              | 迁移后反悔需退回原项目（遵循单会话 LIFO 规则）                                                  | **未产生新轮次（U1）**：SQLite 事务内行级还原原 metadata 字节并推回原摘要；**已产生新轮次（U2）**：自动反转为前向补偿迁移，100% 保留新对话并迁回原项目                                                       | 纪元守卫撤销引擎                                                          | **Phase 1 (MVP)** |
| **US-07** | **内联新建本地项目并迁入**                            | 目标目录尚未注册为 Antigravity 项目                                                             | 经 Electron 主进程原生 `dialog.showOpenDialog` 选目录（绝不接受 HTTP 裸路径）→ 调用官方 `CreateProject` 注册 → 执行迁入                                                                                      | Project Registry 扩展                                                     |    **Phase 2**    |
| **US-08** | **热会话原地重挂载队列 & 批量整理**                   | (a) 热会话用户坚持保留原 `cascade_id` 原地迁移；(b) 多选动作坞批量整理多个历史冷会话            | (a) 写入待执行队列 → 经用户确认调用 `restartLanguageServersAsync` 停稳 LS → 冷态执行 Lane B；(b) 单事务串行闭环迁移多个冷根会话                                                                              | Lane C2 / 批量事务                                                        |    **Phase 2**    |

---

## 4. 功能性需求（Functional Requirements）

### FR-1：目标项目合法性解析与边界校验

- **FR-1.1**：通过官方 `ListProjects` → `ReadProject({ id })`（与 `~/.gemini/config/projects/*.json` 交叉校验）获取合法注册项目清单；禁止直接接受用户手敲的未注册裸路径。
- **FR-1.2**：支持单项目绑定多目录（`projectResources.resources[]` 中的 `folderUri` 与 `gitFolder.folderUri`），自动探测各目录 `.git` 元数据（`gitRoot`、`originUrl`、`HEAD` 分支）以还原原生 `CortexWorkspaceMetadata`。
- **FR-1.3**：复用 `lib/meter-collector.js:32158-32172` 逻辑识别 `project.backendType` 为远程/云端/SSH 的项目并禁止原地写入。
- **FR-1.4 同项目与空目录项目校验**：
  - 当 `targetProjectId === currentProjectId`（含 `outside-of-project → outside-of-project`）时，预检立即返回 `ERR_REHOME_SAME_PROJECT`；
  - 当目标非 `outside-of-project` 且 `ReadProject` 返回 0 个有效本地 `folderUri`（如 `swarm_board` / `pilot_board` 虚拟项目）时，MVP 拦截 Lane B 并返回 `ERR_REHOME_TARGET_NO_LOCAL_FOLDER`（仅在 Stage 0 Probe P14 证实 `StartCascade(project_id)` 支持时开放 Lane C1）。

### FR-2：预检、传递闭包计算与确定性风险闸门

- **FR-2.1 传递闭包收集**：禁止单独迁移 `nesting_depth > 0` 的子代理会话（孤儿且父会话已删除的情况需显式标记并走独立确认或 Lane C1）。迁移根会话时，对 **`conversation_parents`、`annotations/<id>.pbtxt -> side_question_cascade_ids`、`conversations/<child>.db -> trajectory_metadata_blob(f5/f6)`** 三源做带环路防护的 BFS 传递闭包，确保孙代理与侧边问答子代理无一遗漏。
- **FR-2.2 静态停机栅栏（Quiesce Gate）**：闭包树内全部会话须处于 `CASCADE_RUN_STATUS_IDLE` 且 `has_active_children === false`。若目标会话当前打开在视图中，先派发无损 `ag:composer-drafts-flush` 落盘草稿，再通过 `router.navigate({ to: '/c/_new' })` 导航离开。
- **FR-2.3 信任单调性检查**：比对源项目与目标项目的 `GetProjectTrustStatus` 及项目 JSON 的 `permissionGrants`（若 Probe P14 显示无 `GetProjectTrustStatus`，则严格基于项目 JSON 字段并对未知值 Fail-Closed）；凡从**低信任源（或含不可信外部输入的 `outside-of-project`）迁入高信任/自动授权目标项目**，硬阻断原地重绑（`ERR_REHOME_TRUST_ESCALATION`）并强制切入 Lane C1 脱敏洁净交接。
- **FR-2.4 确定性结构化风险评估（Fail-Closed）**：
  - 硬阻断条件（直接禁原地、引导 Lane C1）：非空 `environment_id`、本地存在 `worktrees/<id>`、属于远程代理或 `app_data_dir !== 'antigravity'`、违反信任单调性。
  - 结构化风险信号：历史 `steps` 命中旧项目根路径次数、文件修改工具步数、明确凭据文件模式（`.env` / `*.pem` / `*.key` / `id_rsa` / `credentials.json`）、非空 `brain/<id>/.user_uploaded` / `.tempmediaStorage` 附件、`gen_metadata` 中跨项目 `<RULE[...]>` 记录。
  - **Fail-Closed 铁律**：若预检扫描超过时间/字节预算（默认 800ms / 20MB），**强制归类为 High Risk**，绝不降级放行。
- **FR-2.5 防 TOCTOU 绑定令牌**：预检返回的 `confirmToken` 绑定 **60s TTL + 单次 Nonce + 预状态指纹**（`dbSize`、`dbMtimeMs`、`maxStepIdx`、`summaryHash`、`targetProjectJsonHash`），提交阶段在跨进程锁内二次核验，任意漂移立即返回 `ERR_REHOME_STATE_DRIFT`。

### FR-3：零脑裂提交、行级还原与双模撤销

- **FR-3.1 跨进程锁与采集器暂停租约**：提交前获取跨进程 OS 锁（`acquireVaultOperationLock`），并调用 `acquireCollectorPauseLease(closureIds)` **排空已在途采集 Promise**、阻止后台轮询 `GetCascadeTrajectory` 与 `?immutable=1` 读库（超时返 `ERR_REHOME_LOCK_BUSY`）。
- **FR-3.2 事务安全快照与日志**：在 `worker_threads` 中通过 SQLite **`VACUUM INTO`** 生成单文件 WAL 折叠快照（Electron 无 `node:sqlite` 时回退 `resolveSystemNodeBinary` 系统 `node` 子进程），并在 `<batchStateDir>/rehome_vault/<txId>/journal.json` 记录 `preMetadataBlobHex`、`preRawSummaryHex` 与 `postCommit` 水位线（`maxStepIdx`、`stepCount`、`metadataBlobSha256`）。
- **FR-3.3 Wire-Safe 补丁与 Binary ConnectRPC 提交**：
  - 使用 `BEGIN IMMEDIATE` + `PRAGMA busy_timeout = 5000` 按 Probe P9 锁定的主键参数化更新 `conversations/<id>.db -> trajectory_metadata_blob`，随后执行 `PRAGMA wal_checkpoint(PASSIVE)` 与 `PRAGMA quick_check`；
  - 通过 `lib/local-api.js` 的 `api.callBinary`（`Content-Type: application/proto`）调用 `JetboxWriteSummary`（带乐观 CAS 重试），由 `language_server.exe` 原子写穿 `conversation_summaries.db`、`agyhub_summaries_proto.pb` 并实时推送左侧栏 UI。
- **FR-3.4 写后一致性核验与行级回滚**：核验 `conv.db`、`conversation_summaries.db`、`GetAllCascadeTrajectories` 与 LS 运行态一致；若发现异常或意外命中热缓存，立即执行 **SQLite 事务内行级原子还原**（仅恢复 `trajectory_metadata_blob` 原字节 + `wal_checkpoint(TRUNCATE)`）并重推原摘要，返 `ERR_REHOME_HOT_ROLLBACK`。
- **FR-3.5 双模纪元守卫撤销**：详见 [04-egm-challenge-report.md](./04-egm-challenge-report.md) §2 ADR-02 与 [02-architecture-and-design.md](./02-architecture-and-design.md) §3.4，严格执行单会话 LIFO 规则与 `U2` 安全重校验。

### FR-4：全生态资产保活与防污染联动

- **FR-4.1 宿主 11 类资产零丢失**：原地迁移保持 `cascade_id` 不变，绝不修改/删除 `steps`、`brain/<id>/`、`annotations/<id>.pbtxt`、`chapter_titles/<id>.pb`；若存在旧版插件伪造的绑定文件（`workspace.json` / `.ag_workspace_binding.json`，且严格校验同时包含 `migratedAt` 与 `previousProjectUri` 插件特征键），先备份进 Vault 再清理，绝不误删非插件的 `metadata.json`/`session_meta.json`。
- **FR-4.2 插件 17 类存储精准联动**：
  - 写入会话级 `rehomeFloorBySession[cidLower]`（存 `session_batch_meta_v1.json`），**强制阻断 `captureProjectPreferences` 将迁前或缺失时间戳的历史轮次写入新项目 `.agents/rules/agy-project-memory.md`**；
  - 写入 `rehome_quarantine_v1.json`（位于 `resolveAutoGuardStateDir()`），激活 `PreToolUse` 旧目录写拦截围栏（含 `Cwd` 解析、Monorepo 最深前缀优先及 `rehome_quarantine_lift` 解除出口）；
  - 隔离活草稿箱中的旧项目草稿至只读“迁前草稿暂存条”（清空发送框，Lane A 纯文本草稿除外）；
  - 定向失效/刷新剩余 4 类后端缓存、索引与元数据（`meter-collector` 3 个内存 Map 与 `token_history_snapshot_cache_v1.json` 并修补 `conversationSummariesDbCache` 及 `computeTokenHistoryDiskStateAsync` 漏算 `-wal` 签名；调用 `invalidateStorageStatsCache` 失效 `session_storage_stats_cache_v1.json`；以权威摘要描述符刷新 `session_search_index`；清理 `session_batch_meta_v1.json` 旧 `workspaceMap` 并追加 `rehomeTransactions`），同步触发 `AGSidebarStatus.invalidateHostSidebarContextCache` 与 `sidebar-recent.js` 刷新。

---

## 5. 非功能性需求（Non-Functional Requirements）

| 指标             | 目标约束                                                                                                        | 保障机制                                                                                                                                                              |
| :--------------- | :-------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **数据完整性**   | 0 字节历史 `steps` 丢失、0 个未知 Protobuf 字段丢失、0 个 `brain/` 产物丢失、`PRAGMA integrity_check` 100% 通过 | 不可变 `steps` + Wire-Safe TLV + Binary ConnectRPC + 行级原子回滚 + 28 类资产自动化断言                                                                               |
| **响应与不卡顿** | 磁盘备份、校验与风险扫描不阻塞 Electron 主线程/渲染帧率；单条冷会话迁移（DB < 20MB）目标 `< 1.2s`               | `worker_threads` 卸载同步 SQLite I/O；差分金丝雀按 `(hostAppVersion, lsBinarySha256)` 缓存                                                                            |
| **磁盘空间安全** | 绝不因反复迁移备份撑爆用户磁盘                                                                                  | 写前 `fs.statfs` 校验剩余空间 `>= 3×estimatedBackupBytes + 512MB`；Vault 实行 500MB / 7 天 LRU 清理，且在会话产生新轮次后自动淘汰过期整库快照（保留轻量元数据行字节） |
| **跨平台兼容**   | 覆盖 Windows（双 URI 编码、共享句柄、8.3/Junction 路径）、macOS、Linux、WSL 路径隔离                            | `lib/meter-storage.js` 瞬态重试 + 行级 SQL 还原规避 Windows `EBUSY` + 规范化 realpath 校验                                                                            |
| **长期抗升级性** | Antigravity 宿主大改私有存储时 0 数据损坏、核心能力不断线                                                       | 4 级常青 Driver（L0 未来原生 / L1 冷原地 / L2 LS 队列 / L3 纯 RPC 常青洁净交接）+ 跨会话差分金丝雀只读熔断                                                            |

---

## 6. 功能边界（Scope & Strict Non-Goals）

### 6.1 纳入范围（In-Scope）

- 本地 Antigravity Desktop 2.0 Hub 管理的本地项目会话（`app_data_dir === 'antigravity'`）间重绑，以及 `outside-of-project` 与本地项目间双向变更。
- 整棵传递闭包树（父会话 + 各级子代理 + 递归侧边问答）原子共迁。
- 自动化洁净交接（Lane C1 / Driver L3，纯官方 RPC，不自动燃烧模型配额）与旧版交接简报统一整合。
- 废除现有 `lib/meter-session-batch.js` 往 `brain/<id>/workspace.json` 写伪绑定的旧行为，保留其兼容路由入口并前置分流转发至新引擎。

### 6.2 严格排除范围（Strict Non-Goals — 坚决不做）

1. **不改写历史对话正文（`steps` 不可变）**：绝不用正则批量替换历史对话里的旧路径文本。
2. **不自动搬运/覆盖用户代码仓库文件**：绝不把项目 A 或 `scratch/.agy-outside-of-project/` 中的文件自动拷贝进项目 B Git 工作区。
3. **不原地迁移云端/远程/CitC/Rift/活跃 Worktree 会话**：全部硬拦截（`ERR_REHOME_UNSUPPORTED_ENV`），仅允许走 Lane C1 洁净交接。
4. **不原地迁移外部 CLI 库会话（`app_data_dir === 'antigravity-cli'` / `default-cli-project`）**：避免与独立 CLI 进程争抢锁与路径契约。
5. **不跨账号迁移**：严禁变更 `account_scope_key` 与配额/账本的账号归属。
6. **不继承旧项目权限，也不允许低信任原地迁入高信任项目**：严格执行信任单调性门槛（Trust Monotonicity）。
7. **不搬迁宿主 `Native Memories` 或插件 `project-memory` 历史规则到目标项目**：防止跨项目规则和记忆污染。
8. **不提供“跳过热会话检查强写”或“纯改 DOM 假移动”的危险开关**。
9. **洁净交接绝不自动替用户发送消息燃烧 Token 配额**：仅通过 `StartCascade(allow_empty_prompt=true)` 创建目标项目原生会话并将脱敏交接上下文预填至草稿箱，由用户审阅后点击发送。
10. **不支持跨设备云同步冲突合并**：本能力严格作用于本地 Desktop Hub 存储；若宿主云同步事后从其他设备覆写了 `conv.db`，下次 Undo 检测到 `metadataBlobSha256` 失配时会拒绝盲回滚（转 `ERR_REHOME_NEEDS_MANUAL_RECONCILE` 或在步数增长时走 `U2_COMPENSATING`）。
