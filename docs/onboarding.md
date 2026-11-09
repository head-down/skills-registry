# 新机器接入

一台**没跑过 skills CLI** 的机器（工作电脑、第二台机器）从零接上中心仓。每一步都有期望输出，对不上就停。

本文只讲接入，不讲设计。命令语义见 [contracts/commands.md](contracts/commands.md)，定制该走哪条路见 [customization-paths.md](customization-paths.md)。

## 0. 结论先行

一条命令：

```bash
git clone https://github.com/head-down/skills-registry.git && cd skills-registry
npm run init
```

它依次做：Node 版本门 → `npm ci` → 构建 → 启动器 → 仓钩子 → 写本机配置 → `status` → `sync`。
幂等，重跑只补缺的；`--dry-run` 先看计划，`--no-sync` 只准备不投射，`--force` 才允许覆盖已有配置。
检测到 `drifted` 时它**不投射**，把「留哪份」留给人。

它覆盖下面四件事，缺一样后面全是空转：

1. 构建产物 `dist/cli.js`（`npm ci && npm run build`）
2. `skills` 命令在 PATH 上（`npm run shim` + 加 PATH）
3. 本机配置 `~/.codebuddy/.skills/config.json`（**缺了不会报错，只会静默什么都不投**）
4. 仓钩子 `.githooks`（`npm run hooks:install`）——缺了提交前不构建、推送前不跑测试，坏代码只能等 CI 发现。

第 1–3 节是这些的手工等价步骤，用于排查 `init` 卡在哪一步；正常接入不必逐条执行。

## 1. 前置检查

```bash
node -v      # 需要 >= 22
git --version
git ls-remote https://github.com/head-down/skills-registry.git HEAD   # 公司网络能不能到 GitHub
```

三条都通过再往下。`ls-remote` 失败先解决网络或凭证，后面所有步骤都依赖能 clone。

## 2. 装 CLI（手工等价步骤）

clone 到**家目录下**，路径不要带空格：

```bash
cd ~
git clone https://github.com/head-down/skills-registry.git
cd skills-registry
npm ci
npm run build
npm run shim
npm run hooks:install
```

`npm run shim` 在 `~/.local/bin` 写 `skills` 与 `skills.cmd` 两个薄壳，里面写死仓库绝对路径。仓库搬家后重跑这一条即可。不要用 `npm link`（会往 Node 安装目录写 shim 且要管理员权限）。

`npm run hooks:install` 每个克隆跑一次，把 `.githooks/` 设成 `core.hooksPath`：提交前跑构建，推送前跑全量测试。`npm run init` 已包含这一步。

把 `~/.local/bin` 加进 PATH（只需一次）。`npm run init` 会自己写；手工等价步骤在 Windows 下是：

```powershell
$bin = "$env:USERPROFILE\.local\bin"
$cur = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($cur -notlike "*$bin*") { [Environment]::SetEnvironmentVariable('Path', "$bin;$cur", 'User') }
```

不要用 `setx PATH "%USERPROFILE%\.local\bin;%PATH%"`：`setx` 会把系统 PATH 展开写进用户 PATH，超过 1024 字符直接截断。

写入后当前终端读不到（进程环境在启动时已固定），本终端要用就先 `export PATH="$HOME/.local/bin:$PATH"`。

验证：

```bash
skills --version
# 期望：skills <7位sha> (built <ISO 时间>)

git -C ~/skills-registry log -1 --format=%h
# 两处 sha 必须一致；不一致说明 dist/ 是旧的，重跑 npm run build
```

## 3. 写本机配置

这是唯一一台机器专属、不进 git 的文件，路径固定：`~/.codebuddy/.skills/config.json`

```json
{
  "registry": "~/skills-registry",
  "targets": { "codebuddy-global": "~/.codebuddy/skills" },
  "active_forks": {}
}
```

- `registry`：本机上中心仓 clone 的路径。支持 `~`，相对路径按家目录解析；**不要写 Git Bash 的 `/tmp/...` 或 `/d/...` 形式**，node 是 Windows 版，解析不了。
- `targets`：全局站点部署目录。默认就是 `~/.codebuddy/skills`，不要改。
- `active_forks`：本机选了哪个 fork 变体。首次接入选空。

## 4. 看现状（这一步别跳）

```bash
cd ~            # 关键：不要在某个项目目录里，避免同时处理项目站点
skills status
```

两种结果，含义完全不同：

| 输出 | 含义 |
|---|---|
| `clean 0，missing 29` 左右 | 正常。配置读到了，站点还空着，等第 6 步铺 |
| `clean 0，missing 0` 且什么都没列 | **配置没被读到**，在空转。回去检查 config.json 的路径与 JSON 语法 |

这是接入期最容易踩的坑：空配置下 `status` 也是绿的，但绿的是「没有任何技能被管」。

## 5. 排查冲突（工作电脑特有）

工作电脑上大概率已经有一批自己装的技能。先看清两类：

```bash
skills status | tail -5                 # 末尾会点名 orphan 数量
skills sync --dry-run | tail -3         # 汇总行给「新增 / 更新 / 一致 / 阻断」
```

- **新增**：站点上没有的，直接铺，无冲突。
- **更新**：站点上有同名技能且内容不同，会被覆盖。覆盖前自动在 `~/.codebuddy/.skills/snapshots/` 留快照，事后 `skills restore <name>` 能拿回来。先逐个确认这些名字可以盖，再继续。
- **orphan**：站点上有、中心仓不管的技能。`sync` 不会动它们，`status` 会一直告警。三种处置：
  1. 留着不管——能用，但每次 `status` 都提醒；
  2. 收编进中心仓——`skills adopt <路径> --to public`（或 `projects/<名>` / `vendor/<pack>`），一个 commit；
  3. 清掉——`skills prune` 先只列清单，确认后再 `--apply`，目录进回收区 `trash/`，不是立即删除。

**这一步不要直接 `prune --apply`。** 清单是人看的，先确认里面没有工作电脑上还要用的私人技能。

## 6. 投射

```bash
skills sync --dry-run    # 期望：新增 29（28 全局 + 覆盖层渲染出的 implement），阻断 0
skills sync              # 真投射
```

本机实测首次约 15 秒。中途会惰性查一次上游，查不到不阻断，打印「按当前钉的版本继续」。

出现 `阻断` 或退出码非 0 就停，**不要加 `--force`**——阻断意味着覆盖层锚点失配或前置条件不满足，强推只会把坏内容铺上去。

## 7. 验收（三条硬指标）

```bash
skills status
# ① clean 28，overridden 1，drifted 0，missing 0

skills sync | tail -1
# ② 汇总：新增 0，更新 0，一致 29，阻断 0，失败 0

grep -n 'my-code-review' ~/.codebuddy/skills/implement/SKILL.md
# ③ 命中 1 行。这是 overrides/implement 渲染出来的结果；
#    如果还是 "code-review"，覆盖层没生效，回第 6 步看有没有阻断
```

三条都过，全局站点就算接好了。

## 8. 项目级技能（用到才做）

项目级技能不跟全局走，要进到项目里再跑一次。

项目根有一个提交进 git 的 `.skills.json`：

```json
{
  "project": "mine",
  "registry": "d:/DevelopTools/mine/skills-registry",
  "requires": [{ "name": "teach", "mode": "project" }],
  "declined": []
}
```

其中 `registry` 是**写这份声明那台机器**的绝对路径。本机 config 存在时它被忽略（config 优先），不用改；但 config 缺失时会退回这个路径并报找不到目录——所以第 3 步必须先做完。

```bash
cd <项目根>
skills sync
# 汇总里应出现「项目 <名> ...：新增 1」，点名 teach

ls .codebuddy/skills/teach
```

再跑一次 `skills sync`，项目段应变成 `一致 1`，说明幂等。

注意：在项目目录里跑 `sync` 会**同时**处理全局站点和项目站点；在项目外跑只处理全局。项目站点的元数据在 `<项目>/.skills/`，与全局那份互不干扰。

## 9. 日常边界

接入后每天只会用到 `status` / `sync` / `check`。四条别越界：

- 不改 `~/.codebuddy/skills/` 里的文件——那是投射产物，下次 `sync` 就覆盖。要改就 `collect` 收成覆盖层，或 `fork`。
- 不手改 `vendor/`——中心仓里第三方内容的唯一真相源，升级会整包覆盖。
- 不随手 `prune --apply`——先看清单。
- `upgrade` 之前确认中心仓工作区干净；它自己会提交，升级是人的决定，不是自动的。

## 10. 退回去

| 现象 | 做法 |
|---|---|
| 某个技能铺坏了 | `skills restore <name>`——用最近一份快照换回来 |
| 不知道有哪些快照 | `skills snapshots list` |
| 想整个停用 | 删 `~/.codebuddy/.skills/config.json`。站点文件留在原地，不再有东西自动改它们 |
| 铺多了 | `skills prune` 看清单 → `prune --apply` 移进回收区 |

## 11. 给执行者（AI 或人）的规矩

1. 每步跑完贴**实际输出**，不要复述期望值。
2. 第 4、6、7 步判定不通过就停下报告，不要自行换参数重试。
3. `--force`、`prune --apply`、`unadopt` 三个开关在接入阶段一律不用，除非人明确要求。
4. 遇到 `orphan` 或 `更新` 数量不为零，先停下来问人怎么处置，不要默认覆盖。