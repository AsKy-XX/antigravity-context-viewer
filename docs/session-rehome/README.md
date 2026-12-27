# 会话项目归属迁移（Session Rehome）设计文档套件（v1.3 Stage 0 实盘全通版）

- **文档版本**：v1.3（已通过双轮 EGM 终审 + 2026-12-26 Stage 0 真实消息注入、工具 CWD 与四端防回弹全链路实盘验证）
- **适用产品**：`antigravity-context-viewer`（适配 Antigravity Desktop 2.0 Hub）

本目录存放面向 Antigravity Desktop 2.0 Hub 的**会话项目归属迁移（Session Rehome）**完备需求、系统架构、数据零丢失矩阵、安全护栏与 Stage 0 实证验证规格套件。全部结论均基于本机 Antigravity 2.0 / Codex Desktop 26.1218 实证剖析、仓库源码审计及双轮 **EGM（Exhaustive Goldfish Method）** 6 位专家独立挑战迭代定稿。

## 文档导航

| 文档                                                                                   | 核心内容                                                                                                                                                                                     | 版本与状态                  |
| :------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------- |
| [01-requirements-and-boundaries.md](./01-requirements-and-boundaries.md)               | 痛点与现状实证诊断、核心场景（US-01–08）、功能/非功能需求、MVP 与 Phase 2 分期切分、严格功能边界（In-Scope / 10 条 Strict Non-Goals）                                                        | v1.1（已通过 Round 2 终审） |
| [02-architecture-and-design.md](./02-architecture-and-design.md)                       | Antigravity vs Codex 底层架构对比、**28 类宿主+插件资产零丢失矩阵**、3 车道零脑裂路由、4 级常青 Driver、Wire-Safe Protobuf + Binary ConnectRPC、精确 Schema、19 项冻结错误码与全链路接口契约 | v1.2（Stage 0 实证锁定）    |
| [03-safety-guardrails-and-verification.md](./03-safety-guardrails-and-verification.md) | 13 类威胁模型（T-01–13）、14 道工程硬护栏（G-01–14）、**Stage 0 14 项证伪探针（P1–P14 + P2b）实测结果台账**、自动化故障注入与 28 类资产零丢失回归矩阵                                        | v1.2（Stage 0 实证锁定）    |
| [04-egm-challenge-report.md](./04-egm-challenge-report.md)                             | Round 1 四路敌对挑战汇总（C-01–14）、7 项核心架构决策记录（ADR-01–07）与 Round 2 两路终审整改签核全记录                                                                                      | v1.1（双轮 EGM 已签核）     |

## 架构演进核心摘要（v0.1 → v1.1 关键跃升）

经双轮 6 位 EGM 专家累计闭环 **12 项 Round 1 P0/Blocker、11 项 Round 1 Major/P1 与 8 项 Round 2 落地阻断契约**后，v1.1 达成如下生产级基线：

1. **零脑裂热会话路由**：彻底废除 `PENDING_RELOAD` 半迁移态与脆弱 DOM 锁罩，确立 **Lane A（0-turn 原生重生）/ Lane B（冷会话原地行级重绑）/ Lane C1（MVP 热会话与高风险默认零写入原生洁净交接）/ Lane C2（Phase 2 先停稳 LS 再冷写）**，根治 LS 优雅停机反写覆盖（Shutdown Flush Clobber）与多窗口穿透。
2. **绝不毁数据的行级回滚与双模撤销**：回滚与零新轮次撤销优先采用 **SQLite 事务内行级原子还原**（配合 `wal_checkpoint(TRUNCATE)`，免疫 `-wal/-shm` 炸库与 Windows 句柄锁）；一旦迁移后产生新对话，撤销自动切换为**前向补偿元数据回滚**，100% 保护新增轮次；并锁死单会话 LIFO 规则。
3. **贴合代码库真实运行时的底层闭环**：
   - `VACUUM INTO` + `resolveSystemNodeBinary` 系统 Node 兜底（兼容 Node 22.4+ 及无 `node:sqlite` 的 Electron 主进程）；
   - `lib/local-api.js` 扩展 `api.callBinary`（`Content-Type: application/proto`，零未知字段丢失，复用 CSRF 自动刷新）+ LS 唯一写者铁律；
   - IPC 在 `lib/meter-main.js` / `lib/live-host.js` 前置分流（复用已暴露的 `context-meter:session-batch-action` 避免热更新断链，同时规避 `withBatchStateLock` 双锁死锁）；
   - 无损 `ag:composer-drafts-flush` 替换破坏性的 `will-reclaim`，并隔离旧草稿防相对路径误引爆；
   - 堵死 `project-memory` 跨项目规则自动捕获泄漏（`rehomeFloorBySession` Fail-Closed 水位线）、建立**信任单调性硬门槛**防低→高逆向提权、复用 `PreToolUse` 构筑带解除逃生口的旧工作区确定性写围栏；
   - 收敛为 **3 个精简内核模块 + 3+2 状态机 + 6 处精准联动（防泄漏水位线 / 无损草稿隔离 / 4 类缓存、索引与元数据失效）**。
