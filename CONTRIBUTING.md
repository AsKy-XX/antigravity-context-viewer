# 参与共建与 PR 准入指南 · Contributing Guide

**简体中文** · [English](#contributing-guide-en)

欢迎参与 **Antigravity Context Viewer** 共建. 我们同等欢迎人工与 AI 辅助贡献, 同时用精简、透明、可机检的工程边界让每一个 PR **审查轻量、合入安全**.

---

## 一. 提 Issue 与先行对齐（不会写代码也热烈欢迎）

- **真实反馈零门槛**: 遇到 Bug 或交互别扭, 附带客户端版本、插件版本、截图或复现步骤在 [Issues](https://github.com/elvisc06/antigravity-context-viewer/issues) 或 [#161 综合留言板](https://github.com/elvisc06/antigravity-context-viewer/issues/161) 反馈即可.
- **大改动先用 3~5 句话对齐方向再写代码**: 超出常规小修的新功能、跨模块改造或涉及宿主底层接口的改动, **请务必先开 Issue 说明动机、边界与预期改法, 等维护者确认方向后再动手**, 避免先让 AI 生成几千行代码再以既成事实提交 PR.
- **勿刷空洞占坑评论**: 请勿仅评论 `Working on this` 却无根因定位或实际进展.

---

## 二. PR 体积、安全边界与防膨胀硬规则（CI 自动机检）

CI 通过 `scripts/check-pr-governance.js`（本地可跑 `npm run check:pr`）执行以下硬门槛:

| 门禁项 | 硬性标准 | 处理规则 |
| :--- | :--- | :--- |
| **1. 单 PR 体积上限** | 排除 `lib/meter-renderer.js`、锁文件等生成物后, 常规目标 **`<= 300` 行**, 硬上限 **`600` 行** | 超过 `600` 行直接 CI 红灯拦截; **自填文字理由不自动豁免**, 确需大改必须拆分为可独立验证的小 PR, 或由维护者评估后手动打 `large-pr-ok` 标签 |
| **2. 严控测试膨胀** | 回归用例优先并入既有对口 `tests/*.test.js`; 单 PR 新增测试文件 **`<= 1` 个**, 新增测试代码 **`<= 450` 行** | 禁止为几十行的小修复新建上千行注水单测文件 |
| **3. 高危核心路径守卫** | `.github/`、`native/`、`lib/asar-engine.js`、`lib/native-plugin-installer.js`、`scripts/package-release.js`、`scripts/check-clean.js`、`scripts/check-pr-governance.js` | 外部 PR 默认禁止直接修改上述安全与构建核心路径, 未获维护者 `security-reviewed` 标签将由 CI 自动拦截 |
| **4. 必填诚实验证与 AI 披露** | PR 描述须按模板如实填写 **`Tested`**、**`Not tested`**、**`AI use`** 并勾选 `- [x]` 清单 | 描述保持 1 分钟可读的简明克制; 诚实写明未测平台完全可接受, 虚报实机验证或伪造测试结果将直接关闭 PR |
| **5. 收根因、关过度工程化 PR** | 聚焦最小必要改动, 能 30 行修透的问题不要堆砌 500 行抽象 | 若 PR 定位到了真实有效根因, 但实现过度复杂、越界重构或体积失控, 维护者会将有效根因沉淀至 Issue 致谢并礼貌关闭原 PR, 后续按最小侵入范围独立修复 |

---

## 三. 架构与代码质量准入标准

1. **Draft 与构建产物约定**: 开发自测阶段请挂 **Draft** PR, 全部门禁通过后再切 **Ready for review**. 界面源码位于 `src/renderer/`（`lib/meter-renderer.js` 为 `npm run build:renderer` 生成产物, 如遇产物冲突无需手工硬解, 维护者合入时统一重编）.
2. **UI 组件规范与配色引擎必接**: 凡涉及界面、菜单、浮层、开关或卡片改动, 必须复用 [`docs/UI_COMPONENT_SPEC.md`](docs/UI_COMPONENT_SPEC.md) 既有组件并接入 [`src/renderer/colors.js`](src/renderer/colors.js) 配色引擎令牌（`--ag-panel-popover-bg`、`--ag-host-*`、`--ag-panel-*` 等）, 请勿裸用 `var(--popover, ...)` 或硬编码底色, 须通过 `npm run check:ui-theme`.
3. **多语言、宿主安全与性能卫生**: 新文案须接入多语言字典并通过 `npm run check:locales` 与 `npm run check:i18n-strict`; 运行时仅用 Node.js 内置模块（`>= 22.4.0`）, Windows 子进程须设 `windowsHide: true` 与有限超时且禁止强杀宿主客户端; 轮询路径须做未变化免写盘与 `document.hidden` 后台静默; 提交前通过 `npm run check:clean`.

本地提交前自检命令:

```sh
npm run build:renderer
npm run check:pr
npm run check:locales
npm run check:i18n-strict
npm run check:ui-theme
npm run check:ui-theme -- --diff-base origin/main
npm test
npm run check:clean
```

---

<a id="contributing-guide-en"></a>

## Contributing Guide (English)

Welcome to **Antigravity Context Viewer**. Both human and AI-assisted contributions are welcome, governed by strict, machine-checked rules so every PR stays small, reviewable, and safe to merge.

### 1. Align First Before Writing Large Changes

- **Bug Reports & UX Feedback**: Open an [Issue](https://github.com/elvisc06/antigravity-context-viewer/issues) or post on the [#161 Community Board](https://github.com/elvisc06/antigravity-context-viewer/issues/161) with versions, screenshots, or reproduction steps.
- **3–5 Sentence Direction Check First**: For anything beyond a small bug fix (new features, cross-module refactors, or private host hooks), open an Issue to align on scope and approach **before** generating or writing large diffs.
- **Keep WIP as `Draft`**: Open work-in-progress branches as **Draft** PRs and switch to **Ready for review** only after all local checks pass.

### 2. Hard CI Governance Rules (`npm run check:pr`)

1. **Diff Size Cap (`<= 300` target, `600` hard block)**: Excluding generated files (`lib/meter-renderer.js`, lockfiles, SVGs), PRs exceeding **600 changed lines** fail CI automatically. Self-written text rationales do not auto-waive this cap; split work into small sequential PRs or request the maintainer-only `large-pr-ok` label.
2. **No Test-Suite Bloat**: Add focused regression cases to existing module test files (`tests/*.test.js`). At most **1 new test file** and **450 added test lines** are allowed per PR without a maintainer waiver.
3. **Protected Security & Build Boundaries**: External PRs modifying `.github/`, `native/`, `lib/asar-engine.js`, `lib/native-plugin-installer.js`, or release/governance scripts are blocked unless explicitly labeled `security-reviewed` by the maintainer.
4. **Mandatory `Tested`, `Not tested` & `AI use`**: Fill out all three sections concisely and honestly, plus the `- [x]` checklist. Honestly listing untested platforms is completely fine; fabricating test runs or live-host verification leads to immediate closure. Human submitters must read and stand behind every line of diff.
5. **Keep Root Cause, Close Over-Engineered PRs**: If a PR identifies a valid bug or bottleneck but ships an over-engineered or out-of-scope implementation, maintainers will credit the root cause in an Issue, politely close the bloated PR, and land a minimal fix instead.

### 3. Local Pre-Flight Checks

Edit UI sources under `src/renderer/`, reuse [`docs/UI_COMPONENT_SPEC.md`](docs/UI_COMPONENT_SPEC.md) primitives and `src/renderer/colors.js` theme tokens, stick to Node.js built-ins (`>= 22.4.0`) with `windowsHide: true`, and verify locally with `npm run build:renderer`, `npm run check:pr`, `npm run check:i18n-strict`, `npm run check:ui-theme`, `npm test`, and `npm run check:clean`.
