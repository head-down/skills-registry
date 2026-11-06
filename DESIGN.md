# Skills Registry 设计方案（一期）

> 状态：已冻结，待实现
> 决策来源：grilling 会话 Q1–Q20
> 目标：两台机器（公司 / 家里）× 两个环境（codebuddy / workbuddy）× 通用与定制技能，有单一真相源，可下发、可回环、可溯源。

## 1. 非目标（一期明确不做）

- 三方自动合并（只保留接口）
- 文件监听 / 后台 daemon
- Nacos 或任何中心服务
- 同步 `mcp.json`、`settings.json`、`plugins/`（含密钥与机器本地状态）
- 管理 workbuddy 内置技能（随应用打包，升级即覆盖）
- GUI（skills-manager 仅作交互参考，不引入）
- 同步到 codebuddy / workbuddy 之外的 agent

## 2. 中心仓结构

位置：`d:/workspace/skills-registry`（与 flowable-plus-teach 平级）

```
skills-registry/
├── public/                    自有公共技能，只读下发
│   └── teach/
│       ├── SKILL.md
│       ├── skill.yaml          # sidecar
│       └── agents/             # 可选，subagents
├── vendor/<pack>/<skill>/     第三方技能包，永不修改
│   └── matt-pocock/code-review/{SKILL.md, skill.yaml, agents/}
├── forks/<skill>@<variant>/   定制件，derived_from 指向上游基线
├── projects/<name>/           项目技能，双向
│   └── flowable-plus-teach/teach/
├── local/                     本机私有槽位，整目录 gitignore
├── .gitignore
└── README.md
```

`.gitignore`：

```
/local/*
!/local/.gitkeep
```

> `local/` 克隆下来不存在，`sync` 时按需创建。它只承担“本机实验技能”这一语义，永不提交、永不投射到别的机器。

## 3. sidecar：`skill.yaml`

每个技能目录一份，跟着技能走。**不写进 SKILL.md 的 frontmatter**（那是给 agent 读的，且按键会被 schema 校验）。

```yaml
name: tdd
scope: public            # public | vendor | fork | project | local
targets:                 # 投到哪些目标槽位
  - codebuddy-global
only_on: []              # 可选：[home] / [company]，空表示不限
derived_from: null       # 仅 fork：vendor/matt-pocock/tdd@1.4.0
upstream: null           # 仅 vendor：matt-pocock
pinned: null             # 仅 vendor：1.4.0
description: "..."        # 与 SKILL.md 的 description 同步，供 status 展示
```

可写性与回流，由 `scope` 决定：

| scope | 投射后本地可改 | 回流中心仓 | 默认目标 |
|---|---|---|---|
| public | 否（改了判 drift） | 否 | 全局 |
| vendor | 否 | 否 | 全局 |
| fork | 是 | 是 | 全局 |
| project | 是 | 是 | 项目级 |
| local | 是 | 否 | 全局 |

> fork 按“双向”处理（它是自有资产，不是公共基线）。若要改成只读，只改这张表一行。

## 4. 本机配置

`~/.skills/profile.yaml`（不提交，每台机器一份）

```yaml
machine: home|company
role: primary|mirror        # 默认 primary；公司机若 push 受限则 mirror
registry: d:/workspace/skills-registry
targets:
  codebuddy-global:   ~/.codebuddy/skills
  workbuddy-global:   ~/.workbuddy/skills   # 只承载自有新增，不碰内置
active_forks:               # Q20：同名技能单值生效
  tdd: home
```

项目绑定：`<项目>/.skills.yaml`（提交进项目）

```yaml
project: flowable-plus-teach
registry: d:/workspace/skills-registry   # 可选覆盖
```

## 5. 投射规则

| registry 来源 | 目标 | 说明 |
|---|---|---|
| public/ | `~/.codebuddy/skills/<name>` | 只铺全局，不铺项目（避免重复加载） |
| vendor/ | `~/.codebuddy/skills/<name>` | 同上 |
| forks/ | `~/.codebuddy/skills/<name>` | 一个 skill 同时只投一个变体，由 active_forks 决定 |
| projects/`<p>`/ | `<项目>/.codebuddy/skills/<name>` | 只在该项目内投 |
| local/ | `~/.codebuddy/skills/<name>` | 本机独占 |

- 全部**拷贝**，不用 junction / symlink。
- 哈希前统一 `CRLF → LF`，避免 Windows 换行造成假 drift。
- 目标目录里**不属于 registry** 的技能：不删除，标记 `orphan`，等你 `adopt` 或手动处理。
- 目标目录里被 registry 管理但已在本地删除的：标记 `missing`，下次 `sync` 补回。

## 6. 命令面

```
skills sync [--dry-run] [--force]     计算期望状态并投射
skills status [--check]               列出 clean / drifted / behind / diverged / pending / orphan
skills collect [--project]            回收双向 scope 的本地改动
skills snapshot <skill>               快照到 .skills/snapshots/<skill>-<ts>/
skills fork <skill> --as <variant> [--from vendor/x@v]
skills adopt <path> --to <public|vendor/<pack>|project/<name>>
```

## 7. 状态机与冲突策略

```
clean ──本地改──> drifted ──上游也改──> diverged
clean ──上游新──> behind ──sync──> clean
diverged ──snapshot + 选择──> clean
```

- 判定依据：`.skills/state.json` 里记录每个文件的 sha256（LF 归一化后）+ 来源 commit。
- **diverged 时：本地副本不被覆盖，上游新版本记为 pending，技能标 diverged。**
- 任何覆盖 / 接受上游 / 合并动作之前，**强制快照**到 `.skills/snapshots/<skill>-<timestamp>/`。
- 一期不做自动 merge；`accept` 即“用上游覆盖本地”。

## 8. 本地状态文件（不提交）

`.skills/state.json`：每技能的来源、commit、文件哈希、最后同步时间。
`.skills/snapshots/`：快照。
`.skills/pending.md`：待处理清单，`status` 从这里读。

## 9. 技术栈

Node ≥ 20 + TypeScript，全局命令 `skills`。不引入第三方依赖（`fs` + `crypto` + `child_process` 足够）。

## 10. 迁移步骤

1. 备份：`~/.codebuddy/skills` → `~/.codebuddy/skills.bak-<date>`（原样整目录）
2. `git init d:/workspace/skills-registry`，放 `.gitignore` + `README`，打 tag `pre-migration`
3. 全量 `adopt` 到 `vendor/_inbox/`（不预设分类，避免误判）
4. 人工分流：`vendor/_inbox/<skill>` → 改 `mv` 到 `vendor/matt-pocock/` 或 `public/`，同步改 sidecar `scope`
5. `flowable-plus-teach/.codebuddy/skills/teach` → `projects/flowable-plus-teach/`，项目里加 `.skills.yaml`
6. 两台机器各写 `~/.skills/profile.yaml`
7. `skills status` → `skills sync --dry-run` → `skills sync`
8. 验收后 commit + tag `v1`

## 11. 验收清单

- [ ] `status` 全绿：无 drift / behind / diverged / orphan
- [ ] 两台机器技能清单一致
- [ ] 回环：家里改一个 project 技能 → `collect` → push → 公司机 `sync` 可见
- [ ] 真调用：投射后让 agent 实际跑一次 `teach` 和 `code-review`（验证加载，不只看文件在）
- [ ] 回滚演练：删除投射目录 → 从 `.bak` 还原 → 技能可用
- [ ] 备份目录位置写进 README

## 12. 遗留风险

- `workbuddy` 的技能加载路径未验证（`~/.workbuddy/skills` 当前为空），需要实测它是否读取该目录。
- 公司机 push 已确认可用；若后续策略收紧，切换到 `role: mirror`（只 pull）。
- `forks` 与 `vendor` 的 `derived_from` 版本号依赖上游是否打 tag，无 tag 时退化为 commit sha。
