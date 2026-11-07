# skills-registry

CodeBuddy 单环境下的技能资产库：中心仓是唯一真相源，按需分发到全局与项目，本地定制有承载，上游更新可发现、升级由人触发。

## 为什么

`~/.codebuddy/skills` 里混着三方技能、自有技能和项目副本，没有分发与回退机制：技能版本漂移、定制无处安放、哪份是谁管的说不清。
纯拷贝会让项目里攒下整批僵尸快照，手工改上游文件则在下一次更新时静默丢失。

## 结构

```
public/                自有资产
vendor/<pack>/<skill>/ 第三方，永不手改
forks/<name>@<variant>/ 自有变体，derived_from 指向上游基线
projects/<name>/       只对本项目有意义但要跨机回环的技能
overrides/<name>/      覆盖层：锚点串替换，投射时渲染
local/                 本机私有槽位，整目录 gitignore
```

每个技能目录带一份 `skill.json`（scope / targets / upstream / pinned / adopted）。配置一律 JSON。

## 四条铁律

1. 中心仓是唯一真相源，`vendor/` 的历史永不重写
2. 公共与三方技能只读下发；要改就覆盖层，要长期改就 fork
3. 覆盖前必先快照，快照是唯一回退手段（技能不进项目 git）
4. 检测只问不改，升级永远由人触发

## 设计

完整方案见 [DESIGN.md](DESIGN.md)：术语表、数据模型、投射规则、引用、覆盖层、采纳与撤销、上游检测与留存、噪声治理、命令面、`status.json` 契约、迁移步骤、验收清单。

生态盘点见 [docs/research/skill-management-landscape.md](docs/research/skill-management-landscape.md)。

## 状态

方案已冻结（v2），CLI 待实现（Node ≥ 22 + TypeScript，零第三方依赖）。
