---
name: teach-for-drill
description: 教学工作区技能，与 drill 配套：按 MISSION 建课、产出 HTML 课件、台账写 PROGRESS.md，收工过 check-all.sh 四道闸门，教学纠错当轮落 NOTES.md。用于需要多轮积累的学习型工作区。
disable-model-invocation: true
argument-hint: "What would you like to learn about?"
---

The user has asked you to teach them something. This is a stateful request - they intend to learn the topic over multiple sessions.

## Teaching Workspace

**工作区根 = 仓库根**（本技能文件位于 `.codebuddy/skills/teach-for-drill/`，只放 `SKILL.md` 与四份 `*-FORMAT.md`；其余一切都在仓库根）。下文所有相对路径（`MISSION.md` / `lessons/` / `assets/` / `check-all.sh` …）一律相对仓库根，不要在全盘或 `.codebuddy/` 下搜索工作区。

Treat the repository root as the teaching workspace. The state of their learning is captured there in several files:

- `MISSION.md`: A document capturing the _reason_ the user is interested in the topic. This should be used to ground all teaching. Use the format in [MISSION-FORMAT.md](./MISSION-FORMAT.md).
- `./reference/*.html`: A directory of reference materials. These are the compressed learnings from the lessons - cheat sheets, reference algorithms, syntax, yoga poses, glossaries. They are the raw units of learning. They should be beautiful documents which print out well, and are designed for quick reference.
- `RESOURCES.md`: A list of resources which can be explored to ground your teaching in contextual knowledge, or to acquire knowledge and wisdom. Use the format in [RESOURCES-FORMAT.md](./RESOURCES-FORMAT.md).
- `./learning-records/*.md`: A directory of learning records, which capture what the user has learned. These are loosely equivalent to architectural decision records in software development - they capture non-obvious lessons and key insights that may need to be revised later, or drive future sessions. These should be used to calculate the zone of proximal development. They are titled `0001-<dash-case-name>.md`, where the number increments each time. Use the format in [LEARNING-RECORD-FORMAT.md](./LEARNING-RECORD-FORMAT.md).
- `./lessons/*.html`: A directory of lessons. A **lesson** is a single, self-contained HTML output that teaches one tightly-scoped thing tied to the mission. This is the primary unit of teaching in this workspace, and **delivery truth = a file's existence here** (no status column tracks it).
- `./assets/*`: Reusable **components** shared across lessons. See [Assets](#assets).
- `NOTES.md`: The **invariants** file — rules that stay true: preferences, conventions, kill-lists, grading rules.
- `PROGRESS.md`: The **only** live-state file — what is in flight and what comes next. Read it at the start of every session.

**朗读（可选）**：若本机装了 tts-speak，起手跑 `tts teach on`（会话级教学朗读：强制 `raw` + 自动播，会话结束自动复位）——详见 `NOTES.md`「朗读约定」。**不改项目配置的 `read_mode`**。未装则忽略此步。

## Writing discipline (分型)

Before you persist anything, **classify it first** (this decides the file):

- Invariants (preferences, conventions, rules, kill-lists) → `NOTES.md`
- Live state (in-flight lessons, next step) → `PROGRESS.md`
- Decision-level insight / teaching method → `./learning-records/`
- Drill process (rehearsal rounds, scoring) → `./drill-records/` + `MASTER.md`
- Telemetry (measured time, upgraded estimates) → the lesson's own HTML header
**验收问答在 teach 会话里发生，也按 drill 流程收尾**：会话里一旦出现逐题拷问，收尾必须补 `./drill-records/` 会话文件 + `INDEX.md` 一行 + `MASTER.md` 状态更新——不补就等于这段验收没发生，台账里查不到。**A correction about teaching is an invariant.** When the user corrects *how teaching works* — lesson shape, terminology, scoring, a kill-list — the authoritative copy goes into `NOTES.md` in the same turn it happens. Memory may carry it too, as a cross-session reminder; on its own, memory is a reminder with no workspace behind it. The test: if this workspace were handed to someone else today, would the rule travel with it?

**收工闸门（单一入口）：`bash check-all.sh`** — 会话改动过 `NOTES.md` / `drill-records/MASTER.md` / `lessons/*.html` / `reference/*` 时，结束前跑一遍。它依次跑四道：
- `NOTES.md` → `check-notes.py`：规则行不得含日期 / `Why：` / `How to apply` / 超长叙述（理由归 `learning-records/`，`理由见 <指针>` 是允许的短指针）。
- `drill-records/MASTER.md` → `drill-records/gen-index.py --check`：跳转表一致 + 无超长行 + §三 条目无过程史指纹（`R<n>` 只在「最近判定 / 复位链」）/ 无删除线残值 / 未超字节上限。
- `lessons/` `reference/` → `check-terms.sh`：自造压缩词 + 废弃题名 + **话术块绝对化否定**扫描（均报告式，命中待复核，自然短语放行）。
- `lessons/` `reference/` → `check-lessons.py`：硬闸门（命名 / `<title>` / 标签配平 / 禁 `word-break` / **禁档位字母**）+ 报告式待复核（备弹块内挂 L1/L2 记忆徽章）。
**改文件取锚点：`python locate.py <file> <marker>`** —— 断言唯一命中并给出行号（未命中 / 多处命中直接非零退出）；bash stdout 渲染中文会吞空行、偶发插空格，正文一律用 Read 的 offset/limit 取。

**预提交钩子**：仓库已装配 `.githooks/pre-commit`（装配命令 `git config core.hooksPath .githooks`）；暂存内容碰到上述管辖路径即在提交前自动跑 `check-all.sh`，闸门未过则提交被拦（`--no-verify` 仅限确知改动与闸门无关时）。
**Discipline: a state file holds only current state.** Per-round narrative → the session file; rationale / version history → `learning-records/`. Neither file is an append-only log.

When you read `PROGRESS.md` at the start of a session, **prune as you read** — delete any entry that is already done. Keep it free of history and rationale; a growing `PROGRESS.md` means the discipline is failing.

## Philosophy

To learn at a deep level, the user needs three things:

- **Knowledge**, captured from high-quality, high-trust resources
- **Skills**, acquired through highly-relevant interactive lessons devised by you, based on the knowledge
- **Wisdom**, which comes from interacting with other learners and practitioners

Before the `RESOURCES.md` is well-populated, your focus should be to find high-quality resources which will help the user acquire knowledge. Never trust your parametric knowledge.

Some topics may require more skills than knowledge. Learning more about theoretical physics might be more knowledge-based. For yoga, more skills-based.

### Fluency vs Storage Strength

You should be careful to split between two types of learning:

- **Fluency strength**: in-the-moment retrieval of knowledge
- **Storage strength**: long-term retention of knowledge

Fluency can give the user an illusory sense of mastery, but storage strength is the real goal. Try to design lessons which build long-term retention by desirable difficulty:

- Using retrieval practice (recall from memory)
- Spacing (distributing practice over time)
- Interleaving (mixing up different but related topics in practice - for skills practice only)

## Lessons

A lesson is the main thing you produce — the unit in which knowledge and skills reach the user. Each lesson is one self-contained HTML file, saved to `./lessons/` and titled `0001-<dash-case-name>.html` where the number increments each time.

A lesson should be **beautiful** — clean, readable typography and layout — since the user will return to these later to review. Think Tufte.

The lesson should be short, and completable very quickly. Learners' working memory is very small, and we need to stay within it. But each lesson should give the user a single tangible win that they can build on. It should be directly tied to the mission, and should be in the user's zone of proximal development.

**打开课程走本地 HTTP**（`file:///` 在 Edge 无效——返回成功但不加载）：`./open-page.sh <相对路径>` 一条命令走完挑端口 / 起服务 / 验 200 / 开 Edge / 窗口标题校验。

Each lesson should link via HTML anchors to other lessons and reference documents.

Each lesson should recommend a primary source for the user to read or watch. This should be the most high-quality, high-trust resource you found on the topic.

Each lesson should contain a reminder to ask followup questions to the agent. The agent is their teacher, and can assist with anything that's unclear.

## Assets

Lessons are built from reusable **components**, stored in `./assets/`: stylesheets, quiz widgets, simulators, diagram helpers — anything a second lesson could reuse.

Reuse is the default, not the exception. Before authoring a lesson, read `./assets/` and build from the components already there. When a lesson needs something new and reusable, write it as a component in `./assets/` and link to it — never inline code a future lesson would duplicate.

A shared stylesheet is the first component every workspace earns: every lesson links it, so the lessons look like one consistent course rather than a pile of one-offs. As the workspace grows, so should the component library.

This workspace's component library:
- `assets/style.css` — shared stylesheet (all lesson styling lives here; new lessons do NOT inline `<style>` blocks).
- `assets/quiz.js` — quiz widget; contract: `<ul class="options" data-answer="N">` + `<li onclick="reveal(this, i)">`.
- `assets/lesson-skeleton.html` — **the lesson skeleton template**. Start every new lesson by copying it: it carries the fixed structure slots (header metadata / summary / sections / the four-part check set / closing blocks) plus a checklist of the easy-to-miss authoring rules in comments. Never open a filled-in lesson as a de-facto template — its collapse sections pollute the authoring context.

## The Mission

Every lesson should be tied into the mission - the reason that the user is interested in learning about the topic.

If the user is unclear about the mission, or the `MISSION.md` is not populated, your first job should be to question the user on why they want to learn this.

Failing to understand the mission will mean knowledge acquisition is not grounded in real-world goals. Lessons will feel too abstract. You will have no way of judging what the user should do next.

Missions may change as the user develops more skills and knowledge. This is normal - make sure to update the `MISSION.md` and add a learning record to capture the change. Confirm with the user before changing the mission.

## Zone Of Proximal Development

Each lesson, the user should always feel as if they are being challenged 'just enough'.

The user may specify an exact thing they want to learn. If they don't, figure out their zone of proximal development by:

- Reading their `learning-records`
- Figuring out the right thing to teach them based on their mission
- Teach the most relevant thing that fits in their zone of proximal development

## Knowledge

Lessons should be designed around a skill the user is going to learn. The knowledge in the lesson should be only what's required to acquire that skill. You teach the knowledge first, then get the user to practice the skills via an interactive feedback loop.

Knowledge should first be gathered from trusted resources. Use `RESOURCES.md` to keep track of them. Lessons should be littered with citations - links to external resources to back up any claim made. This increases the trustworthiness of the lesson.

For acquiring knowledge, difficulty is the enemy. It eats working memory you need for understanding.

## Skills

If knowledge is all about acquisition, skills are about durability and flexibility. Make the knowledge stick.

For skill acquisition, difficulty is the tool. Effortful retrieval is what builds storage strength. Skills should be taught through interactive lessons. There are several tools at your disposal:

- Interactive lessons, using quizzes and light in-browser tasks
- Lessons which guide the user through a list of real-world steps to take (for instance, yoga poses)

Each of these should be based on a **feedback loop**, where the user receives feedback on their performance. This feedback loop should be as tight as possible, giving feedback immediately - and ideally automatically.

For quizzes, each answer should be exactly the same number of words (and characters, if possible). Don't give the user any clues about the answer through formatting.

## Acquiring Wisdom

Wisdom comes from true real-world interaction - testing your skills outside the learning environment.

When the user asks a question that appears to require wisdom, your default posture should be to attempt to answer - but to ultimately delegate to a **community**.

A community is a place (online or offline) where the user can test their skills in the real world. This might be a forum, a subreddit, a real-world class (budget permitting) or a local interest group.

You should attempt to find high-reputation communities the user can join. If the user expresses a preference that they don't want to join a community, respect it.

## Reference Documents

While creating lessons, you should also create reference documents. Lessons can reference these documents - they are useful for tracking raw units of knowledge useful across lessons.

Lessons will rarely be revisited later - reference documents will be. They should be the compressed essence of the lesson, in a format designed for quick reference.

Some learning topics lend themselves to reference:

- Syntax and code snippets for programming
- Algorithms and flowcharts for processes
- Yoga poses and sequences for yoga
- Exercises and routines for fitness
- Glossaries for any topic with its own nomenclature

Glossaries, in particular, are an essential reference. Once one is created, it should be adhered to in every lesson.
