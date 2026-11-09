# flowable-plus 本仓专项

本文件只放可跨机复用的判据。地址、库名、凭据、可执行命令属于环境事实，留在仓内 `.codebuddy/test-cases.md` 与 `test-cases-recipes.md`，不进中心仓。

## 验收方式

集成测试断言引擎状态（`RuntimeService` / `TaskService` / `HistoryService` / `ManagementService`），不是只看门面返回值。

## 测试去留

**测试进仓库**（与大多数项目相反）。新增或改动测试必须在 CI 矩阵（ubuntu / windows × h2 / mysql / postgresql）全绿。

## 文档落点

决策进 `docs/adr/`；设计、规划进 `docs/planning/`、`docs/research/`。验证记录写进对应 ADR 或设计文档：跑了什么、哪个方言、多少条、还有什么没验。

## 本仓专项

| 项 | 为什么查 |
|---|---|
| 生产 BPMN 在 .gitignore | 生产模型换台机器就没了，不能当测试输入 |
| 测试 BPMN 命名 | 用 `test-*.bpmn20.xml`，新场景新增文件，不改生产模型 |
| 作业不自动跑 | `async-executor-activate=false`，只看最终结果会漏掉「作业根本没生成」 |
| 原生 SQL 的 count | `NativeHistoricProcessInstanceQuery.count()` 把第一列当 long，UUID 会 `NumberFormatException` |
| 方言差异 | H2 绿不等于 MySQL / PG 绿（ADR-0014），涉及原生 SQL、分页、LIKE、时间时必须补跑 |
| 历史级别 | AUDIT 不记变量细节，断言历史变量前先确认级别 |

