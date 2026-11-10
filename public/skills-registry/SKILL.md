---
name: skills-registry
description: 技能资产库的入口——盘点状态、同步到站点、回笼本地定制、升级上游、采纳项目技能、清理孤儿副本、从快照恢复、换机器重新接入。用户说"同步技能""技能怎么没生效""上游更新了""把我改的收回去""这技能是哪个项目的""清理副本""新机器接一下"时使用。
---

中心仓（registry 仓库）是唯一真相源，站点只是它的投射结果——`skills status` 的第一行会打印站点实际在哪。

命令是 `skills <动词>`；不在 PATH 时改跑中心仓里的 `node dist/cli.js`。中心仓路径记在本机 `config.json` 的 `registry` 字段，由 `skills` 自己解析，不要写死。

## 换机器：一条命令

在中心仓根运行 `npm run init`（等价 `node scripts/bootstrap.mjs`）：Node 版本门 → 依赖 → 构建 → 启动器 → 本机配置 → `status` → `sync`。幂等，重跑只补缺的部分。

`--dry-run` 先看计划；`--no-sync` 只准备不投射；`--force` 才允许改本机配置的指向。检测到 `drifted` 时它拒绝投射——那一步是人的判断，先定留哪份再手动 `sync`。

## 第一步永远是 status

`skills status --json`：只读、不联网，把结果落盘到元数据目录的 `status.json`。

**完成标准**：`summary` 里每个非零计数都有交代，`skills[]` 里每个非 `clean` 的条目都对应到下表的一个出口。用户问"为什么没生效"，答案在这一步，不在猜。

## 状态就是出口

| status | 含义 | 出口 |
|---|---|---|
| `clean` | 本地未改过（磁盘 = state.json 记录）；中心仓是否有新内容由 `sync` 的 updated 表达 | 无事 |
| `drifted` | 部署副本被本地改过 | 要留：`fork` / `project` 直接 `collect`，只读来源用 `collect --to override`；不要了 → `restore` |
| `missing` | 中心仓管着，站点上没有 | `sync` |
| `behind` | 上游有更新，本地没改 | `check` 确认后 `upgrade <pack>` |
| `diverged` | 本地改了，上游也更新了 | 先 `collect` 再 `upgrade`；或 `restore` 后 `upgrade` |
| `overridden` | 覆盖层渲染正常 | 无事，上游更新后 `sync` 自动重渲染 |
| `override-stale` | 锚点失配，该技能被阻断 | 人决定：改 `find` / 删覆盖 / 转 `fork`。三条都别自动做 |
| `held` | 有意钉在旧版 | 不告警，也别顺手升级 |
| `baseline-behind` | fork 的基线落后于上游 | 只提示，不改 |
| `broken-ref` | 引用的技能在库里不存在了 | 修 `requires`，或把源 `adopt` 回来 |

站点上没人管的目录进 `orphans[]`：`orphan`（没有任何声明管它）、`shadowed`（被项目同名副本遮蔽）、`zombie`（名字在 `aliases.json` 里标了 deleted）。三者都归 `prune` 处置，别手工 `rm`。每条都自带一句 `message` 说明理由。

## 四条不能越过的线

1. **公共与三方技能只读下发**。`vendor/` 永不手改；要改就走覆盖层或 fork。
2. **站点里的改动不是资产**。`drifted` 的副本在下一次 `sync` 会被覆盖，想留必须先收回：`fork` / 项目自有走 `collect`，只读来源走 `collect --to override`。
3. **覆盖前有快照**，每个（站点, 技能）留最近三份；`restore` 是唯一回退手段，技能不进项目 git。
4. **检测只问不改**。`status` / `check` 不写中心仓；`upgrade` 由人触发。

## 命令面

| 想做的事 | 命令 |
|---|---|
| 铺到站点 | `skills sync [--dry-run] [--force]` |
| 盘点 | `skills status [--json]` |
| 查上游 | `skills check [--offline]` |
| 看板 | `skills dashboard -o <path>` |
| 检查技能目录 | `skills lint <path>` |
| 项目技能升格入库 | `skills adopt <path> --to public\|projects/<n>\|vendor/<pack> [--as <name>] [--why <理由>]` |
| 撤销采纳 | `skills unadopt <name> [--no-restore] [--yes]` |
| 分叉变体 | `skills fork <name> --as <variant> [--project] [--from <ref>]` |
| 收回本地改动 | `skills collect [<name>] [--project]` |
| 收成覆盖层 | `skills collect <name> --to override --reason <理由> [--dry-run] [--replace]` |
| 升降上游版本 | `skills upgrade <pack> [--to <ref>]` |
| 回退一次覆盖 | `skills restore <name> [--from <snapshot>]` |
| 快照管理 | `skills snapshots list\|gc --keep <n>` |
| 清副本 | `skills prune [--apply] [--purge] [--yes]` |

`--json` 是全局选项：stdout 只有 JSON，人类摘要与告警走 stderr。退出码 0 成功或主动中止，1 失败或阻断，2 用法错误。

## 改动先问给谁，再问能不能写成锚点

- 只对这个项目成立 → `fork --project`，落在 `projects/<项目>/<技能>`，改完 `collect --project` 回笼。
- 所有项目都该这样、只换现有文件里的文本 → `collect --to override`，落在 `overrides/<技能>/`，`sync` 后全站生效。
- 所有项目都该这样、要加附件或改结构 → `fork --as <变体>`，落在 `forks/<技能>@<变体>/`。
- 已经是另一件事、要长期自己维护 → 升格成新名字：`public/<新名>` 或 `local/<新名>`。

判断顺序不能颠倒：先问给谁，再问能不能表达成锚点。先问"改动大不大"会误判——加一个附件只有几十字节，覆盖层照样表达不了。

上面四条覆盖不了的失败出口（锚点不唯一、整文件重写、新增文件）见中心仓根目录的 `docs/customization-paths.md`，到那一步再读，不要凭印象选形态。

## 会写中心仓的五个动词

`adopt` / `unadopt` / `upgrade` / `fork` / `collect` 要求工作区干净，各产生一个 commit。工作区不干净时先问用户怎么处理，别 `stash`，别丢弃。

破坏性命令（`unadopt` / `prune --apply`）默认只打印计划，非交互环境必须显式 `--yes`。执行前把计划原样给用户看。