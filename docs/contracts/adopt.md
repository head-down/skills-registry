# lint 与 adopt（T07 定稿）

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
  `repo_url = https://<host/pack>`、`host`、`version`、`resolved_ref`、`skill_subset` 组成。
  不写 `content_hash`：内容是否漂移由 `check` 现场按上游树与 vendor 对比得出，存一份派生值只会两份口径互相打架。
- 一个采纳一个 commit（`adopt: <name> from <project>`）；提交失败不回滚，报「文件已落盘未提交」，重跑按
  `skill.json.adopted.from` 识别为续做。
