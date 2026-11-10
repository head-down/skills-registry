# sync 全局投射（T04 定稿）

- `project_only: true` 的技能永不进全局：即使 `targets` 列了 `codebuddy-global`，读注册表即报互斥并退出 1。
  这类技能只能由项目 `requires[].mode = project` 投到项目站点；写 `mode: global` 引用它判 `broken-ref`。
- `skill.json.excludes` 声明互斥：同一项目站点同时引用互斥双方时，两条都判 `broken-ref`（「一个项目只能装其中一个」），不投任何一份。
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
  **只观测、不写盘、不提交、不问人**，返回 `{ skipped, updates[] }`。抛错时打印「上游检查跳过，按当前钉的版本继续」并继续。
  有更新时 sync 只逐条打印「上游 <pack> 有更新：旧 → 新……本次仍用旧版，升级请跑 `skills-registry upgrade <pack>`」，
  升级由人显式执行 `upgrade`，sync 绝不替人改 lock。
  测试缝：`SKILLS_UPSTREAM_PROBE=throw`（模拟网络失败）、`SKILLS_UPSTREAM_PROBE=stale`（模拟一条上游更新，不联网）。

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

### 项目站点（T06 定稿）

- 仓根有 `.skills.json` 才认作项目站点；缺了它 `sync` 完全跳过该仓，项目技能不会投。
  最小内容：`{ "project": "<名>", "registry": "<中心仓路径>", "requires": [], "declined": [] }`。
- `projects/<project>/` 下的技能按 `project` 名**自动认领**，不需要写进 `requires`。
  写进去反而判 `blocked`「项目内同名硬冲突：项目自有技能与 mode: project 引用撞名」——引用的就是同一份，不是两份。
- `requires[].mode = project` 只用于 `project_only` 的 `public` / `vendor` 技能（如 `teach-for-drill`）。
- 站点元数据落在 `<仓>/.skills/`（`state.json` / `status.json` / `tmp`），投射产物在 `<仓>/.codebuddy/skills/`；
  两者都只属本机，项目仓的 `.gitignore` 必须加 `.codebuddy/` 与 `.skills/`（只提交 `.skills.json`）。
- 项目站点里手放的技能不进注册表就算 orphan；与全局同名则是「遮蔽」。要纳管走 `adopt --to projects/<project> --shadow`。
