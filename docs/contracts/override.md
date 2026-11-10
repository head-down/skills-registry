# 覆盖层渲染（T03 定稿）

记录固定 `overrides/<name>/override.json`，形如
`{ for, reason, only_on, edits: [{ file, find, replace }], based_on }`；只对 `public` / `vendor` 生效，
`fork` / `project` 上出现记录是配置错误（status 退出 1）。同一 name 上覆盖层与 fork 同时存在同理硬错，不猜优先级。

`only_on` 必须是 target 名数组，元素只接受 `codebuddy-global` 或 `project:<项目名>`；缺省或空数组表示全站点。
写成字符串、元素非字符串、出现未知 target 一律报错退出 1——不允许退化成「全站点」，也不允许静默永不套用。

渲染语义：逐条 edit 对目标文件做**字面串替换**，每条必须恰好命中一次；多条 edit 按数组顺序累加（可跨文件）。
任一 edit 未命中或命中多次 → 整体失配，不产出任何渲染内容。读文件时 CRLF 归一为 LF，键是技能目录相对路径（`/` 分隔）。

`based_on` 是**写入时源目录的逐文件 sha256**（与 `state.json` 的 `source_sha256` 同口径），
由 `collect --to override` 落盘。它回答「这条补丁写完之后上游动过哪些文件」：`status` 拿它与当前源目录求差，
有差异时打一行 `提示：… 覆盖层基线已过期（上游改过 a、b）`，**不改任何状态词**。
老记录没有这个字段按「未知基线」处理，不报错、不产出提示。

坏记录（JSON 解析失败、`edits` 形状不对、`only_on` 写错）只影响它自己那个技能：
`status` 记一条 `unreadable-record` 告警并按「无覆盖层」继续盘点；`sync` 把该技能判 `blocked`
（绝不按上游原文静默铺下去，那等于悄悄丢掉补丁）；`collect --to override` 直接拒绝，要求先修好或删掉。

T04（投射）直接调用 `src/lib/override.ts`，不要自己再实现一遍：

```ts
readOverrides(registryRoot: string | null): { records: Map<string, OverrideRecord>, broken: BrokenOverride[] }
overrideAppliesOn(record: OverrideRecord, target: string): boolean   // only_on 为空 = 全站点
assertOverrideScopes(overrides, index): void   // fork/project 冲突硬错，sync 也须先调它
renderOverride(skill: { name: string; dir: string }, record: OverrideRecord): OverrideRenderResult
// ok: true  → { files: Map<string, Buffer>, changed_files, source_sha256, rendered_sha256 }
//             files 里未命中 edit 的文件是原始字节（二进制附件不经字符串），命中 edit 的按新文本
// ok: false → { diagnostics }（无内容：不投射、不删除、保留上一个已部署版本）
```

status 侧的判定：失配 → `override-stale`（留在 `skills[]`，人类输出给文件名 + 行号 + 近似锚点上下文，
stderr 加一条 `override-stale` 告警）；套用成功且部署内容等于 `rendered_sha256` → `overridden`；
套用成功但部署内容不同 → 沿用 T02 的 drifted/clean 口径。`only_on` 不含当前 target 时按「无覆盖层」处理，不判 stale。
