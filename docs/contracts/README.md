# 契约目录

每一票定稿的共享语义各占一个文件，标题带定稿票号。`src/README.md` 只讲骨架与跨票通用约定，
不再追加「T0x 约定」章节——每票都往同一个文件追加，合并必冲突。

| 契约 | 文件 | 定稿票 |
|---|---|---|
| 命令面（动词与帮助顺序） | [`commands.md`](commands.md) | 全体 |
| status 与 status.json | [`status.md`](status.md) | #16 |
| 覆盖层渲染 | [`override.md`](override.md) | #17 |
| sync 与 state.json | [`sync.md`](sync.md) | #18 |
| 上游观测与升级 | [`upstream.md`](upstream.md) | #19 |
| lint 与 adopt | [`adopt.md`](adopt.md) | #21 |
| fork 与 collect | [`fork-collect.md`](fork-collect.md) | #23 |
| dashboard | [`dashboard.md`](dashboard.md) | #26 |

## 改契约的流程

共享字段一旦被别的票读过，改动就是跨票事件，按顺序来：

1. 先在本票的 issue 里评论：改哪个字段或语义、影响哪些已合并的票、旧数据怎么兼容。
2. 由协调方把影响面广播给在飞的票（否则会出现一边改、一边按旧契约写测试）。
3. 只改自己那份文件，一个契约改动一个 commit（`docs(contracts): ...`），不和实现混在一起。
4. 改完同步更新本文件与 `src/README.md` 索引里的票号。

## 合并纪律

- 解决冲突时**禁止对契约文档整取 `--ours` / `--theirs`**：那会静默丢掉另一侧的章节。
  按小节合并，合并后核对章节数没有减少。
- `src/commands/index.ts` 是生成产物，冲突时直接 `npm run gen` 重写，不要手工合并。
