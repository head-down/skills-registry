# status 与 status.json（T02 定稿）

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
