# skills-registry

跨机器、跨 AI 编程环境的技能中心仓。单一真相源 + 只读下发 + 项目双向回环。

## 为什么

公司电脑和家里电脑各有一套开发环境，`~/.codebuddy/skills` 和 workbuddy 的技能各自演化，
没有统一的分发与汇总机制：技能版本漂移、定制件无处安放、哪台机器上有什么说不清。

## 结构

```
public/                自有公共技能，只读下发
vendor/<pack>/<skill>/ 第三方技能包，永不修改
forks/<skill>@<variant>/ 定制件，derived_from 指向上游基线
projects/<name>/       项目技能，双向回环
local/                 本机私有槽位，整目录 gitignore
```

每个技能目录带一份 `skill.yaml`（scope / targets / only_on / derived_from）。

## 三条铁律

1. 公共技能只读下发，本地改动不回写
2. 项目技能双向：本地改 `collect` 回收，别的机器 `sync` 拿到
3. 本机实验技能不回流、不提交

## 设计

完整方案见 [DESIGN.md](DESIGN.md)：投射规则、状态机、冲突策略、命令面、迁移步骤、验收清单。

## 状态

方案已冻结，同步器待实现（Node + TypeScript）。
