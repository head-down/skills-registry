---
name: implement-spec
description: "Implement the result of /to-spec and /to-tickets in code. 默认串行，一票一提交落到 v20.4.0。"
disable-model-invocation: true
---

You have been provided a spec. This spec should have tickets associated with it, describing how to implement the spec.

The issue tracker should have been provided to you. If not, tell the user to run `/setup-matt-pocock-skills`.

The goal is the entire spec implemented **on `v20.4.0` itself**, as a straight line of commits, with every ticket resolved the way the issue tracker closes work.

子代理之间通信要稀疏：用 context pointer 指向 spec、ticket、研究笔记和已有提交，不要复述。能在后台跑的 implementer 子代理就放后台。

## 这个仓库的分支惯例（覆盖技能默认行为）

工作分支、直线历史、哪些远端分支不能推——**不变量见 `docs/agents/git.md`**。

**默认串行，一票一提交。** 票通常改同一批文件，并行省下的时间会在合流冲突里还回去；串行时子代理的用途是**上下文隔离**，不是抢时间。

- **串行（默认）**：一次一票，直接在主工作区做，提交落到 `v20.4.0`。不建 worktree、不建临时分支，因此没有合流这一步。
- **并行（例外）**：只在你明确要求、且这些票不改同一批文件时启用。每票一个 worktree + 仅本地的临时分支，收尾按任务图顺序 cherry-pick 回 `v20.4.0`，一票一提交，历史直线；合完立刻 `git worktree remove` + `git branch -D`。
- 临时分支一律不推送；远端只应该有 `v20.4.0` 这一条线在动。

## Steps

1. 读 spec 与 tickets，理清阻塞关系（ticket 不是步骤清单，是有依赖的任务图，始终存在一个可取的 frontier）。

2. （可选）用**探索子代理**做票里需要的调研，笔记存到仓库外的目录，供后续子代理共用。探索只读，可以并行。

3. **确认起点**：`git fetch origin` → 工作区干净 → HEAD 与 `origin/v20.4.0` 的关系。落后就 `git pull --ff-only`；领先或有未提交改动，先问清楚再动。

4. **派票**：按票面「Blocked by」取 frontier，**一次一张**（串行是默认）。

   - 子代理开工前先 `git branch --show-current` 确认在 `v20.4.0`、`git status --short` 为空；不在就切回，有改动就先问。
   - 在主工作区实现这一张票：跑 `/tdd`（本项目规则见下）→ 真机 SQL 验证 → 删掉测试文件 → **一个提交**落到 `v20.4.0`。
   - `/test-cases` 不在这步跑，留到第 6 步由主会话执行；子代理只汇报：提交 sha、跑的 SQL、数字、没验证的部分。
   - **并行是例外**：仅在你明确要求、且这些票不改同一批文件时启用——每票一个 worktree + 仅本地的临时分支（`git worktree add ../icp-<NN> -b ticket/<NN>-<slug> v20.4.0`），提交到临时分支不推送；下游票的 worktree 基于上游**已合入的** `v20.4.0`。

5. **落回 `v20.4.0`**：串行模式没有这一步，提交已经在 `v20.4.0` 上。并行模式按任务图顺序逐票 cherry-pick：

   ```bash
   git checkout v20.4.0
   git cherry-pick <该票的提交>        # 一票一个提交，不加 --no-ff，不 merge
   git worktree remove ../icp-<NN>
   git branch -D ticket/<NN>-<slug>
   ```

   冲突在合流这一步解决（不要为了省事改用 merge）。合完立刻删 worktree 与分支，避免下一张票基于过期的基点。

6. **每张票收尾**（缺一不可，本票提交后做）：
   - 在主工作区跑 `/test-cases` 里属于这张票的用例并回填 `实测`；用例文件还没有就先按设计文档生成。
   - 验证结论写进设计文档的「验证记录」，一张票一节，不要最后汇总一次；带用例号（`TC_xx`）和实测值。
   - ticket 文件设 `Status: resolved`，追加 `## Resolution`：落到 `v20.4.0` 后的提交 sha + 用例号与结论。
   - 确认这张票没有把 `docs/*设计*.md`、`.scratch/`、`src/test` 带进提交。

**第 4–6 步循环到所有票都是 `resolved`**，frontier 空了才进第 7 步。中途只在票面自相矛盾、验证数字对不上、或需要推送时停下来问。

7. 全部完成后跑 `code-review`：**按提交审**（`git diff <sha>~1..<sha>`）。同一轮做验收复核（`docs/agents/review.md`）：验证记录要覆盖每个提交，缺了标「验收缺口」，「已审至提交」停在缺口前面的提交。`origin/v20.4.0..HEAD` 里混有别的需求的提交时逐提交拆开审，不要用 `...HEAD`，理由见 `docs/agents/review.md`。发现的问题合成**一个**修复提交；若发生在该票提交后不久且尚未推送，优先 `git commit --fixup=<票的提交>` + `git rebase -i --autosquash origin/v20.4.0` 把修复并回它所属的票，保持「一票一提交、每个提交自洽」。审查结论（两轴各几条、处置）写进设计文档的「审查记录」，并把「已审至提交」推到通过验收复核的最后一个提交。

8. 跑一遍收尾检查清单（见下），全绿再交。

9. **推送**：只在用户明确要求时执行 `git push origin v20.4.0`。是快进推送，**不要 `--force`**。永远不推 worktree、不推临时分支。

## 什么不许进仓库

这个仓库有一批「只放本地」的文件，已在 `.gitignore` 里：

- `docs/*设计*.md`（20261027 / 20261029 / 20261030 …）
- `.scratch/`（spec、tickets、任务跟踪）
- `GLOSSARY.md`
- `.codebuddy/`（含本技能）

**禁止 `git add -f`。** 如果 `git status --short` 里冒出这些文件，说明忽略规则漏了：把它补进 `.gitignore` 那一段，不要提交文件本身。

同理：`src/test` 下的东西不提交，`pom.xml` 的 surefire 配置一字不动。

## 收尾检查清单

```bash
git status --short                                   # 空
git worktree list                                   # 只剩主工作区
git branch --list 'ticket/*' 'feature/*'            # 空
git log --oneline origin/v20.4.0..HEAD               # 直线，一票一提交
git log --merges origin/v20.4.0..HEAD                # 空（没有 merge 提交）
git diff --name-only origin/v20.4.0..HEAD \
  | grep -E 'src/test|pom\.xml|docs/.*设计|\.scratch/|GLOSSARY\.md'   # 空
```

再确认四模块能编译：`mvn -pl zk-model,zk-service,zk-sdk,zk-web -am compile -o -q`。

## 本仓测试规则

规则只有一份：**`implement` 技能的「本仓覆盖」一节**，理由见 `docs/agents/testing.md`。子代理开工前要拿到这两条，不要求它自己去找。

- TDD 只做本地、提交前删测试；验收是真机 SQL 对拍，不是测试绿。
- seam 指验证点，开工前写进票里。

报告必须带：跑的 SQL、环境、数字、没验的部分。只报「编译通过、测试通过」的一律打回。
