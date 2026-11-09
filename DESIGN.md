# Skills Registry 设计方案（v2）

> 状态：已冻结，一期已实现
> 决策来源：地图「CodeBuddy 技能资产库与按需分发」的 12 张票（2026-11-06 → 2026-11-07）
> 环境：Windows 11，CodeBuddy 单环境
> 目标：一个中心仓作为唯一真相源，把技能**装得下来、改得下去、退得回去**

## 0. 术语表

后续章节只用这些词，不再重复定义。

### 0.1 实体与位置

| 术语 | 含义 |
|---|---|
| **技能（skill）** | 一个含 `SKILL.md` 的目录；CodeBuddy 按目录名加载它 |
| **registry** | 中心仓 `head-down/skills-registry`，唯一真相源，git 历史即版本历史 |
| **站点（site）** | 一次投射的落点，二选一：全局 `~/.codebuddy/skills`（元数据在 `~/.codebuddy/.skills/`）或项目 `<项目>/.codebuddy/skills`（元数据在 `<项目>/.skills/`） |
| **scope** | 技能归属，五值：`public` / `vendor` / `fork` / `project` / `local`。它是属性，不进身份 key |

### 0.2 承载文件

| 术语 | 含义 |
|---|---|
| **sidecar** | 技能目录内的 `skill.json`，装「意图」：scope / targets / upstream / pinned / derived_from / adopted |
| **lock.json** | 仓库根，**提交**。装「我钉了什么」：上游解析结果与 `hold` |
| **state.json** | 站点元数据目录，**不提交**。装「部署事实」 |
| **upstream.json** | 站点元数据目录，**不提交**。装「外面现在有什么」的观测快照，随时过期 |
| **status.json** | 站点元数据目录，**不提交**。看板唯一契约 |
| **aliases.json** | 仓库根，**提交**。旧名 → 新名；`deleted: true` 表示无替代项的死名 |
| **override.json** | `overrides/<name>/override.json`，覆盖层记录 |

### 0.3 动作

| 术语 | 含义 |
|---|---|
| **投射（deploy）** | 把 registry 里的内容写到某个站点 |
| **引用（binding）** | 项目在 `.skills.json` 的 `requires` 里声明需要某个技能。这是依赖声明，不是文件形态 |
| **采纳（adopt）** | 项目技能升格为 registry 资产。只改归属与部署方式，不改行为 |
| **撤销（unadopt）** | 已采纳的资产退回项目。改变归属，不改变内容 |
| **fork** | 从上游分叉出的一整份自有拷贝，双向可改可回流 |
| **覆盖层（override）** | 声明式薄 delta，套在上游技能上，投射时渲染 |
| **收集（collect）** | 把部署目录里的改动收进 registry。只对 `fork` / `project` 生效；带 `--to override` 时把引用技能的文本改动收成覆盖层 |
| **恢复（restore）** | 用快照或 registry 已知内容覆盖部署目录，丢弃本地改动 |
| **清理（prune）** | 处置不该存在的技能目录：先移入垃圾区，`--purge` 才真删 |

### 0.4 状态词

技能生命周期（`skills[].status`，封闭枚举）：

| 词 | 含义 |
|---|---|
| `clean` | 部署内容 = 期望内容 |
| `drifted` | 部署内容被本地改过（仅 `fork` / `project` 允许；引用与只读 scope 出现即异常） |
| `behind` | 上游有更新的 ref 且无 `hold` |
| `held` | 有 `lock.hold`，有意留在旧版。**不告警** |
| `diverged` | 本地改过、上游也改过 |
| `missing` | registry 管着，但站点上没有 |
| `overridden` | 套了覆盖层且 clean |
| `override-stale` | 覆盖层的锚点串失配或命中多次，**阻断该技能投射** |
| `broken-ref` | 引用的源在 registry 里已不存在 |
| `baseline-behind` | fork 的基线 commit 落后于上游。只提示，不阻断 |

库存异常（不进 `skills[]`，走 `orphans[]` / `declined[]`）：`orphan`（站点上有、没有任何东西管它）、`shadowed`（被更外层的同名技能遮蔽）、`zombie`（名字在 `aliases.json` 里标了 `deleted`）、`declined`（项目显式声明不管）。

### 0.5 其它

| 术语 | 含义 |
|---|---|
| **快照（snapshot）** | 某个站点上被改动前的目录原样拷贝，只为「能退回去」存在，不是版本历史 |
| **hold** | 仓库级声明「这一版是我有意留着的」，把「有意落后」与「忘了升级」分开 |
| **content_hash** | 包级哈希（上游一版一个） |
| **per-file sha256** | 逐文件哈希，CRLF→LF 归一后计算。drift / 覆盖 / 快照恢复都靠它 |
| **skill_subset** | 一个上游仓里我们选了哪几个技能 |

## 1. 目标与非目标

**目标：** 中心仓是唯一真相源；分发可复现；本地定制可承载且不丢；上游更新可发现、升级由人触发；任何一次改动可退回。

**非目标（本期不做）：**

- 三方自动合并算法（用覆盖层结构规避，不做 merge）
- 文件监听 / 后台 daemon / 定时任务 / CodeBuddy hook
- Nacos 或任何中心服务、YAML 配置中心形态
- 同步 `mcp.json` / `settings.json` / `plugins/`（含密钥与机器本地状态）
- 管理 CodeBuddy 内置技能（随应用打包，升级即覆盖）
- 一期 GUI 写操作（看板只读）
- 多机叠加（同一中心仓 + 不同 profile）：本期只做单机
- 技能之间相互依赖：本期技能之间零依赖
- WorkBuddy 支持（两个环境可能不一致，明确暂缓）

## 2. 中心仓结构

```
skills-registry/
├── public/<name>/                自有资产
│   ├── SKILL.md
│   └── skill.json
├── vendor/<pack>/<skill>/        第三方，永不手改
│   ├── SKILL.md
│   └── skill.json
├── forks/<name>@<variant>/       自有变体，derived_from 指向上游基线
├── projects/<name>/<skill>/      只对本项目有意义但要跨机回环
├── overrides/<name>/override.json
├── local/                        本机私有槽位，整目录 gitignore
├── lock.json
├── aliases.json
├── DESIGN.md
└── docs/
```

- `.gitignore`：`/local/*` 加 `!/local/.gitkeep`；`local/` 克隆下来不存在，按需创建。
- `overrides/` 与 `vendor/`、`public/` **物理隔离**：re-vendor 会整目录覆盖，覆盖层不能放在技能目录里；也不能放 `~/.skills/`（不版本化、不跨机）或项目里。
- 技能目录内只有 `SKILL.md`（+ 可选 `agents/`）与 `skill.json`；`skill.json` 随技能投射，但不参与 agent 加载。

## 3. 身份与三层载体

### 3.1 身份

- **唯一键是 `name`**：等于技能目录名，也等于 CodeBuddy 的加载名。
- 同一 scope 内 `name` 唯一（硬约束，撞名是配置错误）。
- 跨 scope 同名合法：项目遮蔽全局，全局那份标 `shadowed`。`status` 要打印完整遮蔽链，不只打印最终生效的那一份。
- fork 的 variant 只在仓库内区分目录（`forks/<name>@<variant>`）；投射时仍用原名，活跃变体由本机 `active_forks` 选。

### 3.2 三层载体，职责不重叠

| 载体 | 位置 | 装什么 | 权威性 |
|---|---|---|---|
| `SKILL.md` frontmatter | 技能目录内 | `name` / `description` | 唯一权威（agent 读它） |
| `skill.json` | 技能目录内，跟技能走 | scope / targets / 上游 / 采纳记录 | 意图的唯一权威，**不重复 name / description** |
| `lock.json` | 仓库根，提交 | 上游解析结果 + `hold` | 上游的唯一权威 |
| `state.json` | 站点元数据目录，不提交 | 部署事实 | 部署的唯一权威 |

### 3.3 `skill.json`

```json
{
  "scope": "vendor",
  "targets": ["codebuddy-global"],
  "upstream": "matt-pocock",
  "pinned": "v1.3.2",
  "derived_from": null,
  "only_on": [],
  "adopted": { "from": "mine", "at": "2026-11-07", "why": "跨项目复用" },
  "shadows": null
}
```

- `targets: []` 表示不铺全局（v1 的 `exclusions` 归宿）。
- `project_only: true` 表示**只投项目站点、永不进全局**；与 `targets` 同时列 `codebuddy-global` 是硬错（读注册表即退出 1，不猜哪个算数）。`teach` 用它：课程工作区建在当前目录，铺全局会把所有课程堆到一处。
- `excludes: ["<name>"]` 表示同一项目站点上两个技能互斥：项目同时声明两者时双方都判 `broken-ref`，一份都不投，不猜该留哪份。`teach` 与 `teach-for-drill` 用它。
- `shadows` 只在 `adopt --shadow` 时写。
- `adopted.why` 一句话落盘判定理由，看板直接显示，不需要每次重新纠结。
- 需要解释的字段用 `_note`（JSON 没有注释）。

### 3.4 `lock.json`

```json
{
  "schema_version": 1,
  "packs": {
    "matt-pocock": {
      "repo_url": "https://github.com/mattpocock/skills",
      "host": "github.com",
      "package_type": "git",
      "version": "1.3.1",
      "resolved_ref": "v1.3.1",
      "resolved_commit": "...",
      "content_hash": "sha256:...",
      "skill_subset": ["code-review", "grilling", "tdd", "wayfinder"],
      "declared_license": "MIT",
      "hold": { "ref": "v1.3.1", "since": "2026-11-07" }
    }
  }
}
```

`hold` 是**意图**：跟着 commit 走、两台机器一致、只留日期不留理由（理由在 commit message 里）。升级一旦离开被 hold 的 ref 就清空 `hold`（不看有没有观测）；回滚则写入 `hold`。不做 `unhold` 命令。`lock.json` 不装「外面现在有什么」——那是 `upstream.json` 的观测值，进 git 只会制造无意义 diff。

### 3.5 `state.json`

```json
{
  "schema_version": 1,
  "site": "global",
  "last_clean_sync": { "at": "2026-11-07T10:15:00+08:00", "commit": "..." },
  "skills": {
    "implement": {
      "target": "codebuddy-global",
      "path": "~/.codebuddy/skills/implement",
      "owner": "matt-pocock/implement",
      "origin": { "type": "override", "override": "overrides/implement/override.json" },
      "resolved_commit": "...",
      "deployed_at": "...",
      "deployed_files": ["SKILL.md"],
      "source_sha256": { "SKILL.md": "sha256:..." },
      "rendered_sha256": { "SKILL.md": "sha256:..." },
      "last_restore": null
    }
  }
}
```

- `target` 取 `codebuddy-global` 或 `project:<name>`。
- **双哈希**：`source_sha256` 是上游原始，`rendered_sha256` 是套用覆盖后。drift 判定比对「部署 vs rendered」；无覆盖时两者相同。
- `origin` 必须记，否则从磁盘分不出 fork 和 override。
- `last_restore` 是**覆盖式单值**，只在 `restore` 时写，下次正常部署即消失，不增长。
- `last_clean_sync` 只用于显示「上次完整 sync 之后还有 N 个技能没更新」，**不是回退目标**。

## 4. 站点与本机配置

### 4.1 站点

| 站点 | 部署目录 | 元数据目录 |
|---|---|---|
| 全局 | `~/.codebuddy/skills` | `~/.codebuddy/.skills/` |
| 项目 | `<项目>/.codebuddy/skills` | `<项目>/.skills/` |

`state.json` 放在 `skills/` 的**兄弟目录**，不放 `~/.codebuddy/skills/.skills/`——后者位于 agent 的扫描根内，会被 orphan 扫描当成一个技能目录，每次都要写白名单。

三处 `.skills/` 一律 ignore；项目侧由 CLI 首次创建时补一行 `/.skills/`。

### 4.2 本机配置

`~/.codebuddy/.skills/config.json`（不提交，每台机器一份）：

```json
{
  "registry": "d:/DevelopTools/mine/skills-registry",
  "targets": { "codebuddy-global": "~/.codebuddy/skills" },
  "active_forks": { "tdd": "home" }
}
```

### 4.3 项目声明

`<项目>/.skills.json`，提交进项目：

```json
{
  "project": "mine",
  "registry": null,
  "requires": [
    { "name": "teach", "mode": "project" },
    { "name": "grilling", "mode": "global" }
  ],
  "declined": [
    { "name": "caveman", "reason": "作废旧名", "since": "2026-11-07" }
  ]
}
```

registry **不登记消费者**：它不知道谁在用，也不需要知道。消费者清单若进中心仓，它就成了配置中心。

## 5. 投射规则

| registry 来源 | 目标 | 说明 |
|---|---|---|
| `public/` | 全局站点 | `targets: []` 时不铺 |
| `vendor/<pack>/` | 全局站点 | 只读，本地改动即 `drifted`（异常） |
| `forks/<name>@<variant>` | 全局站点 `<name>` | 同 name 只投一个变体，由 `active_forks` 决定 |
| `projects/<p>/` | 对应项目站点 | 只在该项目内投 |
| `local/` | 全局站点 | 本机独占，不提交、不投射到别处 |
| `requires[].mode = project` | 项目站点 | 引用例外，见 §6 |

- **项目定制走 `projects/<p>/`**：只对单个项目成立的改造用 `fork --project` 落成项目自有技能，注册表只负责投射与 `collect --project` 回收；多个项目各自定制天然共存。`forks/` 只留给需要 `active_forks` 选择的全局技能。
- **`project_only` 不参与全局投射**：`targetsGlobal()` 对它恒 false；项目写 `mode: global` 引用它时判 `broken-ref` 并提示改 `mode: project`。变体选择（`active_forks`）只决定项目站点拿到哪份，不产生全局副本。
- **一律拷贝，不用符号链接 / junction**：链接让哈希不稳定（drift 判定失真），Windows 上还需开发者模式或管理员，git 提交后跨机易碎。保留下来的技能一律是真实目录。
- 哈希前统一 CRLF → LF。
- 站点上不属于 registry 的技能：**不删除**，标 `orphan`，等人 `adopt` 或 `prune`。
- registry 管着但站点上已删的：标 `missing`，下次 `sync` 补回。
- **逐技能原子**：渲染到 `<site>/.skills/tmp/<name>-<ts>/` → 校验哈希 → 旧目录进快照 → 换入。中途崩了只留一个 tmp，**永不出现半写好的技能目录**。
- 内容一致（`identical`）时**不建快照、不改 `deployed_at`**：只有在 `state.json` 缺失该条记录时才补记一笔，补记也不追新 commit。
- 一个技能失败不中断其他技能；`sync` 非零退出并打逐技能汇总。**不做整轮回退**（没有事务日志，且回退会丢掉已成功的技能）。

## 6. 引用：项目怎么连上技能库

- **默认只声明、不投放。** `requires: [{name, mode}]`，`mode` 二值：
  - `global`（默认）：只校验全局已投射且来源匹配，**不写项目目录**。
  - `project`：拷贝到 `<项目>/.codebuddy/skills/<name>`，在项目 `state.json` 记账。用于项目要自足（clone 即得）、技能 `targets: []` 不铺全局、将来 CI。
- **不钉版本。** 引用总是跟随 `lock.json` 当前解析结果；`mode` 只决定文件落在哪，不冻结内容。
- **引用只读。** 项目内改动 → 该技能标 `drifted`；出口三个：`collect --to override` 收成覆盖层（所有站点生效）、`fork --project` 升格为项目自有（仅该项目）、`restore` / `sync --force` 丢弃。不带 `--to override` 时 `collect` 仍拒绝引用技能——默认不替人判断改动该给谁。
- **失效即报错。** 源被删 / 改名 → `broken-ref`：不删项目里的旧副本、不自动按 `aliases.json` 重链，`status` 打印别名候选，人工确认是重链还是转 fork。项目仍可运行，坏的是「下次 sync」。
- **同名硬冲突。** 同一项目内一个 `name` 只允许一份；项目自有技能与 `mode: project` 引用撞名 → 拒绝投射并报错，不按投射顺序覆盖。跨 scope 仍按 §3.1：项目遮蔽全局。
- **未声明的存在是 `orphan`**：不投射、也不删除，清理走 `prune`。
- **sync 的站点范围**：全局站点恒同步；cwd 落在某个项目内（向上找到 `.skills.json`）时，额外处理该项目站点。只有 `mode: global` 引用的项目不会被写出一份空的项目 `state.json`。

## 7. 覆盖层：本地定制怎么表达才不会丢

### 7.1 三分：覆盖层 / fork / rules

- **覆盖层**：声明式薄 delta，套在上游技能上，投射时渲染，仍然吃上游更新。
- **fork**：一整份自有拷贝，双向可改可回流，上游只当基线参考。
- **rules 文件**：旁路说明，纠正 agent 行为，不改技能正文。

优先级：能用 rules 表达的调整先用 rules；覆盖层只用于「必须改到技能正文」的场合，否则它会变成第二套规则系统。

**覆盖层与 fork 互斥**：同一个 `name` 上两者只能存在一种，同时存在 = 硬错，不猜、不自动选、不定优先级。跨机差异也不混搭：override 用 `only_on`，fork 用 `active_forks`；不允许「公司机 fork、家里机 override」。

不叠层（上游 → fork → override）的三条理由：`collect` 判不出改动归属；drift 归因要追两条记录链；fork 相对基线的 diff 会失去干净基线。

### 7.2 粒度：锚点串替换

```json
{
  "for": "vendor/matt-pocock/implement",
  "reason": "收尾审查走个人规范版 /my-code-review",
  "only_on": [],
  "edits": [
    {
      "file": "SKILL.md",
      "find": "Once done, use /code-review to review the work.",
      "replace": "Once done, use /my-code-review to review the work."
    }
  ]
}
```

- `find` 必须**精确命中且恰好一次**；同一技能允许多条 edits（可跨文件），每条仍须唯一命中。
- 不支持新增文件、删除文件、整文件替换 → 属于 fork 的领地。
- 不用统一 diff：为一行替换付出 `git apply` 加上下文行号的复杂度不值，Windows/CRLF 下更易碎。
- 关键收益：**失效检测是免费的**——锚点找不到就是「上游改了那一段」，是信号而非事故。整文件替换永远「应用成功」，会静默吞掉上游更新。
- 只对只读 scope（`public` / `vendor`）生效；fork / project 本身可改，不再套层。
- 回笼：`collect <name> --to override --reason <理由>` 从部署副本反推锚点编辑，按记录回放、与部署目录逐字节相同才写盘；新增/删除文件、整文件替换、锚点不唯一一律拒绝（那属于 fork）。已有记录要重写必须加 `--replace`。

### 7.3 失效语义

- 锚点未命中、或命中多次（歧义）→ `override-stale`。
- **拒绝投射该技能**（其它技能照常）：不写半成品、不静默丢定制、不用过期渲染。
- `status` 打印上游该区域的 diff 供人判断。
- 出口只有三个，全人工：**re-anchor**（改 `find`）/ **drop**（删覆盖）/ **fork**（转独立变体）。不自动重锚（锚点可能漂到别处改错行），不自动 fork（制造无人维护的副本）。

### 7.4 升格为 fork 的边界

- 触发（`status` 提示，不自动转）：改动表达不成锚点（新增/删除文件、整文件替换），或同一锚点连续 2 次 stale 后决定不再重锚。数量不是判据——三条锚得住的小改，比一条锚不住的整段重写更该留在覆盖层。
- 动作（粗粒度已定）：写进 `forks/<name>@<variant>/`、`derived_from` 指向当时的上游 commit、删除 `overrides/<name>/`、一个 commit。
- 方向是单向的：覆盖层是「我基本同意上游，只有这一处不同意」；fork 是「这份现在是我的了」。

### 7.5 第一个真实用例

`implement` 的那一行收进覆盖层，清掉两处无记录的手工补丁。`~/.codebuddy/rules/review-skill-routing.md` **保留**——它还覆盖 implement 之外的场景（用户直接要求「审一下这批改动」）；「npx 更新会覆盖回去」的解释并入 override 的 `reason`。

## 8. 采纳与撤销

### 8.1 采纳 = 只改归属，不改行为

入库只有三个去处：`public/`（跨项目复用）、`projects/<name>/`（只对本项目有意义但要跨机回环）、`vendor/<pack>`（第三方，必须带 `--upstream` 与 `--pinned`）。

### 8.2 判定：一道机械门 + 一个三选一

**门（`skills lint`，硬错，无 `--force`）：**

- 无盘符 / 绝对路径（`D:\`、`/d/`、`C:\Users\...`）
- 无本机专属路径（`~/.codebuddy/...`、个人规则目录、某台机器才有的缓存）
- 无用户名 / 主机名 / 内网域名 / 私有仓库 URL
- 无密钥模式（token、webhook、`API_KEY`）
- frontmatter 有 `name` + `description`，且 `name` 等于目录名

**人的判定只有一问：「离开本项目还成立吗？需要跨机吗？」**

| 答案 | 去处 |
|---|---|
| 跨项目有意义 | `public/` |
| 只对本项目有意义，但要跨机 | `projects/<name>/` |
| 只对本项目有意义，且只在这台机器 | 留在原地标 `orphan`，不入库 |

不做「可复用性 / 耦合度 / 维护成本」三项打分：三项都无法机械判定，只会把讨论拉长。维护成本由 `status` 事后暴露。

### 8.3 硬编码：就地改写，不参数化

- **不引入占位符渲染**（`{{project}}` 之类）——那是在覆盖层之外再造一套渲染，且会让 lint 形同虚设。
- 改写为相对表述：「当前仓库」「本项目的约定」「本项目根目录」。
- 改写后必须 `git diff` 人审；判据是**改完之后在新目录里还能跑**。
- 若某处必须依赖项目事实才能工作，那不是例外，是「它该去 `projects/`」的证据。

### 8.4 重名

- 同 scope 撞名 = 硬错。唯一出口 `--as <新名>` 或放弃；不自动加后缀、不静默覆盖。
- 跨 scope 撞名 = 允许，但必须 `--shadow` 显式确认，`skill.json` 记 `shadows`；没有这条记录就当冲突报错。

### 8.5 收尾三步

默认一起做完：技能进 registry → 项目 `.skills.json` 的 `requires` 加一条（`mode: global`）→ 删除项目里的副本。`--no-bind` 只入库、不动项目。`mode: project` 的自足需求由 `requires` 的 mode 表达，**不靠留一份副本实现**（双份必然 drift）。

### 8.6 原子性与提交

- 一次 adopt = **一个 commit**（`adopt: <name> from <project>`）。
- 前置：registry 工作区干净，否则拒绝——避免把无关改动卷进这次提交。
- 产物：技能目录、`skill.json`、项目 `.skills.json` 改写、`lock.json` 条目（仅 vendor）。
- `state.json` **不写**：等 `sync` 产生部署事实。
- 整组操作要么全做要么全不做；中途失败不得留下半入库的目录。
- adopt 前把项目原目录快照到 `<项目>/.skills/snapshots/adopt-<name>-<ts>/`。
- 一期**不做 `--all`**：批量会绕过人审，迁移用外层流程循环调用单个 adopt。

### 8.7 撤销（unadopt）：一条命令、四步、唯一真相源最后删

1. **项目侧还原**：从 `<项目>/.skills/snapshots/adopt-<name>-<ts>/` 放回副本，并从 `.skills.json` 的 `requires` 摘掉该条。
2. **删部署副本**：删掉它自己创建过的部署（`state.json` 有账的全局投射与 `mode: project` 副本），清对应 `state.json` 条目（含 `last_restore`）。
3. **registry 删除**：删技能目录 + `skill.json`；vendor 技能另删 `lock.json` 条目。
4. **一个 commit**（`unadopt: <name>`），正文写为什么撤。

顺序是硬约束：**不可逆的那一步永远最后做**。1–2 都是可重放的副本，任何中断点重跑都幂等（第 1 步先查「副本是否已还原」）；反过来先删 registry 会留下项目侧 `broken-ref` 假警报。

- 前置：registry 工作区干净 + 存在对应 adopt 快照。快照缺失即拒绝，除非显式 `--no-restore`（承认「这份技能就此消失」）。
- 删除比创建危险，默认打印计划并要求一次确认；`--yes` 跳过。
- `unadopt` **只对带 `adopted.from` 的技能生效**；自己写的 `public/` 技能要删就是 `git rm` 加 `sync`。
- 不承诺一键反做：要撤回就重新 `adopt`；registry 侧残留靠 `git revert`，项目侧由人对自己的仓负责。

## 9. 上游：检测、升级、留存

### 9.1 检测与升级分离

- **检测（check）** 只问不改，不写任何文件。
- **升级（upgrade）** 改 `lock.json`、重投、一个 commit。永远由人触发。

### 9.2 信号口径：tag 为准

- vendor 默认钉 **tag**（`resolved_ref` + `resolved_commit`）；跟 main 必须显式 `track: main`，且只对 vendor 可设。
- 理由：tag 是上游自认可的稳定点；main 两天一动，紧跟会让 `behind` 天天响、override 天天重渲染。
- **fork 也检测**：基线 commit 落后 → `baseline-behind`，只提示不阻断。

### 9.3 手段：`git ls-remote`

`git ls-remote --tags` 与 `refs/heads/main` 各一次，拿 tag→commit 映射与 main 头。无 API 配额、不依赖 gh 登录；离线时明确报「查不到」而非误报「最新」。

### 9.4 触发：只在分发时，惰性

- **不注册任何后台**：无计划任务、无 daemon、无 hook。
- 唯一在线点是 `sync`：先查一次（几百 ms），再投射。
- `status` **永不联网**，只读本机事实加上次检查快照 → 看板毫秒级、离线可用；「落后几个版本」带 `checked_at`（显示为「截至 10-31 检查」）。
- 保留 `skills check` 作为同一段逻辑的手动入口，`--offline` 强制跳过。
- 网络失败**不阻断分发**：打印「上游检查跳过（网络失败），按 v1.3.1 继续投射」。

### 9.5 提示形态

TTY 下二选一（默认 2）：

```text
上游 matt-pocock 有更新：v1.3.1 → v1.3.2（新增 1、删除 0、SKILL.md 变更 3）
  1) 更新中央库到 v1.3.2 并投射  2) 本次仍用 v1.3.1  [1/2] (默认 2)
```

- 选 1：改 `lock.json` → 重渲染覆盖层（锚点失配即 `override-stale` 并阻断该技能，其余照常）→ 逐技能原子换入 → 一个 commit。前置工作区干净；不干净则拒绝升级、退化为只提示。
- 选 2：不写任何东西，本次会话内不再追问。
- 非 TTY：只打印提示，按旧版本继续。
- **不做**「本次用新版但不动中央库」：`state.json` 的 commit 会与 `lock.json` 永久对不上，等于自造 drift。

### 9.6 改名 / 删除的识别

- 离线：靠 `aliases.json` 与目录存在性。
- 在线：`git ls-tree -r <最新 tag> -- skills/` 收一份 `SKILL.md` 路径集合，与 `skill_subset` 求差：消失 → `upstream-removed`，新出现但没装 → `upstream-added`。
- **改名不做自动推断**（tree 里看不出「改名」还是「删一个加一个」）：两者都报出来，人工在 `aliases.json` 登记后收敛。

### 9.7 检查结果落在哪

`~/.codebuddy/.skills/upstream.json`（本机、不提交）：`pack` / `checked_at` / `latest_ref` / `latest_commit` / `added[]` / `removed[]` / `changed_files`。它是**观测值**，随时过期，绝不写意图。

### 9.8 留存：registry git 历史加每版本一枚 tag

- **唯一留存形态是 registry 的 git 历史。** 每次升级 = 改 `lock.json`、替换 `vendor/<pack>/<skill>/` 内容、一个 commit，旧内容自然留在上一个 commit 里。
- 升级 commit 上打 **annotated tag** `vendor/<pack>@<ref>`（如 `vendor/matt-pocock@v1.3.2`）：它是「哪个 commit 对应哪一版」的索引，回滚靠它定位，不靠翻 `git log` 猜。
- **不做每版本目录**（`vendor/<pack>/<skill>@v1.3.1/`）：它会打破「name = 目录名 = 加载名」，让投射、覆盖锚点全部多一个版本维度，而省下的只是 git 本来就会做的事。
- **不维护上游裸库**：`~/.codebuddy/.skills-cache/<pack>/<ref>/` 降级为**取件缓存**，保留最近 3 个 ref，由取件时的 `ensurePackTree` 顺带裁剪（`prune` 不处理缓存）；它不参与任何判定，随时可删。
- 存储从不是约束：一个版本不到 1M，复杂度才是。

### 9.9 回滚 = 反向升级

```bash
skills upgrade <pack> [--to <ref>]
```

- 目标 ref 比当前新：普通升级。比当前旧：这就是回滚，同一个执行内核，自动往 `lock.json` 写 `hold`。
- ref 解析顺序：registry 里已有该 tag → 直接用；没有但本地 cache 有 → 用 cache 固化；都没有 → 联网取上游该 tag。上游不可达则**拒绝并明确报错**，不退化成「用最新版」。
- 粒度是 **pack 级**：26 个技能一起回，不做单技能混版本（`lock.json` 与 `content_hash` 都无法表达，而「v1.3 改坏了」现实中是整包体验问题）。
- 回滚同样触发覆盖层重渲染；为 v1.3 写的 override 回退后失配是正常结果，出口仍是 re-anchor / drop / fork。
- 前置与升级一致：工作区干净、一次一个 commit（`upgrade: matt-pocock v1.3.2 → v1.3.1 (hold)`）。
- 部署侧完全复用 §11：回滚前 `deploy` 快照、逐技能原子换入、`state.json` 只更新 `deployed_at` / `resolved_commit`，**不写 `last_restore`**（后者专属于「用快照兜底」）。

### 9.10 `held` 与 `behind`

| 条件 | 状态 | 告警 |
|---|---|---|
| `lock.hold` 存在 | `held` | 不告警，一行灰字「held at v1.3.1（上游已有 v1.3.2）」 |
| 无 `hold` 且 `resolved_ref != latest_ref` | `behind` | 照常告警 |

判定纯本地：`lock.json` 与 `upstream.json` 两边一比对。

### 9.11 上游消失

- **装过的版本 = git 里的永久副本**，不依赖上游存活。
- **没装过的版本上游一消失就永远拿不到**，明确接受：不为「任意历史版本可回」在每次升级时提交整包 tarball。
- 配套硬规则：**`vendor/` 路径的历史永不重写**——不 rebase、不 squash、不对 main 强推。否则「装过的版本」不再是副本。
- 能力边界写进文档：能回的是「装过的版本」加「上游可达时的任意 tag」。

### 9.12 `public/` 不打版本点

不加 sidecar `version`、不打 registry tag，git 历史就是版本历史。破坏性改动直接改或换名。版本控制的意义在**上游不可控**；刻意维护自有技能的版本号是给自己造维护成本。

## 10. 噪声治理

**噪声的根因是把整份快照复制进项目，而不是缺少一份豁免清单。**

- **`declined` 清单**记在项目 `.skills.json`（`name` + `reason` + `since`），跟着项目走。**无声明即不纳管**，不做全局豁免表——registry 是权威，不替项目记「我不管什么」。
- **`skills prune`**：
  - 缺省只列清单（dry-run），只有 `--apply` 才动手；
  - 默认动作是**清理**（移入 `<site>/.skills/trash/<ts>/`，可捞回），`--purge` 才是真删；
  - TTY 下二次确认，非 TTY 必须显式 `--yes`；回收区保留最近 3 批，不自动过期删除；
  - 快照是**硬前置**：整树一份 `<site>/.skills/snapshots/prune-<ts>/` 再动手；
  - `shadowed` 条目记在被遮蔽的那一份名下（`site: "global"`），但**要删的是项目里那份副本**：站在项目站点上跑时按项目部署目录定位处置；站在项目外不产出 `shadowed` 条目（不知道副本在哪，不猜）；
  - 命令只是人和 AI 的显式执行入口，**绝不自动触发**。AI 必须先出清单，由人拍板删还是清理。
- **`status` 三档告警**：`declined` 静默 → 普通 `orphan` 按项目一行计数 → `shadowed` 旧副本与 `zombie` 死名**逐条 warning**（只有这两种有害，必须点名）。
- **原则**：项目级技能目录的写权归 CLI（`mode: project` 引用、`adopt`、`prune` 的删移都由它执行），项目仓库不兜底、不存技能。

## 11. 快照、恢复与坏投射

### 11.1 一套布局，按站点落盘

```
<site>/.skills/snapshots/<reason>-<name>-<ts>/
```

`reason` 取 `adopt` / `deploy` / `restore`；整树清理允许无 `<name>`（`prune-<ts>`）。整目录拷贝，不做 diff——技能目录很小，而 diff 需要一份干净基线，基线本身正是被污染的东西。

- **快照永不进 registry 仓**：那里有 git，快照是重复，而且会把项目的原始专用文件塞进版本化的资产库。
- 保留：每个 `(site, name)` 保最近 **3** 份，新快照落地时修剪；另有 `skills snapshots list` / `gc --keep <n>`。不按时间过期（天数猜不准）。
- 原则：**凡有 git 的地方不存快照，凡没有 git 的地方（部署目录、项目副本）才存快照。**

### 11.2 坏投射：逐技能原子，不回退整轮

- 单技能投射原子（见 §5）。一个技能失败不中断其他技能，`sync` 非零退出并打逐技能汇总。
- 坏的那个**留在上一个已部署版本不动**：`override-stale` 不投射、不删除、不写过期的渲染；`broken-ref` 项目副本原样保留。
- 手工兜底：`skills restore <name> [--from <snapshot>]`，默认最近一份快照。

### 11.3 不建回滚日志

单用户单机，「谁」恒为本人；「为什么」只有人知道，强制 `--reason` 会退化成每次都填「修复」；部署事实已在 `state.json`，registry 动作已在 commit message 里。只保留一个覆盖式单值 `last_restore`。

### 11.4 四个动作、四个方向

| 动作 | 方向 | 语义 |
|---|---|---|
| `collect` | deploy → registry | 把部署目录的改动收进资产（`fork` / `project`，或 `--to override` 收成覆盖层） |
| `restore` | snapshot / registry → deploy | 用已知内容覆盖部署目录，丢弃本地改动 |
| `unadopt` | registry → 项目 | 改变**归属**，内容不变 |
| 撤销 fork | git 加 `sync` | `git rm -r forks/<name>@<variant>`、清 `active_forks`、`sync`（覆盖前自动快照） |

因此不加 `unfork` / `revert`：凡是「把内容改回去」都是 `restore`，凡是「删 registry 资产且项目侧还有残留」才是 `unadopt`，其余撤销一律 git 加 `sync` 组合。

`restore` 之后的状态词由内容裁决，不因「刚从快照恢复」就认回干净：恢复内容等于**当前**期望内容（registry 现状 + 覆盖层渲染）才是 `clean`；中心仓已经前进时如实报 `drifted`。

## 12. 命令面

```bash
# 分发
skills sync [--dry-run] [--force]              # 惰性查上游 → 逐技能原子投射
skills status [--json]                         # 永不联网；落盘 status.json
skills check [--offline]                       # 手动触发同一段检测逻辑
skills dashboard -o <path>                     # 生成自包含静态 HTML
skills lint <path>                             # adopt 的硬门；也用于入仓前自检

# 资产生命周期
skills adopt <path> --to public|projects/<n>|vendor/<pack> \
                    [--as <name>] [--shadow] [--no-bind] \
                    [--upstream <host/pack> --pinned <ref>]
skills unadopt <name> [--no-restore] [--yes]
skills fork <name> --as <variant> [--project] [--from <ref>]
skills collect [--project]                     # 仅 fork / project scope
skills collect <name> --to override --reason <文本> [--dry-run | --replace] [--project]

# 上游
skills upgrade <pack> [--to <ref>]             # 目标更旧即回滚，自动写 hold

# 兜底
skills restore <name> [--from <snapshot>]
skills snapshots list | gc --keep <n>
skills prune [--apply] [--purge] [--yes]
```

约束：

- `status` 离线、幂等、绝不联网；主动查上游只发生在 `sync` / `check`。`upgrade` 仅在中心仓与取件缓存都没有目标 ref 时按 `lock.repo_url` 回源取件（§9）。
- 会改 registry 的命令（`adopt` / `unadopt` / `upgrade`）前置条件都是**工作区干净加一次一个 commit**。
- 破坏性命令（`unadopt` / `prune`）默认打印计划并要求确认；非 TTY 必须显式 `--yes`。

## 13. 状态词与 `status.json` 契约

`skills status` 结束时落盘 `~/.codebuddy/.skills/status.json`（`--json` 同时打到 stdout）。**看板只读它，不读 `state.json`。**

```json
{
  "schema_version": 1,
  "generated_at": "...",
  "site": "global",
  "build": { "sha": "9dd7912", "built_at": "..." },
  "summary": { "clean": 20, "drifted": 1, "behind": 3, "held": 1, "orphans": 0 },
  "skills": [
    {
      "name": "implement",
      "site": "global",
      "scope": "vendor",
      "status": "overridden",
      "version": "1.3.2",
      "upstream": "matt-pocock",
      "pinned": "v1.3.2",
      "held_ref": null,
      "override": "overrides/implement/override.json",
      "adopted": null,
      "shadows": null,
      "last_sync": "...",
      "last_restore": null,
      "drift_files": []
    }
  ],
  "orphans": [{ "name": "caveman", "site": "global", "kind": "zombie" }],
  "declined": [{ "name": "legacy-x", "site": "mine", "reason": "作废旧名" }],
  "warnings": [{ "code": "shadowed-copy", "site": "mine", "name": "grilling", "message": "..." }],
  "snapshots": [{ "site": "global", "name": "implement", "reason": "deploy", "ts": "..." }],
  "last_clean_sync": { "at": "...", "commit": "..." },
  "projects": [
    {
      "project": "mine",
      "requires": [{ "name": "teach", "mode": "project", "resolved": true }],
      "broken_ref": [{ "name": "grilling", "alias_candidates": ["grilling-v2"] }],
      "shadowed": ["grilling"]
    }
  ]
}
```

- 状态词分两层（§0.4）：技能生命周期进 `skills[].status`（封闭枚举），库存异常进 `orphans[]` / `declined[]`。
- 稳定性承诺：**只增不删**；删字段或改语义升 major。
- 每个 `.skills.json` 的解析结果、`broken-ref`、`shadowed` 列表都在 `projects[]` 里，看板不需要自己算。
- `skills[]` 同时收全局与项目站点的受管技能，`skills[].site` 取 `global` 或项目名；同一个技能在两个站点各有一条记录。项目站点的 `mode: project` 引用与自有技能也在这里报生命周期词。
- `orphans[].kind` 封闭三值：`orphan` / `shadowed` / `zombie`；`declined` 单独成表，不进 `orphans[]`。
- `projects[].broken_ref[]` 的元素是对象 `{ "name": "...", "alias_candidates": ["..."] }`，`alias_candidates` 可为空数组；`declined` 只在顶层，不重复进项目视图。
- 部署事实 `state.json.skills[].origin`（§3.5）固定四种形状之一：`{ "type": "public|vendor|fork|local" }`、`{ "type": "override", "override": "overrides/<name>/override.json" }`、`{ "type": "project" }`、`{ "type": "reference" }`。status 不重复输出它；看板与 `collect` 按它判来源。

## 14. 技术栈落地

- **单包，非 monorepo**：一个 CLI、一个 `package.json`。
- **Node ≥ 22**，ESM（`"type": "module"`），`tsc` 构建到 `dist/`，源码在 `src/`。
- `engines: ">=22"` **只作提示**，不做启动硬校验、不做降级兼容。
- **零第三方依赖**：`fs` 加 `crypto` 加 `child_process` 足够。
- **不用 `npm link`**：本机 npm 全局 prefix 在 `C:\Program Files\nodejs`，link 等于往 Node 安装目录写 shim 且要管理员。改为在 `~/.local/bin` 放两个薄 shim（`skills` / `skills.cmd`，内容 `node <repo>/dist/cli.js`），由 `npm run shim` 生成。可删、可重生成、不碰系统目录，也不改全局 npm prefix。
- **防跑旧构建**：`--version` 与 `status` 首行都带 git sha 加 build 时间。
- shim 写死仓库绝对路径：仓库搬家后重跑 `npm run shim`；dist 缺失时报「dist 不存在，请 npm run build」，而不是 ENOENT。

### 14.1 配置一律 JSON

`skill.json` / `override.json` / `.skills.json` / `config.json` / `lock.json` / `state.json` / `upstream.json` / `status.json` / `aliases.json` 全是 JSON；YAML 依赖取消，「零第三方依赖」没有例外。

- 生态的分界线不是「JSON 还是 YAML」，而是**人写的声明偏 YAML，机器交换的产物偏 JSON**。这些文件作者是 AI，读者是 CLI 和看板，落在后半边。
- 维护成本的真实来源是手改，不是格式：这些文件由命令写（`adopt` / `prune` / `upgrade`），人和 AI 不手改；写盘固定 key 顺序与缩进，diff 才稳定。
- 代价（明说）：没有行内注释 → 用 `_note` 字段；多行锚点要转义换行。
- Markdown 继续承担散文（`SKILL.md` / `DESIGN.md`）。

### 14.2 已废弃的旧机制

`check_skills.py` **不迁移、不引用**。`skills lint` 只抄两条硬门：frontmatter 能被解析、作废旧名不得传播。体量预算、行宽、措辞纪律属于加载口径，不是分发正确性。

## 15. 迁移第一刀

**结论：全局 39 → 28。只留 26 个 mattpocock（vendor）加 `my-code-review` / `drill`（public），其余全删，不留墓碑。**

### 15.1 基线

基线直接钉 **v1.3.2**（本地现存是 v1.3.1，逐字节一致，跳过 1.3.1 → 1.3.2 的二次升级）。来源是本机取件缓存 `~/.codebuddy/.skills-cache/mattpocock/v1.3.2/`。

- 上游 v1.3.2 共 37 个技能，我们取其中 26 个；其余 11 个（`deprecated/`、`in-progress/`、`misc/` 下）按现有口径不纳管。
- 1.3.1 → 1.3.2 无删除、无改名，是实质修复，命中 `code-review` / `grilling` / `wayfinder` / `diagnosing-bugs` / `handoff` / `setup-matt-pocock-skills` / `tdd` 等。
- `implement` 的历史补丁**不再重新打**：改由覆盖层承载（§7.5），迁移后保持上游原文。
- 迁移完成后**重跑 `/setup-matt-pocock-skills`**，刷新 `docs/agents/issue-tracker.md`，把 1.3.2 的模板修正带进来。

### 15.2 删除清单

`~/.codebuddy/skills` 里 11 个：`readme-template` / `meoo-cli` / `tencent-meeting-mcp` / `git-commit` / `github-issues` / `ponytail` / `ponytail-audit` / `ponytail-debt` / `ponytail-gain` / `ponytail-help` / `ponytail-review`；外加只在 `~/.agents/skills` 的 `find-skills`。

- **不留墓碑**：不写 `aliases.json` 的 `deleted` 记录，旧名不进新模型。
- 现有的符号链接技能全在删除清单里，因此无需实体化；保留下来的技能一律是真实目录。
- `~/.agents/skills` **整体删除**：26 个 mattpocock 目录是 2026-07-13 的旧快照，已与全局不同步，不再作为权威源或上游缓存。

### 15.3 保留两个自有技能的落点

- `my-code-review` → `public/`（依赖 `~/.codebuddy/code-standards/`，该依赖不随技能搬）
- `drill` → `public/`（配合 teach 工作区；teach 仍按 §8.2 留在项目侧）

### 15.4 回滚基线（三条，分工不同）

| 手段 | 形态 | 用途 |
|---|---|---|
| 逃生舱 | `~/.codebuddy/skills.bak-20261107` 加 `~/.agents/skills.bak-20261107` 整目录 | 迁移前一次性，不进 git |
| 基线锚点 | registry tag `pre-migration` 加 `vendor/matt-pocock@v1.3.2` | 记录「纳管前是空的」与「第一版钉的是哪版」 |
| 细粒度 | 每技能快照 `<site>/.skills/snapshots/` | 此后每次覆盖前 |

不指望「git 历史单独能救本机目录」。

### 15.5 写文件的三条闸门

CLI 第一次真正写盘前，三条全过：

1. `status` 重建出的状态与磁盘实际一致（orphan / hash 不能认错）
2. `sync --dry-run` 的差异为空
3. 单技能 `restore` 演练成功

首次真实写入只允许落在 registry 管理的技能目录；`orphan` 一个不动。

### 15.6 四批，每批一个 commit，各自可 `git revert`

| 批次 | 内容 |
|---|---|
| ① | vendor 26 登记加投射（来源：v1.3.2 缓存） |
| ② | `my-code-review` / `drill` 入 `public/` |
| ③ | 删 11 个技能加移除 `~/.agents/skills` |
| ④ | `mine/.codebuddy/skills` 34 个僵尸 `prune`（先出 `--dry-run` 清单） |

### 15.7 范围与旧账

- **只做本机。** 其他机器等其项目接入后再单独做。
- 本机只有 `mine/.codebuddy/skills` 存 34 个僵尸快照；`huawei-health-bridge` / `flowable-plus` / `jw-zhyg-api` 本机不存在，按「另一台机器」处理，discover 跳过、不报错。
- `~/.codebuddy/skills-manifest.json` 与 `mine/.codebuddy/skills-lock.json` 先原样提交到 `docs/legacy/`，再删。

### 15.8 已知影响

- 删掉 `tencent-meeting-mcp` 后，腾讯会议相关能力从技能层消失。
- `git-commit` / `github-issues` 删除后，`/commit` 与 issue 增删改依赖模型原生能力与 `triage` / `to-tickets`。
- `~/.agents/skills` 删除后，若另有工具在读该路径会失配；本期按「CodeBuddy 单环境」前提处理。

## 16. 验收清单

- [x] `status` 全绿（2026-11-08 复核：29 clean + 1 overridden，warnings 0）：无 drift / behind / diverged / orphan；`held` 与 `baseline-behind` 属预期（迁移 runbook §2 第 ①–④ 批完成后，按 runbook §3.2 验收）
- [x] 站点清单与 registry 一致：39 → 28（26 vendor 加 2 public），后加 `tts-speak` 现为 29；`teach` 只存在项目站点
- [x] 回环：改一个 `fork` → `collect` → commit → 另一处 `sync` 可见（2026-11-08 沙箱演练：`fork tts-speak@drill` d3c6949 → 改部署副本 → `collect` ab7d0a6 → 另起一套 HOME + registry 副本 `sync`，marker 出现、`status` clean）
- [x] 引用：`mode: global` 不写项目目录；`mode: project` 拷进项目并记账；删源报 `broken-ref`（同日沙箱：`pr` 走 global 未落项目目录，`teach` 走 project 落盘且 `state.json` 记 `origin: vendor`；把源挪走 → `teach broken-ref`，还原 → clean）
- [x] 覆盖层：`implement` 的 `/my-code-review` 由 override 渲染；故意改坏锚点 → `override-stale` 且只阻断该技能（渲染与阻断行为由测试覆盖；真实 `implement` 的覆盖层在迁移 runbook §2 第 ① 批后登记，§3.2 验收）
- [x] 上游：`check` 不上网也能出结论（带 `checked_at`）；`sync` 离线不阻断；`upgrade --to v1.3.1` 写 `hold` 且 `status` 显示 `held`（同日：黑洞代理下 `check` 报「查不到」、退出 0、既有 `upstream.json` 一字未动；断网 `sync` 29 项全 `identical`；回滚写 `hold` 见 issue-14 的真机演练记录，今日复跑因 GitHub 443 超时未能重做）
- [x] 真调用：让 agent 实际跑一次 `teach` 与 `my-code-review`（迁移 runbook §6.7：无头会话各自报出 `## Teaching Workspace` 与 `## Process`）
- [x] 回滚演练：删投射目录 → `restore` → 技能可用；`prune --apply` 后能从 `trash/` 捞回（同日沙箱：`restore tts-speak` 从 `deploy-tts-speak-20261108T053801Z` 复原并写 `last_restore`；`prune --apply --yes` 把 `zombie-drill` 移入 `trash/20261108T053822Z/`，另留 `prune-20261108T053822Z` 整树快照）
- [x] `status.json` 能被看板直接读：`schema_version` 加全部枚举值都有实例（同日：`dashboard -o` 出 9.3 KB 自包含 HTML；lifecycle 真机实例 clean / drifted / missing / overridden / override-stale / broken-ref，`orphans` 三类 orphan / shadowed / zombie 齐；**behind / held / diverged / baseline-behind 仍只有测试覆盖**，见下方复核说明）

> 2026-11-08 复核（第二次）：上表九项全部勾上。新增的五项都是**可抛弃 HOME + registry 副本**里的真机演练
> （真实二进制、真实文件系统），不是测试覆盖，记录见迁移 runbook §6.11。
>
> 两点仍然如实记着：
> 1. `upgrade --to v1.3.1` 写 `hold` 今日没重跑成——GitHub 443 连不上；勾选依据是 issue-14 那次真机演练。
> 2. `behind` / `held` / `diverged` / `baseline-behind` 四个枚举仍无真机实例，只有测试。它们是「上游观测」与
>    「锁漂移」两个分支的产物，造实例要先有真上游或真锁漂移。
>
> 演练中还撞到一个新缺陷：`collect --to override` 在 CRLF 部署副本上必然拒绝（渲染按 LF 回放，逐字节比对
> 不过），见 `.scratch/issue-15-collect-override-crlf.md`。

## 17. 已知未定

无未定项。原三项（override → fork 升格的落盘细节、`orphans[].kind` 取值全集、`projects[]` 字段全集）已定稿，分别落在 §7.4 / §9 / §13。

## 18. 已排除（本期不做，后续期另议）

- WorkBuddy 支持（两个环境可能不一致）
- 多机叠加：`同一中心仓 + 不同 profile` 的形态
- 项目 clone 到另一台机器后 `mode: project` 引用的恢复
- 技能之间相互依赖
- `aliases.json` 的自动改名推断（人工登记）
- 三方自动合并、每版本目录、上游裸库镜像
- `unhold` / `rollback` / `unfork` / `revert` 命令（用 `upgrade --to` 与 git 加 `sync` 组合替代）
- `adopt --all`
