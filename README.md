# skills-registry

CodeBuddy 单环境下的技能资产库：中心仓是唯一真相源，按需分发到全局与项目，本地定制有承载，上游更新可发现、升级由人触发。

## 为什么

`~/.codebuddy/skills` 里混着三方技能、自有技能和项目副本，没有分发与回退机制：技能版本漂移、定制无处安放、哪份是谁管的说不清。
纯拷贝会让项目里攒下整批僵尸快照，手工改上游文件则在下一次更新时静默丢失。

## 从零构建

前置：Node ≥ 22 与 git。零第三方运行时依赖。换一台机器就一条命令：

```bash
git clone <仓库> && cd skills-registry
npm run init    # 依赖 → 构建 → 启动器 → 本机配置 → 盘点 → 投射
```

`npm run init` 幂等，重跑只补缺的部分；`--dry-run` 先看计划，`--no-sync` 只准备不投射，
`--force` 才允许覆盖已存在的本机配置。检测到 drifted 时它不投射，把判断留给人。
手工等价步骤、每步期望输出与否决条件见 [docs/onboarding.md](docs/onboarding.md)。

把 `~/.local/bin` 加进 PATH 后即可直接运行 `skills`。启动器写死仓库绝对路径、可删可重生成；仓库搬家后重跑
`npm run shim`。不要用 `npm link`（会往 Node 安装目录写 shim 且需要管理员权限）。

验证构建不是旧的：

```bash
skills --version   # skills <7 位 sha> (built <ISO 时间>)
```

首次使用先写本机配置 `~/.codebuddy/.skills/config.json`（不提交）：

```json
{
  "registry": "~/path/to/skills-registry",
  "targets": { "codebuddy-global": "~/.codebuddy/skills" },
  "active_forks": {}
}
```

然后 `skills status`：它把磁盘事实算成状态契约并落盘 `~/.codebuddy/.skills/status.json`，不需要联网。

## 命令面

十三条，一条只做一件事；`skills --help` 打印同一份清单。

| 命令 | 作用 |
|---|---|
| `skills sync [--dry-run] [--force]` | 惰性查上游，逐技能原子投射到站点；覆盖前留快照 |
| `skills status [--json]` | 只读盘点本机状态，落盘 `status.json`；永不联网 |
| `skills check [--offline]` | 手动检查上游并写观测快照；`--offline` 只读已有观测 |
| `skills dashboard -o <path>` | 由 `status.json` 生成自包含静态 HTML |
| `skills lint <path>` | 技能目录的机械检查（六类硬错，无跳过开关） |
| `skills adopt <path> --to public\|projects/<n>\|vendor/<pack> [--as <name>] [--shadow] [--no-bind] [--upstream <host/pack> --pinned <ref>]` | 把项目技能升格为中心仓资产；一个 commit |
| `skills unadopt <name> [--no-restore] [--yes]` | 撤销采纳：还原项目副本 → 删部署副本 → 删中心仓目录；一个 commit |
| `skills fork <name> --as <variant> [--project] [--from <ref>]` | 从上游分叉出整份自有变体；有覆盖层时一并升格 |
| `skills collect [--project] [name]` | 把部署目录的改动收回中心仓；只对 `fork` / `project` 生效 |
| `skills upgrade <pack> [--to <ref>]` | 升级上游；目标更旧即回滚并自动写 `hold`；一个 commit |
| `skills restore <name> [--from <snapshot>]` | 用快照恢复部署目录，丢弃本地改动 |
| `skills snapshots list\|gc --keep <n>` | 列举快照，或按数量回收 |
| `skills prune [--apply] [--purge] [--yes]` | 列出并处置站点上的 orphan / shadowed / zombie；默认只列清单 |

- 破坏性命令（`unadopt` / `prune --apply`）先打印计划并要求确认；非交互环境必须显式 `--yes`。
- 会改中心仓的五个命令（`adopt` / `unadopt` / `upgrade` / `fork` / `collect`）都要求工作区干净，并各自产生一个 commit。
- `--json` 是全局选项：stdout 只留 JSON，人类摘要与告警改走 stderr。

## 退出码

| 码 | 含义 |
|---|---|
| 0 | 成功，或用户主动中止（例如确认时选择不继续） |
| 1 | 失败或阻断：部分技能投射失败、覆盖层锚点失配、引用失效、机械检查不通过、前置条件不满足 |
| 2 | 用法错误：未知命令、未知选项、缺少取值 |

`status` 是诊断命令，除用法错误外恒返回 0。

## 联网边界

- 主动查上游只发生在 `sync`（开头一次惰性检查）与 `check`。
- `sync --dry-run` 与 `check --offline` 只读本机已有观测，不联网也不写字节。
- `upgrade` 优先用中心仓的注记 tag 与本地取件缓存；两处都没有目标 ref 时，才按 `lock.json` 的 `repo_url` 回源取件。
- 其余命令（`status` / `dashboard` / `lint` / `adopt` / `unadopt` / `fork` / `collect` / `restore` / `snapshots` / `prune`）完整离线可用。
- 网络失败不阻断 `sync`：明确打印「按当前钉的版本继续」后照常投射。

## 站点、快照与回收区

| 站点 | 部署目录 | 元数据目录（不提交） |
|---|---|---|
| 全局 | `~/.codebuddy/skills` | `~/.codebuddy/.skills/` |
| 项目 | `<项目>/.codebuddy/skills` | `<项目>/.skills/` |

元数据目录里：`state.json` 记部署事实，`status.json` 是看板唯一契约，`upstream.json` 是上游观测快照，
`config.json` 是本机配置。

- **快照**：`<元数据目录>/snapshots/`，命名 `deploy-<name>-<ts>` / `adopt-<name>-<ts>` /
  `restore-<name>-<ts>` / `prune-<ts>`。每个（站点, 技能）保留最近三份；整树快照按站点单独成组。用
  `skills snapshots list` 查看、`skills snapshots gc --keep <n>` 回收。快照永不进 git，是覆盖前唯一的回退手段。
- **回收区**：`<元数据目录>/trash/<ts>/<name>/`。`prune --apply` 只把目录移进回收区，保留最近三批；
  `--purge` 才真删。动手前另有一份整树快照 `snapshots/prune-<ts>/`。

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

## 测试

```bash
npm test
```

`pretest` 先 `npm run build` 再 `tsc -p tsconfig.test.json`，然后由 Node 内置测试运行器跑
`.test-dist/test/**/*.test.js`。

- 唯一缝隙是编译后 CLI 的进程边界：测试以子进程运行 `dist/cli.js`，只断言退出码、stdout/stderr、
  磁盘终态与 git 历史，不 import 任何 `src` 模块。
- 每个测试自建隔离世界：临时 HOME、临时中心仓、临时项目、本地 git 仓库充当上游；不联网，互不共享状态。
- 端到端链路见 `test/e2e.test.ts`：采纳 → sync → status → check → upgrade → restore → unadopt。

## 闸门

三道，越靠前越快：

```bash
npm run hooks:install   # 每个克隆跑一次，启用 .githooks
```

- **pre-commit**：`npm run build`（tsc + 命令表生成校验），秒级。
- **pre-push**：`npm run build && npm test`，全量。
- **CI**（`.github/workflows/ci.yml`）：push / PR 上跑同样两条，并检查 `src/commands/index.ts` 没有被手改。

急着提交可以 `git commit --no-verify`，但推送前那道别跳。

## 设计

完整方案见 [DESIGN.md](DESIGN.md)：术语表、数据模型、投射规则、引用、覆盖层、采纳与撤销、上游检测与留存、
噪声治理、命令面、`status.json` 契约、迁移步骤、验收清单。迁移执行步骤见
[docs/migration-runbook.md](docs/migration-runbook.md)。定制该走哪条路（override / fork / 升格）见 [docs/customization-paths.md](docs/customization-paths.md)。

生态盘点见 [docs/research/skill-management-landscape.md](docs/research/skill-management-landscape.md)。