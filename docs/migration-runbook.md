# 技能库迁移 runbook（一次性，人工执行）

> 适用：本机从「三个互不知情的技能目录」迁到中心仓唯一真相源。
> 规模：全局 39 → 28（26 个 mattpocock vendor + `my-code-review` / `drill` public）。
>
> **这份手册不由 CLI 自动执行，也不是脚本。** 每条命令由人敲、由人看结果；所有删除类步骤必须人审后再动手。
> 闸门任何一条不过，就停在只读阶段，不进入第一批。

全程使用 Git Bash。约定：

- `$REG` = 中心仓在本机的绝对路径（`~/.codebuddy/.skills/config.json` 的 `registry`）
- `$SITE` = 全局站点 `~/.codebuddy/skills`
- `$META` = 全局站点元数据目录 `~/.codebuddy/.skills`
- `$PROJ` = `mine` 项目根（含 `mine/.codebuddy/skills` 与 `mine/.skills.json`）
- `$CACHE` = 取件缓存 `~/.codebuddy/.skills-cache/mattpocock/v1.3.2/`

## 0. 迁移前的一次性准备

### 0.1 逃生舱（不进 git，迁移全程保留）

在任何写盘之前，整目录留一份：

```bash
# 已存在就先停下：不要把新副本套进旧逃生舱
[ -e "$HOME/.codebuddy/skills.bak-20261107" ] && echo "逃生舱已存在，先确认" && exit 1

cp -R "$SITE" "$HOME/.codebuddy/skills.bak-20261107"
cp -R "$HOME/.agents/skills" "$HOME/.agents/skills.bak-20261107"
```

- 逃生舱 = 迁移开始前的本机原样，**唯一能整体退回的本地副本**。
- 不要把它当版本历史；确认迁移稳定后再自行决定何时删除。
- 第二条在 `~/.agents/skills` 不存在时跳过，并在迁移记录里注明「本机没有旧快照目录」。

### 0.2 基线锚点（进 git）

```bash
cd "$REG"
git tag -a pre-migration -m "纳管前基线：全局站点仍为空，registry 无 vendor"
```

- `pre-migration` 记录「纳管前是空的」。
- 第一批完成后另打 `vendor/matt-pocock@v1.3.2`，记录「第一版钉的是哪版」。两枚 tag 分工不同，都要有。

## 1. 三道闸门（不过就停）

三条全过之后，才允许第一批真实写盘。顺序不可调换。

### 闸门 1：status 重建的状态与磁盘一致

在 `mine` 项目根执行，让全局与项目两个站点都被盘点：

```bash
cd "$PROJ"
skills --version          # 先确认跑的不是旧构建
skills status --json > /tmp/status-gate1.json
echo "exit=$?"
```

判据（逐条核对，不是只看退出码）：

- 退出码 0。
- `skills[]` 为空：此时 registry 还没有纳管任何技能。
- `orphans[]` 里全局站点正好列出 `$SITE` 下 39 个含 `SKILL.md` 的目录名；项目站点正好列出
  `$PROJ/.codebuddy/skills` 下 34 个含 `SKILL.md` 的目录名。
- `orphans[].kind` 此时都是 `orphan`（尚无 `aliases.json` 的删除标记，因此不会出现 `zombie`）。
- 名单与 `ls` 不一致，或把某个目录错认成受管技能：**停下**，先查 `skill.json` / `aliases.json` / 配置，不进入下一闸门。

```bash
ls "$SITE" | sort > /tmp/site-names.txt
ls "$PROJ/.codebuddy/skills" | sort > /tmp/proj-names.txt
# 用 status 的 orphans 名单与上面两个文件逐名对比；数量对不上就停。
```

### 闸门 2：sync --dry-run 的差异为空

先完成第一批的「登记」部分（把 26 个 vendor 目录与 `lock.json` 写入 registry，让 `sync` 读得到即可，先不提交也行），
**先不要**执行真实 `sync`：

```bash
cd "$REG"
skills sync --dry-run
echo "exit=$?"
```

判据：

- 退出码 0。
- 逐技能分类全部是 `identical`（清单为空同样算通过），**没有** `missing` / `updated` / `blocked`。
- 出现 `updated`：说明本机实际内容与 v1.3.2 基线不一致。停下，先逐文件比对差异；不要用真实 `sync` 把差异盖过去。
- 出现 `blocked`：覆盖层锚点失配或目标不是真实目录。停下查原因。

这一步同时验证逐文件哈希的口径正确（CRLF 归一后逐文件 sha256），是闸门 1 里「hash 不能认错」的实证。

### 闸门 3：单技能 restore 演练

当前 registry 还没有任何部署记录，直接对真实站点 `restore` 会报「部署记录里没有」。演练要在一个**可抛弃的 HOME** 里做，绝不能碰真实 `~/.codebuddy`：

```bash
# pwd -W 把 Git Bash 的 /tmp/... 换成 Windows 可见的路径：后面的 config.json、
# targets 与备份路径都会被 Windows 版 node 解析，/tmp 形式在那里不存在。
DRILL="$(cd "$(mktemp -d)" && pwd -W)"
mkdir -p "$DRILL/home/.codebuddy/.skills" "$DRILL/site"
cp -R "$SITE/." "$DRILL/site/"          # 只读复制当前全局站点

cat > "$DRILL/home/.codebuddy/.skills/config.json" <<JSON
{
  "registry": "$REG",
  "targets": { "codebuddy-global": "$DRILL/site" },
  "active_forks": {}
}
JSON

# 用真实 registry、真实二进制，投射到演练站点
HOME="$DRILL/home" USERPROFILE="$DRILL/home" skills sync
echo "sync exit=$?"

# 演练站点与基线一致，sync 不会产生「覆盖前」快照；手工种一份，专门验证 restore 的换入路径
SNAP="deploy-implement-20261107T000000Z"
mkdir -p "$DRILL/home/.codebuddy/.skills/snapshots/$SNAP"
cp -R "$DRILL/site/implement/." "$DRILL/home/.codebuddy/.skills/snapshots/$SNAP/"

# 改坏部署目录，再用种子快照恢复
echo "改坏" > "$DRILL/site/implement/SKILL.md"
HOME="$DRILL/home" USERPROFILE="$DRILL/home" skills restore implement --from "$SNAP"
echo "restore exit=$?"
grep -c "改坏" "$DRILL/site/implement/SKILL.md"   # 期望 0
```

判据：

- `sync` 退出 0，26 个 vendor 技能都被认成 `identical`（清单里没有 `updated` / `missing` / `blocked`）。
- `restore` 退出 0，`implement/SKILL.md` 不再含「改坏」，`$DRILL/home/.codebuddy/.skills/state.json` 里该技能有 `last_restore`。
- 演练结束后 `rm -rf "$DRILL"`；真实 `$SITE` 与 `$META` 一个字节都没变（与 git 无关，直接比对 `ls -la` 时间戳或 `diff -r`）。
- 任何一步失败：停在只读阶段，先修 CLI 或基线，不进入真实写盘。

## 2. 四批执行

每批只做一件事；能单独 `git revert` 的只有 registry 侧改动，站点侧靠快照与回收区回退。
批次之间不要合并，不要顺手改别的。

### 第 ① 批：vendor 26 登记与投射

1. 从 v1.3.2 取件缓存登记 26 个技能（人审目录名与数量）：

   ```bash
   cd "$REG"
   mkdir -p vendor/matt-pocock
   for name in $(ls "$CACHE/skills"); do
     [ -f "$CACHE/skills/$name/SKILL.md" ] || continue
     cp -R "$CACHE/skills/$name" "vendor/matt-pocock/$name"
   done
   ls vendor/matt-pocock | wc -l      # 期望 26
   ```

2. 每个技能写一份 `skill.json`（意图，不重复 name / description）：

   ```json
   {
     "scope": "vendor",
     "targets": ["codebuddy-global"],
     "upstream": "matt-pocock",
     "pinned": "v1.3.2",
     "derived_from": null,
     "only_on": [],
     "adopted": null,
     "shadows": null
   }
   ```

3. 写 `lock.json` 的 `matt-pocock` 条目：`repo_url`、`host`、`package_type: "git"`、`version: "1.3.2"`、
   `resolved_ref: "v1.3.2"`、`resolved_commit`、`content_hash`、26 项 `skill_subset`、`declared_license: "MIT"`。
   `hold` 不写。

4. 先过闸门 2（`skills sync --dry-run` 全 identical），再真实投射：

   ```bash
   skills sync
   skills status        # 期望 26 个 clean；另有 13 个 orphan（11 个待删 + 2 个待入 public），本批不处置
   ```

5. 登记 `implement` 的覆盖层（DESIGN §7.5）：写 `overrides/implement/override.json`，把收尾审查那一行从 `/code-review`
   指到 `/my-code-review`。锚点必须精确命中一次；再跑一次 `skills sync`，`skills status` 应显示 `implement` 为
   `overridden`。覆盖层属于第 ① 批，不跨批。

6. 提交并打锚点：

   ```bash
   git add vendor lock.json overrides
   git commit -m "chore(vendor): 登记 mattpocock v1.3.2 的 26 个技能与 implement 覆盖层"
   git tag -a vendor/matt-pocock@v1.3.2 -m "upstream-commit: <v1.3.2 的完整 commit>"
   ```

**回滚**：`git revert <①的 commit>`（vendor 与覆盖层一起退回，`implement` 回到上游原文）。25 个不含覆盖层的技能
本批是 identical，站点无需恢复；`implement` 被覆盖层渲染过，用 `skills restore implement` 从
`$META/snapshots/deploy-implement-<ts>/`（首次覆盖前自动留的那份）退回上游原文。

### 第 ② 批：my-code-review 与 drill 入 public

1. 把两个现成技能拷进 registry（人审：它们确实是自有资产，且不依赖本机路径）：

   ```bash
   cd "$REG"
   mkdir -p public
   cp -R "$SITE/my-code-review" public/my-code-review
   cp -R "$SITE/drill" public/drill
   ```

2. 各写一份 `skill.json`：

   ```json
   {
     "scope": "public",
     "targets": ["codebuddy-global"],
     "upstream": null,
     "pinned": null,
     "derived_from": null,
     "only_on": [],
     "adopted": null,
     "shadows": null
   }
   ```

3. 先 `skills sync --dry-run` 看分类，再 `skills sync`。首次覆盖前会自动留 `deploy-*` 快照。
4. `skills status` 期望两个都是 `clean`；让 agent 实际跑一次 `my-code-review`，确认能加载。
5. 提交：

   ```bash
   git add public
   git commit -m "feat(public): 收编 my-code-review 与 drill"
   ```

**回滚**：`git revert <②的 commit>`；站点若被覆盖过，`skills restore my-code-review` / `skills restore drill`
从 `deploy-*` 快照退回，再按需从逃生舱取回原文件。

### 第 ③ 批：删 11 个技能、移除 ~/.agents/skills、归档 legacy 清单

1. 先出清理清单，逐名对照 §4 的 11 个名字；**多一个都不许执行**：

   ```bash
   cd "$HOME"          # cwd 不在项目内 → 只处置全局站点
   skills prune
   ```

2. 清单一致后，用 prune 移入回收区（不是直接删；先留整树快照）：

   ```bash
   skills prune --apply --yes
   skills snapshots list | head
   ```

   > 如果想直接 `rm -rf` 这 11 个目录，也可以，但仅限清单逐名核对之后；prune 更安全，默认保留最近三批回收区。

3. 归档旧清单再删除：

   ```bash
   cd "$REG"
   mkdir -p docs/legacy
   cp "$HOME/.codebuddy/skills-manifest.json" docs/legacy/skills-manifest.json
   cp "$PROJ/.codebuddy/skills-lock.json" docs/legacy/skills-lock.json
   git add docs/legacy
   git commit -m "chore(legacy): 归档迁移前的技能清单"
   rm "$HOME/.codebuddy/skills-manifest.json"
   rm "$PROJ/.codebuddy/skills-lock.json"
   ```

4. 移除旧快照目录（0.1 的逃生舱已整份留好，这里才是真删）：

   ```bash
   ls "$HOME/.agents/skills.bak-20261107" >/dev/null   # 逃生舱必须在位
   rm -rf "$HOME/.agents/skills"
   ```

5. 复核：`skills status` 的全局 orphan 应为 0；`~/.agents/skills` 不再存在，`~/.agents/skills.bak-20261107` 在位。

**回滚**：

- registry：`git revert <③的 commit>`。
- 被 prune 的 11 个技能：从 `$META/trash/<ts>/<name>/` 移回 `$SITE/`，或从 `$META/snapshots/prune-<ts>/` 整树取回。
- `~/.agents/skills`：`cp -R "$HOME/.agents/skills.bak-20261107" "$HOME/.agents/skills"`（保留逃生舱，别 mv 掉）。
- 归档清单：`git revert` 后再把两份 JSON 放回原处。

### 第 ④ 批：mine 项目 34 个僵尸副本 prune

1. 在项目根执行，先 dry-run，核对数量与名字：

   ```bash
   cd "$PROJ"
   skills prune
   ```

2. 判据：先用 `skills status` 确认全局 orphan 为 0；`prune` 的清单里项目站点正好 34 项 `orphan`
   （此时无 `aliases.json` 删除标记，不会是 `zombie`）。数量或名字不符：停下查 `$PROJ/.skills.json` 是否声明了本不该声明的技能。

3. 执行（移入回收区，保留最近三批）：

   ```bash
   skills prune --apply --yes
   skills status          # 项目 orphan 应为 0；requires 里的技能不受影响
   ```

4. 这一批只动项目站点与 `$PROJ/.skills/`，**不产生 registry commit**。迁移记录里写清
   `trash/<ts>` 与 `snapshots/prune-<ts>` 两个批次名。

**回滚**：把 `$PROJ/.skills/trash/<ts>/*` 移回 `$PROJ/.codebuddy/skills/`；或从
`$PROJ/.skills/snapshots/prune-<ts>/` 整树取回。

## 3. 迁移后

### 3.1 重跑 /setup-matt-pocock-skills

刷新 `docs/agents/issue-tracker.md`，把 v1.3.2 的模板修正带进来。

### 3.2 验收

- `skills status` 全绿：无 drift / behind / diverged / orphan；`held` 与 `baseline-behind` 属预期。
- `skills dashboard -o <path>` 能直接读同一份 `status.json`。
- 让 agent 实际跑一次 `teach` 与 `my-code-review`，确认能加载（不只看文件在）。

### 3.3 回滚演练

挑一个有 `deploy-*` 快照的技能（第 ① 批的 `implement`，或第 ② 批被覆盖过的两个之一），删掉它的投射目录 →
`skills restore <name>` → 技能可用；
`prune --apply` 的东西能从 `trash/` 捞回。

### 3.4 逃生舱

保留到至少一次完整 `sync` + 一次 `upgrade` 之后。

## 4. 删除清单与已知影响

### 4.1 删除清单（11 + 1）

`~/.codebuddy/skills` 里 11 个：

`readme-template` / `meoo-cli` / `tencent-meeting-mcp` / `git-commit` / `github-issues` /
`ponytail` / `ponytail-audit` / `ponytail-debt` / `ponytail-gain` / `ponytail-help` / `ponytail-review`

另外只在 `~/.agents/skills` 的 `find-skills`，随该目录整体移除。

- **不留墓碑**：不写 `aliases.json` 的 `deleted` 记录；旧名不进新模型。
- 现有符号链接技能全在删除清单里，因此无需实体化；保留的技能一律是真实目录。

### 4.2 已知影响

- 删掉 `tencent-meeting-mcp` 后，腾讯会议相关能力从技能层消失。
- `git-commit` / `github-issues` 删除后，`/commit` 与 issue 增删改依赖模型原生能力与 `triage` / `to-tickets`。
- `~/.agents/skills` 移除后，若另有工具在读该路径会失配；本期按「CodeBuddy 单环境」前提处理。
- `my-code-review` 依赖 `~/.codebuddy/code-standards/`；该依赖不随技能搬，迁移后仍需本机存在。
- `implement` 的历史补丁不再重新打：`vendor/` 里保持上游原文，补丁改由 `overrides/implement/override.json` 渲染。

## 5. 范围

- **只做本机。** 其他机器等其项目接入后再单独做。
- 本机只有 `mine/.codebuddy/skills` 有 34 个僵尸副本；`huawei-health-bridge` / `flowable-plus` / `jw-zhyg-api`
  本机不存在，按「另一台机器」处理，discover 跳过、不报错。
- 首次真实写入只允许落在 registry 管理的技能目录；`orphan` 一个不动（第 ③ 批是唯一例外，且必须先 dry-run 逐名核对）。

## 6. 迁移实录（2026-11-08）

真机执行完毕后回填。手册正文保持原样，分歧记在这里，下次照这份改。

### 6.1 与手册不符的五处

1. **规模**：全局站点 39 项 = 31 个真实目录 + 8 个符号链接，不是 39 个目录。`status` 用 `Dirent.isDirectory()` 扫描（`src/lib/status.ts:608`），符号链接一律不算，所以闸门 1 只能看到 31 条 orphan。这 8 个链接（`git-commit`、`github-issues`、`ponytail`×6）全在删除清单里，第③批按名单 `rm` 手删。
2. **项目清单**：`mine/.skills.json` 当时不存在，`findProjectRoot` 直接返回 null，项目站点一条都扫不到。修法是建一份 `requires: []` 的空清单，第④批才有得跑。
3. **站点版本**：站点实际是 v1.3.1（手册假设已是 v1.3.2）。用 `git clone --depth 1 --branch v1.3.1` 比对过：26 个技能里 25 个与 v1.3.1 逐字节一致，唯一例外是 `implement/SKILL.md` 的本地定制。因此 15 处 `updated` 全部归因于上游 v1.3.1→v1.3.2，闸门 2 的判据改成「差异逐项归因清楚 + 0 blocked」，不再要求全 identical。
4. **覆盖层锚点**：v1.3.2 把 implement 那句改成了 `Once done, call the Skill tool with "code-review" to review the work.`，旧锚点 `Once done, use /code-review...` 在 v1.3.2 里不存在，照抄会整体失配。新锚点实测命中 1 次。
5. **prune 不处置 shadowed**：`src/lib/prune.ts:53` 按 `anomaly.site === site.id` 过滤，而 shadowed 条目记在 `site: "global"`，项目内跑被过滤、项目外跑压根不产生。第④批只能 prune 14 项 orphan，剩下的 19 个遮蔽副本手工删。缺陷单见 `.scratch/issue-13-shadowed-prune.md`。

### 6.2 实际执行顺序

| 批次 | 实际动作 | 结果 |
|---|---|---|
| ① | vendor 27 项（26 + teach，teach `targets: []`）+ lock v1.3.2 + implement 覆盖层，一次 commit + tag `vendor/matt-pocock@v1.3.2` | 26 个 updated，0 blocked |
| ② | `public/my-code-review`、`public/drill` | 2 个 updated，commit `feat(public)` |
| ③ | `prune --apply` 3 项 + 手删 8 个符号链接 + 归档两份旧清单 + 删 `~/.agents/skills` | 全局 39 → 28 |
| ④ | `prune --apply` 14 项 + 手删 19 个遮蔽副本 | 项目只剩 `teach` |

### 6.3 teach 的归宿

teach 不属于删除清单，也不该铺全局：它把课程工作区（`MISSION.md`、`lessons/`、`learning-records/`）建在当前目录，装全局会把所有课程堆到一处。落法是 vendor 原件 `targets: []` + 项目 `requires: [{ name: "teach", mode: "project" }]`，由 sync 投到项目站点。v1.3.2 的 teach 已写明「workspace 路径从 /teach 被执行的目录解析」，与这条策略一致。

### 6.4 验收结果

```
summary: clean 28, overridden 1, orphans 0, drifted 0, missing 0
全局站点 28 项（27 clean + implement overridden）｜项目站点 1 项（teach clean）
```

- `implement` 报 `overridden`，站点正文 `SKILL.md:15` 是 `my-code-review`，覆盖层链路通。
- 快照与回收区：全局 `prune-20261108T025511Z`（3 项）、项目 `prune-20261108T025607Z`（34 个目录整树）、`deploy-teach-20261108T025301Z`。
- 逃生舱 `~/.codebuddy/skills.bak-20261108`（39 项）与 `~/.agents/skills.bak-20261108`（28 项）保留，至少跑过一次完整 `sync` + 一次 `upgrade` 后再删。
- 未做：`skills check` 联网观测、`upgrade --to` 回滚演练、`dashboard` 出图、让 agent 真调一次 `teach` 与 `my-code-review`。


### 6.5 验收补测（同日）

- `npm test`：180/180 通过（两次，含 pre-push 钩子里的全量跑）。
- `skills check`：**不通过**。报「新增 0，删除 27，变更 0」——上游 v1.3.x 的 `skills/<分类>/<技能>` 嵌套布局让 `upstreamSkillNames()` 一个都认不出。缺陷单 `.scratch/issue-14-upstream-nested-layout.md`。
- `skills upgrade --to v1.3.1`：**不通过**，同一根因，命令失败关闭（lock 未改、未产生提交，这是对的）。
- `skills dashboard`：通过，8.6 KB 自包含 HTML，直接读 `status.json`。
- `skills restore`：通过。演练在可抛弃 HOME 里做：种 `deploy-implement-<ts>` 快照 → 改坏 `SKILL.md` → `restore implement --from`，文件还原、`state.json` 记 `last_restore`。真实站点全程未被触碰。
- 未做：让 agent 真调一次 `teach` 与 `my-code-review`。


### 6.6 布局识别的自适应（同日）

§6.5 那两个「不通过」已修，并顺手把识别逻辑从「只认 mattpocock 的摆法」改成自适应：

- 技能根：`lock.json` 的 `skill_root`（相对取件树根）优先；没写或指不到就依次试 `skills/`、`vendor/<pack>/`、仓库根。
- 根之下**最多下探 4 层**，凡自带 `SKILL.md` 的目录都算一个技能；平铺、按分类分层、埋在自定义目录都能认；同名时浅层优先。
- 机器判断不了就失败、不猜：扫到 0 个技能、或同深度撞名 → 退出 1，错误信息直接给出 remedy（写 `skill_root`）。这是「兜底交给人」而不是静默降级。

另修两处连带问题：来源没有提交号时 `resolved_commit` 写 null（否则回滚后被判 noop）；`ls-remote --tags` 失败时直接报错（否则会把主干头当最新版，让全部技能误报 behind）。

测试 188 通过（新增 8 条：分类布局 check/upgrade、混合布局、同名浅层优先、未知提交号、超深目录报错、skill_root 生效、同深度撞名）。真机 `check` → v1.3.2（新增 11，删除 0，变更 0）。


### 6.7 收尾（同日）

- **真加载验收（此前唯一没做的一项）**：用无头会话验的，不是看文件在不在。`codebuddy -p` 新起一个进程（技能在启动时加载，当前会话看不到删改），让它用 Skill 工具加载 `my-code-review` 与 `teach`，各自报 SKILL.md 第一个二级标题。回报 `## Process` 与 `## Teaching Workspace`，与磁盘逐字一致——两个技能都是真能加载的。
- **废料清理**：`mine/.skills/trash`（161K）+ `snapshots`（426K）已删。删前把那份 34 项整树快照归档到 `~/.codebuddy/skills.bak-20261108/_project-prune-20261108T025607Z/`：`caveman`、`diagnose`、`write-a-skill`、`writing-great-skills`、`zoom-out`、`teach` 这 6 个只在那里有副本，直接删会永久丢（`caveman`/`write-a-skill`/`zoom-out` 上游已下架，别处没有）。
- **全局快照没动**：`snapshots gc --keep 3` 报「没有需要回收的快照」。`trimSnapshots` 是按 (站点, 技能) 分组裁剪的，29 份 deploy 快照每个技能只有 1 份，达不到阈值。这不是 bug，是我先前那句「gc 能收掉大部分」说错了——它们的语义是「每技能保留最近 N 份」，不是「全站只留 N 份」。
- **issue-13 已修**：`prune` 在项目站点内可处置 `shadowed` 遮蔽副本（`src/lib/prune.ts` `planPrune`）。判据是 `site.project_root`——项目站点的 `target` 是 `project:<name>`，不是 null，用 target 区分会一项都列不出来。补了三条测试，全套 191 通过。



### 6.8 teach 只能项目级：补 `project_only`（同日）

收编 `forks/teach@custom` 后，真正缺的不是「激活它」，而是**没有一条机制能保证 teach 永不铺全局**。
此前只靠 `targets: []` 这个默认值挡着——哪天有人把 `codebuddy-global` 加回去，sync 会照投不误。

现在用声明 + 三处强制收口：

- `skill.json` 新增 `project_only: true`（vendor teach 与 `forks/teach@custom` 都已标）。
- 读注册表时校验：`project_only` 与 `targets` 含 `codebuddy-global` 同时出现 → 退出 1，不猜哪个算数。
- `targetsGlobal()` 对它恒 false：全局投射与全局 `expectedGlobal` 都不再包含它。
- 项目写 `mode: global` 引用它 → 判 `broken-ref`，理由直接给「只投项目站点，把引用改成 mode: project」。

`active_forks` 的语义随之收窄：它只决定**项目站点拿到哪个变体**，不再可能产生全局副本。
pingpong 里那份与 fork 逐字相同是设计如此——隔离级别就是项目级，不存在「全局版」需要对齐。

顺手修的：`skills lint forks/teach@custom` 曾报 `name 与目录名不一致`（拿 `teach@custom` 当技能名）。
`src/lib/lint.ts` 改为取 `@` 前那截，adopt 之外的直接 lint 也能过。

测试 195 通过（新增 4 条：project_only 不铺全局、互斥声明失败、global 引用判失效、fork 目录名）。真机复核：
`status` 29 clean + 1 overridden、warnings 0；全局站点 29 项且无 `teach`。

**已定（同日落地）**：项目定制件不参与变体选择，直接放 `projects/<p>/<name>`；`forks/` 只留给全局技能。


### 6.9 teach 的归宿：项目自有技能（同日）

定案：项目定制件不进 `forks/`，进 `projects/<项目>/`。`active_forks` 只服务全局技能——一个 name 只能选一个变体，
拿它当「项目级开关」必然撞车（pingpong 要定制、mine 要上游，一个开关做不到）。

落地：

- `forks/teach@custom` → `projects/pingpong/teach`：五个正文文件逐字未动，`skill.json` 改为 `scope: project`，去掉 `targets` 与 `project_only`。
- 新增 `d:/Learning/pingpong/.skills.json`（`requires: []`）。不能同时 `requires teach`——同名会按 §13 硬冲突。
- pingpong 跑 `sync`：项目站点 `teach updated`，全局站点 29 项 `identical` 零写入；`status` 显示 `teach clean`、orphan 0。
- `fork` 加守卫：`project_only` 的技能不带 `--project` 直接退出 1。原先 `buildSkillMeta` 会给全局变体写 `targets: [codebuddy-global]`，
  正好与 `project_only` 互斥——不拦就会造出一份谁都投不出去、还会让读注册表直接报错的死资产。

三种定制的归宿：

| 改动性质 | 归宿 | 谁能拿到 | 代价 |
|---|---|---|---|
| 只对本项目成立 | `projects/<p>/<name>` | 只有这个项目 | 多项目共用要各存一份 |
| 对所有项目都更好、且是薄 delta | `overrides/<name>/` | 所有用该技能的项目 | 受锚点约束，改不了结构 |
| 对所有项目都更好、且是整份重写 | `forks/<name>@<variant>` + `active_forks` | 本机全局站点 | 要选变体，不再跟上游 |

第三条只对全局技能成立；`project_only` 的技能只能走前两条。

**已补（同日，见 §6.10）**：`collect --to override` 把部署副本里的文本改动反推成覆盖层，不再需要手写
`overrides/<name>/override.json`。



### 6.10 通用定制回笼：collect --to override（同日）

形态定案：

- **override 是通用定制的默认形态**：换命令、改措辞、加一条规则，都是薄 delta。
- **fork 只留给覆盖层表达不了的**：加辅助文件、删文件、整篇重写。不是「改动大就 fork」，是「锚点写不出来才 fork」。
- **升格**：fork 出来的东西验证一段时间、确认要长期自己维护，就改成新名字的独立技能，不再挂在同名变体上。
- 项目专属的改动仍然走 `projects/<p>`，不进 override——override 对所有站点生效，放进去就是误伤。

实现要点：

- `src/lib/derive-edits.ts`：行级 LCS 求替换区间，按需扩上下文直到 `find` 在文件里唯一；纯插入/删除也能表达。
  拒绝四种：新增文件、删除文件、二进制变化、整文件替换（一行都没留下）；锚点扩到文件边界仍不唯一也拒绝。
- `collect <name> --to override --reason <文本>`：只接受 public / vendor 引用技能。写盘前用 `renderOverride` 回放一遍，
  渲染结果必须与部署目录逐字节相同，否则不写；`--dry-run` 只打印编辑；已有记录要重写必须 `--replace`（保留旧 `only_on`）。
- 一个 commit `collect: <name> (override)`；回写 `source_sha256`（源）与 `rendered_sha256`（部署），`status` 随即为 `overridden`。
- 不带 `--to override` 的 collect 行为不变；引用技能的报错改成指向「collect --to override 或 fork」。

真机对照：拿 `vendor/matt-pocock/implement` 与全局站点已部署的 `implement`（套着那份手写覆盖层）跑推导，
产出的 `find` / `replace` 与 `overrides/implement/override.json` **逐字相同**。

测试 201 通过（新增 4 条：正常收编含 dry-run、新增文件拒绝、整文件重写拒绝、已有记录要求 `--replace`）。

路径说明：`docs/customization-paths.md`（流程图 + 判据表 + 常见错法 + 状态词对照）。

### 6.11 验收补测（第二次，可抛弃 HOME 里的真机演练）

DESIGN §16 剩的五项都是「真机演练」，这次一次做完。骨架：`git clone` 一份中心仓到 `%TEMP%`、另给一个 HOME，`config.json` 把 `codebuddy-global` 指向 `%TEMP%` 里的空站点。所有写盘都落在临时目录，真实 `~/.codebuddy` 与 `mine/.codebuddy/skills` 没被改动。

- **回环**：`fork tts-speak --as drill`（d3c6949）→ 改部署副本 → `collect tts-speak`（ab7d0a6）→ 另起一套 HOME + registry 副本 `sync`，marker 出现在第二处站点，`status` clean。
- **引用**：项目 `.skills.json` 同时声明 `pr`（global）与 `teach`（project）。global 只校验不落项目目录；project 落盘且 `state.json` 记 `origin: vendor`。把 `vendor/matt-pocock/teach` 挪走 → `teach broken-ref`，还原 → clean。
- **上游离线**：黑洞代理（`http_proxy=127.0.0.1:9`）下 `check` 报「查不到」、退出 0，既有 `upstream.json` 一字未动；断网 `sync` 29 项全 `identical`、不阻断。`upgrade --to v1.3.1` 今日没重跑成——GitHub 443 超时，勾选依据仍是 issue-14 那次演练。
- **回滚演练**：先造一次 `updated` 拿到 `deploy-tts-speak-20261108T053801Z`，删部署目录 → `restore tts-speak` 复原并写 `last_restore`；`prune --apply --yes` 把 `zombie-drill` 移入 `trash/20261108T053822Z/`，另留 `prune-20261108T053822Z` 整树快照。
- **status.json / 看板**：`dashboard -o` 出 9.3 KB 自包含 HTML。lifecycle 凑到 clean / drifted / missing / overridden / override-stale / broken-ref 六个真机实例，`orphans` 的 orphan / shadowed / zombie 三类齐；`behind` / `held` / `diverged` / `baseline-behind` 仍只有测试覆盖（要真上游观测或真锁漂移才造得出）。

演练里撞到一个新缺陷，单独记了单：**`collect --to override` 在 CRLF 部署副本上必然拒绝**（渲染按 LF 回放，逐字节比对不过），见 `.scratch/issue-15-collect-override-crlf.md`。同一份副本转成 LF 再收编就成功，所以不是锚点推导的问题。

**测试与网络的坑**：`npm test` 里那几条覆盖层测试会真的去连 `https://github.com/acme/skills`（夹具里的假上游）。GitHub 通的时候它秒回 404；不通时每条要等 20 秒，`git ls-remote` 的孙进程还会拖住临时 registry，让 `dispose()` 报 `EBUSY`/`EPERM: rmdir …`——看起来像测试挂了，其实是网络。

2026-11-09 修掉了根因：夹具用户名下的 `HOME` 被隔离后读不到 `~/.gitconfig`，系统级 `credential.helper=manager-core` 就会接管，为这个不存在的仓反复弹 GitHub 登录窗（一次 `sync` 的探测是 2 条 `ls-remote`，窗口越堆越多）。`test/helpers/world.ts` 的 `env()` 现在统一注入 `GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=never`，并用 `GIT_CONFIG_COUNT=1 / credential.helper=` 清空 helper 列表，网络失败在 1 秒内返回，不弹窗、不挂临时目录。实测 `208/208` 通过，全量 21 秒。

另一个过程教训：**演练目录不能放在被纳管的项目里**。第一次把沙箱建在 `mine/.scratch/` 下，CLI 顺着祖先找到 `mine/.skills.json`，把 `teach` 真投到了 `mine/.codebuddy/skills`（内容与原来逐字相同，只是多了一份快照、`deployed_at` 变了）。已删掉快照与 `tmp`，真实站点 `status` 仍 clean。演练一律放 `%TEMP%`。


