# 来源与改动

本技能改编自 [bmad-labs/skills](https://github.com/bmad-labs/skills) 的 `manual-testing` 技能（MIT，Copyright 2025 BMAD Labs），许可证见同目录 `LICENSE`。

## 结构

通用判据放在这份技能里；每个仓库在 `.codebuddy/test-cases.md` 放一张环境卡（入口、执行命令、数据落点、测试去留），详细操作放同目录的 `test-cases-recipes.md`。二者由本技能第 0 节指向。

## 相对上游改了什么

- 语言改为中文；默认格式从 Given/When/Then 改为「步骤 + 断言点」，与接口对拍、引擎查询一一对应
- 可执行性门禁从两行（控制 / 观察）扩到四行：新增**正样本**与**环境就绪**
  - 正样本：要求样本是功能自己产出的。反例是「结果表 42 行全非空、门禁 PASS，其中 27 行是手工造数，任务一次没跑过」
  - 环境就绪：新增配置项 / 初始化 SQL / 定时任务注册 / 契约变更是否在目标环境落地
- 新增「断言可用性，不只断言一致」：对拍只证明与库一致，不证明用户能用
- 新增「后台链路单列一组端到端」：注册 → 触发 → 结果，只验结果等于没验
- 删除 Playwright / cua-driver / 容器化 / subagent 顺序执行等与当前产品形态无关的 harness 推荐

原技能地址：https://github.com/bmad-labs/skills/tree/main/skills/manual-testing
