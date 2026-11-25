---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."
disable-model-invocation: true
---

Implement the work described by the user in the spec or tickets.

If the user passes a ticket reference, fetch it from the issue tracker and state its title before starting. If the reference is ambiguous, ask.

Call the Skill tool with "tdd" where possible, at pre-agreed seams; its seams and anti-pattern rules still apply — only "keep the tests" is overridden below.

Then verify before reviewing.

1. Call the Skill tool with "test-cases". Reuse `.scratch/<feature>/test-cases.md` if it exists; otherwise generate it, then run it.
2. Fill `实测` and `状态` for every case; an unrun case gets `BLOCKED` or `SKIP` plus the reason.

Done when no case is left `未执行` and the numbers are in the design doc's 「验证记录」.

Once done, call the Skill tool with "code-review", per commit (`git diff <sha>~1..<sha>`); it includes 验收复核 — check that the 验证记录 covers every commit. Then write the findings and advance 「已审至提交」 in the design doc.

Commit to the current work branch (`v20.1.3` right now — branches follow the requirement's version), not whatever HEAD happens to be — run `git branch --show-current` first.

## 本仓覆盖（其余按上面的通用流程）

- **TDD 只做本地**：`/tdd` 写测试、跑绿、确认行为，**提交前删掉**；`src/test` 不留文件，`pom.xml` 的 surefire 不动。「最后跑一次全量测试」在本仓不适用，实际跑的是编译 + 用完即删的临时校验。
- **验收是真机 SQL 对拍**，不是测试绿：连 dev 库跑与 Service 等价的 SQL，与接口返回逐字段对照。
- **seam 指验证点**（哪条 SQL、哪张表、哪个权限账号），开工前写进票里，不是测试 fixture。
- 细节与理由见 `docs/agents/testing.md`；分支与推送见 `docs/agents/git.md`；按提交审查与「已审至提交」见 `docs/agents/review.md`。
