# src 约定

后续每张票只加「命令模块 + 测试文件」，不改这里的骨架。先读完本页再动手。

## 文件布局

```
src/
├── cli.ts                 入口：全局选项、命令分发、退出码。没有业务逻辑
├── version.ts             构建号与构建时间（读取构建期生成的文件）
├── commands/
│   ├── index.ts           命令注册表，顺序即帮助顺序；唯一需要改的注册点
│   └── types.ts           Command / CommandContext
├── lib/
│   ├── errors.ts          CliError / UsageError + 退出码常量
│   ├── args.ts            parseFlags：手写参数解析
│   ├── order.ts           compareKeys：码点序比较，排序一律走它
│   ├── registry-root.ts   中心仓路径解析与 .git 拷贝过滤（四个命令共用）
│   ├── json.ts            stringifyJson / readJsonFile / writeJsonFile（tmp + rename）
│   ├── git.ts             runGit / isGitRepository / isWorkingTreeClean /
│   │                      shortHeadSha / requireCleanRegistry
│   ├── home.ts            homeDir：HOME → USERPROFILE → os.homedir
│   ├── registry.ts        中心仓五类来源扫描与按 name 建索引
│   ├── local-files.ts     state.json / aliases.json / lock.json / .skills.json 读取
│   ├── status.ts          只读盘点与 status.json 契约
│   ├── override.ts        覆盖层记录读取与锚点渲染（见「T03 约定」）
│   ├── deploy.ts          全局站点投射：差异规划、原子换入、state.json 记账（见「T04 约定」）
│   ├── snapshot.ts        快照命名、整目录拷贝与按 (站点, 技能) 保留最近三份
│   ├── upstream.ts        上游观测（ls-remote、tag 语义序、upstream.json、取件缓存）
│   ├── pack-upgrade.ts    升级/回滚内核：取件、方向判定、改 lock、替换 vendor、提交与注记 tag
│   └── upstream-probe.ts  上游检查缝隙：sync 开头调用，dry-run 不写盘
└── generated/build-info.ts 由 scripts/build.mjs 在构建时写入，gitignore
```

## 加一条命令

1. 新建 `src/commands/<verb>.ts`，默认导出或导出 `command`：

   ```ts
   import type { Command } from "./types.js";

   export const command: Command = {
     name: "status",
     summary: "只读盘点本机技能状态并落盘 status.json",
     async run({ argv, json }) {
       const { flags, positionals } = parseFlags(argv, { booleans: ["offline"] });
       // ...
       return EXIT_OK;
     },
   };
   ```

2. 在 `commands/index.ts` 的 `COMMANDS` 里按帮助顺序登记这条命令，**不要新增动词**：命令面固定为
   `sync / status / check / dashboard / lint / adopt / unadopt / fork / collect / upgrade / restore / snapshots / prune`。
3. 子命令（如 `snapshots list|gc`）用 `positionals[0]` 分派，不新增顶层命令。

## 退出码与输出通道

| 码 | 含义 |
|---|---|
| 0 | 成功，或用户主动中止（例如回答「本次仍用旧版」） |
| 1 | 失败或阻断：部分技能投射失败、覆盖层失配、引用失效、机械检查不通过、前置条件不满足 |
| 2 | 用法错误：未知命令、未知选项、缺少取值、缺少命令 |

- 抛 `UsageError` → 2；抛 `CliError(message)` → 1；两者都只打印 message，不打印堆栈。
- 人类可读摘要走 stdout；告警与错误走 stderr。
- `--json` 时 stdout 只允许 JSON，不得混入人类文案（文案改走 stderr）。
- `status` 是诊断命令，恒返回 0（用法错误除外）。

## JSON 读写

所有写盘一律走 `lib/json.ts`，不要直接 `writeFileSync(JSON.stringify(...))`：

- key 递归按字母序，键顺序与对象构造顺序无关；
- 两空格缩进，末尾一个换行，不产生 CRLF；
- 同一内容写多少次字节完全一致（git diff 只包含真实变化）。

读取用 `readJsonFile`，它会去掉 BOM 并对坏 JSON 给出带路径的错误。

## git 前置检查

会改中心仓的三个命令（`adopt` / `unadopt` / `upgrade`）开头必须调用：

```ts
requireCleanRegistry(registryRoot);
```

不是 git 仓库或工作区不干净时它抛 `CliError`（退出 1），信息里说清原因与路径。
提交由命令自己发起（`runGit(["commit", ...])`），不要让人代劳。

## 构建信息

`scripts/build.mjs` 在 `tsc` 之前把 7 位 git sha 与 ISO 构建时间写进
`src/generated/build-info.ts`（gitignore），随产物编进 `dist/`。`--version` 与后续 `status` 首行都读它，
用来确认跑的不是旧构建。源码树里缺这个文件是正常的，`npm run build` 会生成。

## 测试

- 唯一缝隙：`npm test` 先构建，再以子进程运行 `dist/cli.js`，断言退出码、stdout/stderr、磁盘终态、git 历史。
  **测试不 import 任何 src 模块**，内部重构不破测试。
- 测试用 TypeScript 写，`tsconfig.test.json` 编到 `.test-dist/`，跑
  `node --test ".test-dist/test/**/*.test.js"`。
- 每个测试自建一个世界：

  ```ts
  test("...", (t) => {
    const world = createWorld();   // test/helpers/world.ts
    t.after(() => world.dispose());

    world.run(["status"]);                 // 子进程跑 dist/cli.js，cwd 默认中心仓
    world.runToFile(args, path);           // stdout 直接落盘，断言字节
    world.runNode(SHIM_SCRIPT, []);        // 构建期脚本同样按进程边界对待
  });
  ```

  世界里有：临时 `home`（全局站点 / 元数据 / 取件缓存 / bin 目录都在内）、`registry`（git 仓库 + 干净基线）、
  `project`、本地 `upstream`（带 v1.0.0 / v1.1.0 的 git 仓库）。`world.env()` 同时把 `HOME` 与
  `USERPROFILE` 指向临时主目录，测试之间零共享状态。
- 断言只写外部行为：退出码、JSON 字段取值、文件树终态、git 历史。人类文案只断言关键子串。
- 时间戳只断言存在与先后，不断言具体值；比较文件内容前把 CRLF 归一为 LF。

## 启动器

`npm run shim` 在 `~\.local\bin` 生成 `skills`（POSIX sh）与 `skills.cmd` 两个薄壳，写死仓库绝对路径，
内容固定所以可重复生成。产物缺失时薄壳打印 `npm run build` 提示并以 1 退出，不吐 ENOENT 堆栈。
仓库搬家后重跑 `npm run shim`；不要用 `npm link`（会往 Node 安装目录写 shim 且要管理员）。

## status（T02 定稿）

- 站点解析：全局站点取 `config.json.targets["codebuddy-global"]`（缺省 `~/.codebuddy/skills`），元数据恒为 `~/.codebuddy/.skills/`；项目站点靠 cwd 向上找 `.skills.json` 得到项目根，部署目录 `<项目>/.codebuddy/skills`、元数据 `<项目>/.skills`。**不扫描全盘项目**；cwd 不在项目内时只报告全局站点。全局站点恒报告。
- 只读与落盘：status 只写元数据目录下的 `status.json`；有项目上下文时全局与项目元数据目录各写一份，内容一致。绝不写中心仓、绝不联网。
- 生命周期本票只产出 `clean` / `drifted` / `missing`：`state.json` 或其中某条记录缺失一律视为未部署 → `missing`，即使目录仍在盘上。其余七个词已在 `summary` 里保留计数位，后续票只补输入、不改契约。
- drift 判定：按 `state.json` 的 `rendered_sha256` 比较逐文件 sha256（CRLF→LF 归一）；记录里没有哈希时退回中心仓源文件哈希；部署目录多出文件也算 drift。
- 库存异常优先级：`declined` 静默并单独成表 → `zombie`（aliases.json 标 deleted）→ `shadowed`（项目站点同名副本遮蔽全局副本）→ `orphan`。被遮蔽的全局副本不进 `skills[]`，只进 `orphans[]` 与 `warnings[]`。
- 撞名：同一 scope 内直接抛错退出 1；跨 scope 只有两类合法——项目站点遮蔽全局、活跃 fork 替换上游同名技能。同一全局站点上 public / vendor / local 重名按配置错误报错。
- `aliases.json` 形状：`{ "schema_version": 1, "aliases": { "<旧名>": { "to": "<新名>" } | { "deleted": true } } }`。
- 快照目录命名 `<reason>-<name>-<ts>`（`prune-<ts>` 没有 name），ts 用 `YYYYMMDDTHHMMSSZ`；解析不了的目录不进 `snapshots[]`。
- `summary.orphans` 是 `orphans[]` 的条目总数（含 orphan / shadowed / zombie 三种 kind），看板直接显示。
- 上游字段：`version` / `pinned` / `held_ref` 以 `lock.json` 为权威，`skill.json.pinned` 只在 lock 缺失时兜底。
- 告警三档：人类摘要走 stdout，告警走 stderr；`--json` 时 stdout 只有 JSON，告警仍在 stderr。
- 坏记录降级：`state.json` / `lock.json` / `aliases.json` / `.skills.json` 解析失败时，status 记一条
  `unreadable-record` 告警（点名文件）并按「没有该记录」继续盘点，整体仍退出 0。

## T03 约定（覆盖层渲染）

记录固定 `overrides/<name>/override.json`，形如
`{ for, reason, only_on, edits: [{ file, find, replace }] }`；只对 `public` / `vendor` 生效，
`fork` / `project` 上出现记录是配置错误（status 退出 1）。同一 name 上覆盖层与 fork 同时存在同理硬错，不猜优先级。

渲染语义：逐条 edit 对目标文件做**字面串替换**，每条必须恰好命中一次；多条 edit 按数组顺序累加（可跨文件）。
任一 edit 未命中或命中多次 → 整体失配，不产出任何渲染内容。读文件时 CRLF 归一为 LF，键是技能目录相对路径（`/` 分隔）。

T04（投射）直接调用 `src/lib/override.ts`，不要自己再实现一遍：

```ts
readOverrides(registryRoot: string | null): Map<string, OverrideRecord>
overrideAppliesOn(record: OverrideRecord, target: string): boolean   // only_on 为空 = 全站点
assertOverrideScopes(overrides, index): void   // fork/project 冲突硬错，sync 也须先调它
renderOverride(skill: { name: string; dir: string }, record: OverrideRecord): OverrideRenderResult
// ok: true  → { files: Map<string, Buffer>, changed_files, source_sha256, rendered_sha256 }
//             files 里未命中 edit 的文件是原始字节（二进制附件不经字符串），命中 edit 的按新文本
// ok: false → { diagnostics }（无内容：不投射、不删除、保留上一个已部署版本）
```

status 侧的判定：失配 → `override-stale`（留在 `skills[]`，人类输出给文件名 + 行号 + 近似锚点上下文，
stderr 加一条 `override-stale` 告警）；套用成功且部署内容等于 `rendered_sha256` → `overridden`；
套用成功但部署内容不同 → 沿用 T02 的 drifted/clean 口径。`only_on` 不含当前 target 时按「无覆盖层」处理，不判 stale。

## T04 约定（sync 全局投射）

- 范围：只投全局站点。`public` / `vendor` / 活跃 `fork` / `local` 进全局；`projects/` 与 `requires` 留给 T06。
  `skill.json.targets` 不含 `codebuddy-global` 的技能不铺。
- 差异四类（封闭）：`missing` / `updated` / `identical` / `blocked`。执行期失败不新增第五类：
  `skills[].kind` 保留计划分类，`skills[].error` 非空，人类输出显示 `failed`。
- 顺序固定，逐技能：渲染到 `<site>/.skills/tmp/<name>-<ts>/` → 逐文件 sha256 校验渲染结果 →
  既有目标整目录复制进 `<site>/.skills/snapshots/deploy-<name>-<ts>/` → 删除目标 → 换入目标。
  换入统一走 `lib/fs-move.ts`：同卷 rename，跨卷（EXDEV）退回复制 + 删源；任何失败且目标已被删时
  先从快照原样放回再抛 CliError（首次部署没有快照，就如实说「站点保持为空」）。restore 用同一个助手。
  测试缝：`SKILLS_TEST_RENAME_FAIL=<errno>` 让换入按该 errno 失败（EXDEV 走跨卷回退，其它值走失败 + 回滚），
  该注入只服务测试，生产不要设置。
- 目标位置是符号链接（含 junction）或不是目录：`blocked`（目标不是真实目录），不跟随、不删除，退出 1。
- `identical` 零写入：不建快照、不改 `deployed_at` 与 `resolved_commit`；只有记录缺失或哈希过期时才补记账。
- `blocked` 不投射、不删除、不写渲染：覆盖层失配保留上一个已部署版本，其它技能照常。
- 覆盖层与 fork/项目同名属配置错误：规划前调用 `assertOverrideScopes` 直接退出 1，整轮不写盘。
- `--force` 只影响只读 scope（`public` / `vendor`）的本地改动：默认 `blocked` 并提示，带 `--force` 先快照再覆盖。
  `fork` / `local` 的本地改动本来就允许被覆盖，同样先快照。
- `--dry-run` 只打印清单与退出码，不写任何字节（不建元数据目录、不建临时目录）。
- 退出码：有 `blocked` 或执行失败 → 1；否则 0。逐技能结果走 stderr，人类摘要走 stdout；`--json` 时 stdout 只有结果对象。
- 快照保留：每个 (站点, 技能) 最近 3 份，新快照落地后按目录名时间序修剪。快照永不进中心仓。
- `probeUpstream({ registryRoot, dry_run })` 在 sync 开头调用（`dry_run` 标明本轮是否 dry-run，T05 必须据此不写盘）；
  抛错时打印「上游检查跳过，按当前钉的版本继续」并继续。测试缝：`SKILLS_UPSTREAM_PROBE=throw`。

### state.json 条目（T04 写入的字段）

```json
{
  "target": "codebuddy-global",
  "path": "<部署目录>/<name>",
  "owner": "<pack>/<name> | null",
  "origin": { "type": "public|vendor|fork|local" }
            | { "type": "override", "override": "overrides/<name>/override.json" },
  "resolved_commit": "<中心仓 HEAD 的 7 位短 sha> | null",
  "deployed_at": "<ISO>",
  "deployed_files": ["SKILL.md"],
  "source_sha256": { "SKILL.md": "sha256:..." },
  "rendered_sha256": { "SKILL.md": "sha256:..." },
  "last_restore": null
}
```

无覆盖层时 `source_sha256` 与 `rendered_sha256` 相同；正常部署把 `last_restore` 置空，`identical` 修补时保留。
`last_clean_sync` 只在整轮无 blocked/失败且确实有写入（或此前没有记录）时更新。

## T05 约定（上游观测、held/behind、upgrade 与回滚）

- 观测文件：`~/.codebuddy/.skills/upstream.json`，形状
  `{ schema_version: 1, packs: { <pack>: { checked_at, latest_ref, latest_commit, added[], removed[], changed_files } } }`。
  它只是观测值：不提交、不写意图，随时过期；status 只读它，永不联网。
- `check [--offline]`：每个包各跑一次 `git ls-remote --tags` 与 `git ls-remote <url> refs/heads/main`，
  均带 10s 超时并关闭交互式凭据提示。任一失败 → stderr「查不到」并以 1 退出，**绝不把失败写成「最新」**；
  成功观测按包合并进 upstream.json（失败包保留旧观测）。
- `--offline` 只读已有观测，不联网、不改字节；没有观测的包打印「无观测」，退出 0。
- `latest_ref` 选取：tag 名能解析成 `vX.Y.Z`（也接受 `X.Y.Z`）的里面取版本最高者，语义序比较、预发布低于正式；
  没有任何版本 tag 时退回主干头，`latest_ref: "main"`、`latest_commit` 取 `refs/heads/main`。
- `added` / `removed`：上游树里的技能名与 `lock.skill_subset` 求差；`changed_files` 是 subset 里上游这一侧
  与中心仓 vendor 内容不同的文件数（本地多出来的文件不算）。取树走 `~/.codebuddy/.skills-cache/<pack>/<ref>/`，
  缓存保留最近 3 个 ref，只做取件、不参与任何判定，随时可删。
- status 的四个上游词里，`held` 只看 `lock.hold`，其余三个必须同时有 `upstream.json` 观测：
  - `held`：`lock.hold` 存在即为 held，**不需要观测**；不告警，人类输出一行 `held at <ref>`，
    有观测时补成 `held at <ref>（上游已有 <latest>）`。
  - `behind`：无 hold 且 `resolved_ref != latest_ref`；stderr 告警 `<name> 落后上游（旧 → 新）`。
  - `diverged`：drifted 且 behind。
  - `baseline-behind`：fork 的 `derived_from.commit` 与上游最新 commit 不同；只提示、不告警不阻断。
  - 优先级：override-stale > held > behind/diverged > overridden/drifted/clean；missing 不被 behind 覆盖。
- `upgrade <pack> [--to <ref>]`：`--to` 缺省时用最近观测的 `latest_ref`（没有观测就先联机 check 一次）。
  ref 解析顺序固定：**中心仓已有注记 tag `vendor/<pack>@<ref>` → 本地取件缓存 → 联机取上游**；三者皆无 → 退出 1
  并报「拿不到 <pack>@<ref>」，绝不退化成最新版。
- 方向判定：目标 commit 是当前 commit 的祖先 → 回滚（自动写 `lock.hold = { ref, since: YYYY-MM-DD }`）；
  当前是目标的祖先 → 升级，**升级一律清空 hold**（离开被 hold 的旧版本就是解除停留，不依赖观测）。
  仓库不可用或提交不在浅克隆里时退回版本号比较，两者都不成立就拒绝并说明。
- 一次 upgrade = 改 lock（`version` / `resolved_ref` / `resolved_commit` / `content_hash`，`skill_subset` 保持）+
  只替换 `vendor/<pack>/<skill_subset>` + 复用 sync 内核投射（不再重复探针）+ 一个 commit +
  在升级 commit 上打注记 tag `vendor/<pack>@<ref>`（注记里带 `upstream-commit: <sha>`，回滚不必联网）。
  提交信息 `upgrade: <pack> <旧> → <新>`，回滚追加 ` (hold)`；目标与当前相同则 noop，不产生提交。
- 前置 `requireCleanRegistry`：工作区不干净直接退出 1，一个字节都不写；提交失败报「已落盘但未提交」。
- sync 的上游缝（`lib/upstream-probe.ts`）：开头检查一次，`--dry-run` 只读已有观测、不联网不写盘；
  网络失败抛给 sync，打印「上游检查跳过（网络失败），按当前钉的版本继续」并照常投射；
  有更新时非 TTY 只打印提示并按旧版继续，TTY 下二选一（默认仍用旧版，选 1 走 upgrade 内核）。
## T07 约定（lint 与 adopt）

- `lint <path>` 六类硬错，任一命中退出 1 并逐条打印 `文件:行号 规则 说明`；没有 `--force`，未知选项即用法错误 2。
  六类：绝对路径（盘符、`/d/`、常见 POSIX 根）、本机专属路径（`~/`、`.skills-cache`、`.codebuddy/`）、
  用户名/主机名/内网地址（SSH URL、内网 TLD、RFC1918、`DESKTOP-` 主机名）、密钥模式（`sk-`、`ghp_`、`AKIA`、
  `key=value` 长串）、缺 frontmatter 或缺 name/description、frontmatter name 与目录名不一致。
  `src/lib/lint.ts` 是唯一实现，adopt 复用同一函数（不另写一套门）。
- `adopt <path> --to public|projects/<n>|vendor/<pack>`：先 `requireCleanRegistry`，再按源目录名跑 lint，然后
  同 scope 撞名（含目标目录已存在）拒绝、跨 scope 撞名必须 `--shadow`（把 `{name, scope}` 写进 `skill.json.shadows`）。
- 默认三件事同一次完成：拷进 registry（`skill.json` 记 `scope`/`adopted.from`）、项目 `.skills.json` 的
  `requires` 加 `{name, mode: "global"}`（缺文件则建，含 `project`）、删项目副本；`--no-bind` 只入库。
  采纳前用 `createSnapshot(metaDir, "adopt", name, dir)` 落 `adopt-<name>-<ts>`，T08 靠它还原。
- vendor 必须带 `--upstream <host/pack>` 与 `--pinned <ref>`（缺即用法错误 2），`lock.json` 条目由
  `repo_url = https://<host/pack>`、逐文件哈希合成的 `content_hash`、`skill_subset` 组成。
- 一个采纳一个 commit（`adopt: <name> from <project>`）；提交失败不回滚，报「文件已落盘未提交」，重跑按
  `skill.json.adopted.from` 识别为续做。

## T09 约定（fork 与 collect）

- `fork <name> --as <variant> [--project] [--from <ref>]`：整份拷贝到 `forks/<name>@<variant>/`（`--project` 落
  `projects/<project>/<name>/`，scope 为 `project`）。来源按优先级：中心仓的 `public` / `vendor` 目录 → 全局站点已部署内容。
  `--as` 缺失是用法错误 2；变体名只进目录名，投射名仍是 `<name>`。
- `skill.json` 固定五项：`scope` / `upstream` / `pinned` / `derived_from` / `only_on` / `targets`。
  `derived_from = { package, commit, ref }`：`commit` 取 lock 里的完整 commit（无锁时退回中心仓 HEAD），`ref` 只供人读，
  `--from` 只改 `ref` 不改 `commit`。
- 非 `--project` 的 fork 在提交成功后把本机 `config.json` 的 `active_forks[name]` 指到新变体：否则新变体永远轮不到投射。
  两个变体可以并存于 `forks/`，但部署目录里同名只出现一份。
- 覆盖层升格：有 `overrides/<name>/override.json` 时，fork 的内容取**渲染后**的文件（定制固化进新拷贝），随后整目录删除
  `overrides/<name>/`，与文件改动同一个 commit（`fork: <name>@<variant> (from override)`），不留两份定制。渲染失配时拒绝升格并
  打印诊断（升格会静默丢掉定制）。升格完成后覆盖层与 fork 的互斥硬错自然不再触发。
- 一次 fork 一个 commit，模板 `fork: <name>@<variant>`；提交失败不回滚，报「文件已落盘未提交」。
- `collect [<name>] [--project]`：只对 `fork`（全局站点）与 `project`（项目站点，配合 `--project`）生效。显式点名引用技能一律
  报错退出 1，提示「引用只读，改请 fork」；不带名字时只检查有改动的技能，安静跳过引用，但有改动的引用同样报错。
  项目站点上「引用副本」与「项目自有技能」同名同形，靠 `state.json` 的 `origin.type` 区分（T06）：只有 `project` 可收回，
  `public` / `vendor` / `fork` / `local` / `override` 一律按引用处理；`origin.type === "project"` 但 `target` 不带
  `project:` 前缀的记录同样不收回（它不属于项目站点）；无 origin 的旧记录交给 `registry.projects` 判定。
- 比对口径：`state.json` 的 `rendered_sha256` 与部署目录逐文件哈希（CRLF→LF）求差；无改动即 `collect` 空操作。
- 收进时整份替换 registry 技能目录，但 `skill.json` 保留 registry 那份（意图权威不进部署回流）。一个技能一个 commit，模板
  `collect: <name>`；收完回写该技能的 `source_sha256` / `rendered_sha256` / `resolved_commit`，status 随即回到 `clean`。

## dashboard（T12 定稿）

- 输入：只读全局站点元数据目录的 `status.json`（`~/.codebuddy/.skills/status.json`），不读 `state.json`、不读中心仓、不联网。
- 输出：`-o <path>` 必填，不提供默认路径；缺 `-o` 抛 `UsageError`（退出 2）。父目录不存在时自动创建。
- 页面：单文件 HTML，样式内联；无 `<script>` / `<link>` / `http(s)` 外链，断网可看。所有文本（技能名、原因、上游字段）一律 HTML 转义。
- 确定性：不读当前时间，生成时间取自 `status.json` 的 `generated_at`；同一输入重复生成字节一致。
- 内容：顶部构建 sha 与生成时间；`summary` 的十个生命周期计数加 orphans；技能按生命周期分组列出 name / scope / status / version / upstream / pinned / drift_files；库存异常与 declined 分表；告警三档（declined 静默、普通 orphan 按站点一行计数、shadowed 与 zombie 逐条点名）。
- `status.json` 缺失或不是合法 JSON：抛 `CliError`（退出 1），提示先运行 `skills status`，不打印堆栈。
- 可选字段缺失按空态渲染，不崩；未知生命周期词不进分组。
