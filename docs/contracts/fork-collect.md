# fork 与 collect（T09 定稿）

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
  报错退出 1，提示改走 `collect --to override` 或 `fork`；不带名字时只检查有改动的技能，安静跳过引用，但有改动的引用同样报错。
  项目站点上「引用副本」与「项目自有技能」同名同形，靠 `state.json` 的 `origin.type` 区分（T06）：只有 `project` 可收回，
  `public` / `vendor` / `fork` / `local` / `override` 一律按引用处理；`origin.type === "project"` 但 `target` 不带
  `project:` 前缀的记录同样不收回（它不属于项目站点）；无 origin 的旧记录交给 `registry.projects` 判定。
- `collect <name> --to override --reason <文本> [--dry-run | --replace] [--all-sites] [--project]`：把引用技能的部署副本反推成
  `overrides/<name>/override.json`。只接受现有文件里的文本替换——新增/删除文件、整文件替换、锚点不唯一一律失败退出 1，
  错误里直接指向 fork。写盘前按记录回放，渲染结果必须与部署目录逐字节相同；`--reason` 必填。新建记录的 `only_on`
  缺省为 `[当前站点 target]`（全局站点写 `codebuddy-global`，项目站点写 `project:<项目名>`），要全站点必须显式
  `--all-sites`（写空数组）；已有记录不加 `--replace` 拒绝重写，重写时保留旧的 `only_on`，加 `--all-sites` 则改成全站点。一个 commit，模板 `collect: <name> (override)`；回写该技能的
  `source_sha256`（源）/ `rendered_sha256`（部署）/ `resolved_commit`，status 随即为 `overridden`。
- 比对口径：`state.json` 的 `rendered_sha256` 与部署目录逐文件哈希（CRLF→LF）求差；无改动即 `collect` 空操作。
- 收进时整份替换 registry 技能目录，但 `skill.json` 保留 registry 那份（意图权威不进部署回流）。一个技能一个 commit，模板
  `collect: <name>`；收完回写该技能的 `source_sha256` / `rendered_sha256` / `resolved_commit`，status 随即回到 `clean`。
