# src 约定

后续每张票只加「命令模块 + 测试文件」，不改这里的骨架。先读完本页再动手。

## 文件布局

```
src/
├── cli.ts                 入口：全局选项、命令分发、退出码。没有业务逻辑
├── version.ts             构建号与构建时间（读取构建期生成的文件）
├── commands/
│   ├── index.ts           命令注册表（生成产物，勿手改；见 `docs/contracts/commands.md`）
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
│   ├── ownership.ts       项目站点上「这条记录归谁」的判定（deploy / collect 共用）
│   ├── local-files.ts     state.json / aliases.json / lock.json / .skills.json 读取
│   ├── status.ts          只读盘点与 status.json 契约
│   ├── override.ts        覆盖层记录读取与锚点渲染（见 `docs/contracts/override.md`）
│   ├── deploy.ts          全局站点投射：差异规划、原子换入、state.json 记账（见 `docs/contracts/sync.md`）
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

2. **不要手改 `commands/index.ts`**：它由 `scripts/gen-commands-index.mjs` 按
   `docs/contracts/commands.md` 的顺序生成，顺序即帮助顺序。要新增顶层动词（当前命令面封闭，见该表）
   先改契约表；目录与契约表不一致时 `npm run build` 直接失败。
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

## 各票定稿的契约

跨票共享的字段与语义按票拆到 `docs/contracts/`，各票只改自己那一份，**不要再往本页追加章节**：

| 契约 | 文件 | 定稿票 |
|---|---|---|
| 命令面（动词与帮助顺序） | [`commands.md`](../docs/contracts/commands.md) | 全体 |
| status 与 `status.json` | [`status.md`](../docs/contracts/status.md) | #16 |
| 覆盖层渲染 | [`override.md`](../docs/contracts/override.md) | #17 |
| sync 与 `state.json` | [`sync.md`](../docs/contracts/sync.md) | #18 |
| 上游观测与升级 | [`upstream.md`](../docs/contracts/upstream.md) | #19 |
| lint 与 adopt | [`adopt.md`](../docs/contracts/adopt.md) | #21 |
| fork 与 collect | [`fork-collect.md`](../docs/contracts/fork-collect.md) | #23 |
| dashboard | [`dashboard.md`](../docs/contracts/dashboard.md) | #26 |

改契约的流程见 `docs/contracts/README.md`。
