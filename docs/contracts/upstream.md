# 上游观测与升级（T05 定稿）

- 技能目录定位（自适应，不绑定某一家布局）：先在 `lock.json` 的 `skill_root`（相对取件树根）里找，没写或指不到就依次试 `skills/`、`vendor/<pack>/`、仓库根；拿到根之后**往下最多 4 层**扫出所有自带 `SKILL.md` 的目录，名字取目录名。平铺、按分类分层、埋在更深的自定义目录都能认出来；同名时浅层优先。`check` 与 `upgrade` 共用这一份名字→目录表。
- 识别不出来就失败、不猜：扫到 0 个技能、或同一深度撞名时命令退出 1 并提示写 `skill_root`；人给准路径后照常工作。这是「机器判断不了就交给人」的兜底，不做静默降级。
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
- 一次 upgrade = 改 lock（`version` / `resolved_ref` / `resolved_commit`，`skill_subset` 保持）+
  只替换 `vendor/<pack>/<skill_subset>` + 复用 sync 内核投射（不再重复探针）+ 一个 commit +
  在升级 commit 上打注记 tag `vendor/<pack>@<ref>`（注记里带 `upstream-commit: <sha>`，回滚不必联网）。
  提交信息 `upgrade: <pack> <旧> → <新>`，回滚追加 ` (hold)`；目标与当前相同则 noop，不产生提交。
- 前置 `requireCleanRegistry`：工作区不干净直接退出 1，一个字节都不写；提交失败报「已落盘但未提交」。
- sync 的上游缝（`lib/upstream-probe.ts`）：开头检查一次，`--dry-run` 只读已有观测、不联网不写盘；
  网络失败抛给 sync，打印「上游检查跳过（网络失败），按当前钉的版本继续」并照常投射；
  有更新时只逐条打印提示并按旧版继续，并告诉人跑 `upgrade <pack>`。
  探针不写盘、不提交、不在 TTY 里问人：sync 不再有交互式升级分支，改 lock 只能由 `upgrade` 显式发生。
