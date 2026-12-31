> 感谢参与共建 Antigravity Context Viewer. 动笔前请先阅读 [`CONTRIBUTING.md`](../CONTRIBUTING.md) 了解体积上限、高危边界与准入规则（常规 PR 建议 `<= 300` 行，净非生成改动超 `600` 行将被 CI 自动拦截；超出小修范围请先开 Issue 用 3~5 句话对齐方向）. 开发自测期请挂 **Draft PR**，就绪后再切 **Ready for review**.

## Summary / 变更摘要

<!-- 1~3 句话简明概括改动动机与核心做法（请保持克制，不要粘贴 AI 长篇营销式总结）. 关联 Issue 请写 Closes #xxx 或 Part of #xxx -->

- 

## Tested / 已验证范围

<!-- 必填：操作系统与运行环境、实际执行的精确命令与真实通过数，明确区分单元测试/Mock 与真实客户端实机验证 -->

- 

## Not tested / 未测试范围

<!-- 必填：诚实列出本次未覆盖的系统平台、运行模式或边界路径（诚实写未测完全可接受，虚报实机结果直接关闭 PR） -->

- 

## AI use / AI 参与说明

<!-- 必填：纯人工请写 `none`；使用 AI 请写明工具、精确模型名与参与范围（如 `Claude Code (claude-sonnet-4-6): 起草最小修复与回归用例；提交者已逐行通读核实全部 Diff`） -->

- 

## Checklist / 验收清单

- [ ] 已阅读 `CONTRIBUTING.md`、`AGENTS.md` 与 [`docs/UI_COMPONENT_SPEC.md`](../docs/UI_COMPONENT_SPEC.md)，保持最小侵入改动（本地 `npm run check:pr` 通过，净非生成变更 `<= 600` 行且未混入无关重构）
- [ ] 已将回归用例优先并入既有对口 `tests/*.test.js`（单 PR 新增测试文件不超过 1 个、测试增量精炼无注水）并在本地运行通过
- [ ] 如涉及 UI / 菜单 / 浮层 / 样式改动，已复用 [`docs/UI_COMPONENT_SPEC.md`](../docs/UI_COMPONENT_SPEC.md) 组件规范并接入 `src/renderer/colors.js` 配色引擎令牌，通过 `npm run check:ui-theme`
- [ ] 如涉及界面文案改动，已接入多语言字典并通过 `npm run check:locales`、`npm run check:i18n-strict`
- [ ] 如涉及轮询、存储或后台子进程，已具备未变化免写盘、`document.hidden` 后台静默及 Windows `windowsHide: true` 保护
- [ ] 已运行 `npm run check:clean` 确认无临时产物、敏感凭据、真实邮箱或本机绝对路径泄露
