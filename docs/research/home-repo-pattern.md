# Home Repo 模式与 skills-registry 的关系评估

> 调研日期：2026-11-26
> 问题：Matt Pocock 的 Home Repo 模式是否与本仓现行的「中心仓 + 站点投射」冲突，是否稀释本仓的作用，需不需要适配改造。
> 方法：读一手文章与词典条目，逐条对照本仓契约与代码；本仓事实均可在给出的文件位置复核。

## 0. 结论先行

1. **不是替代关系，是上下层关系。** Home Repo 解决「共享材料放在哪、agent 从哪启动」；本仓解决「这些材料从哪来、上游更新怎么办、本地定制怎么活下来」。前者替代的是每个仓各自一份 AGENTS.md / skills，后者仍是它的供给与治理层。
2. **不存在「消解」。** 即使完全采用 Home Repo，上游坐标（lock/check/upgrade/hold）与定制生命周期（override 重放 / fork / collect）、快照恢复、状态盘点仍然成立。注意：钉 commit 本身 submodule 也能做，差别在升级与本地改动共存的那套流程；共享仓越长期，这套流程越值钱。
3. **确实存在「稀释」，但只稀释项目作用域那一半，而且量级是变量。** 站点按会话的 cwd 选择，所以「在 home 启动」与「在项目启动」可以按任务混用：跨仓规划走 home，单仓深耕仍回项目仓。只有长期 home-first，项目站点才会退到近乎不激活；这时 `projects/` scope、`.skills.json requires`、项目内的 shadowed / orphan 判定、项目覆盖层才失去日常场景。上界是 3 个项目、6 个技能（5 个 `scope=project` + 1 个 `scope=fork` 且 `project_only`），实际损失取决于会话怎么分配。你的仓库结构（多个互不关联的个人项目 + 一个公司项目）不在这个谱系里：Home Repo 的前提不成立，稀释为零；技能由全局站点统一供给，项目站点只服务项目专属技能。
4. **需要适配，但不需要改造架构。** 现在该做的是两件零代码或低成本的事：定位说明、项目技能的归属复核。导航模板、home 站点、多人/多 harness 都等触发条件，不预先做。
5. **Home Repo 当前不采用。** 判据是关联性不是数量：互不关联的个人项目与公司项目不需要聚合；继续在各自项目仓启动，registry 只做供给层。上收 `public/` 是「机器强制 → prose 约定」的交换，带回退触发器。触发条件与启用包见第 5 节。

## 1. Home Repo 是什么（一手定义）

> A Home Repo is one repository that holds your skills, your AGENTS.md and your shared docs. You run your agent in the Home Repo. Its AGENTS.md holds a navigation pointer to each of your other repos, so the agent can open or clone them as it needs to.
> —— aihero.dev/the-home-repo-pattern，更新于 2026-11-12

它要解的问题是：一个项目横跨多个仓时，agent 从其中一个仓启动就只看得见那一个；技能与 agent 配置在每个仓各留一份，副本逐渐漂移，跨仓规划没有全貌。给出的三条收益是：共享材料只有一处、所有会话有统一启动点、一次会话能跨仓改动。

边界同样明确（原文 FAQ）：

- **放主仓**：跨仓使用的 skills、AGENTS.md 与指针、共享文档（编码规范、术语表、系统级决策）、工具。
- **留在子仓**：只对这个仓成立的东西——它自己的 AGENTS.md、构建与测试命令、仓专属文档。代码、历史、remote、issue 都留在原地。
- **已安装的技能「stays installed」**：从发布仓或市场装的技能不搬进主仓。
- **为什么用仓而不是 `~/.claude/skills`**：「用户目录是过渡方案，理想终态是大家用同一套技能并放在项目里；Home Repo 本身是一个项目，技能跟 git 一起版本化，团队可以共享。」
- **工具观（完整原句）**：「No. Pointers in AGENTS.md and the tools you already have are enough to start. Later, the Home Repo is a good place for tooling, such as a CLI that connects the agent to external services, with the environment variables it needs kept in the same repo.」零工具只针对导航指针这一层；CLI 被明确列为 home 后期的合法居民。
- **规模**：约 20 个仓用一行一个指针；几百个改成按业务域分文件（渐进披露）；几千个才轮到技能市场。

配套推文（2026-11-10）把做法压成一句话：所有 skills、steering、wiki 放一个 home 仓，agent 在 home 里跑，AGENTS.md 里写「For skills, clone mattpocock/skills to ~/repos/skills」这类指针。

## 2. 逐轴对照

| 轴 | Home Repo | skills-registry 现状 | 关系 |
|---|---|---|---|
| 唯一副本 | 共享材料只在主仓一份 | 中心仓是唯一真相源，按站点投射（README 铁律 1） | 同向，机制不同 |
| 技能加载点 | agent 在 home 里跑，技能随仓走 | 按契约只有两个站点：全局 `~/.codebuddy/skills`、项目 `<仓>/.codebuddy/skills`（docs/contracts/sync.md） | 机制不可直接照搬；home 模式在本环境等价于「全局站点 + 仓内导航」 |
| 项目专属材料 | 留在子仓的 AGENTS.md / docs，不进共享技能 | 编码成 `projects/<name>/` + `requires` + `project_only` / `excludes` | **真冲突**：同一事实的两种编码位置 |
| 启动点 | 处方是在主仓启动；不禁止按任务回项目仓 | 在哪个仓启动，就激活哪个站点（src/lib/deploy.ts 的 runProjectSync） | **工作流取舍**：一次会话一个 cwd，但可混合 |
| 上游版本 | 无专用机制；submodule 可钉 commit、bump 即升级，但本地改动要手动 fork 或打补丁，无重放 | lock.json 钉 ref/commit/content_hash，check / upgrade / hold，与 override/fork 共存 | 钉版动作重叠，生命周期不重叠 |
| 本地定制存活 | 无机制；靠 git 分支或手改 | override 锚点重放、fork 变体、collect 回笼、快照恢复 | 本仓独有，不冲突 |
| 回退 | git 历史 | 站点快照 + 回收区（restore / prune） | 重叠，粒度不同 |
| 工具形态 | 导航层零工具；CLI 是后期合法居民，可连外部服务 | 13 条命令、状态契约、看板 | **不冲突**：本仓可作为 home 指向的 tooling |
| 团队与 harness | 团队共享主仓，harness 无关 | 单机、CodeBuddy 单环境（DESIGN 非目标） | 本仓更窄；要跟是产品级改造 |
| 规模 | 20 仓指针，几百仓渐进披露 | 无仓库导航概念 | 可借鉴，不必实现 |

## 3. 一条真冲突，一条工作流取舍，四条伪冲突

**真冲突**

1. **项目知识的落点。** 本仓把「只对这个项目成立」做成技能作用域（`projects/<name>/`、`project_only`、`excludes`）；Home Repo 把它做成子仓 AGENTS.md 与仓专属文档。两套都留着，同一事实会有两个出处。

**工作流取舍（不是冲突）**

- **启动拓扑。** 原文的「In the Home Repo, not inside a single repo」是工作流处方，不是技术约束。一次会话确实只能有一个 cwd，但你可以按任务选：跨仓规划从 home 起，单仓深耕回项目仓起。两种用法本仓都支持，代价只是同一天里两套站点状态都要各自 `sync`。真正要决定的不是「能不能」，而是「默认从哪起、哪些任务破例」。你的仓库结构是多个互不关联的个人项目 + 一个公司项目：没有共享导航需求，这条取舍不存在；默认在各自项目仓启动。

**伪冲突**

1. **单副本。** 两边都要单副本，只是一个靠「不复制」，一个靠「从中心仓投射」。
2. **版本化。** submodule 也能钉 commit、bump 指针就是升级；本仓的差别不是「能钉版」，而是钉版之后还能重放本地改动、保留基线提示、区分有意落后。把「git 做不到」当护城河，会被一个 submodule + AI 的组合证伪。
3. **工具必要性。** 原文的「No」只回答「起步要不要工具」，紧接着就说 home 后期适合放 CLI。本仓恰好可以成为那个 tooling；这不是冲突。
4. **团队共享。** 本仓是单机，但中心仓天然可共享；真正缺的是多人写入与多 harness，不是 Home Repo 这个概念。

## 4. 是否稀释本仓的作用

按能力分项判断：

| 能力 | home-first 之后 | 判断 |
|---|---|---|
| 上游坐标与升级（vendor/lock/check/upgrade/hold） | 仍需要；submodule 能钉版，但升级与本地改动共存仍需流程 | 不受影响，价值上升 |
| 定制存活（override/fork/collect） | 仍需要；Home Repo 对「已安装技能」明确没有方案 | 不受影响，是差异化 |
| 回退（snapshot/restore/prune） | 与 git 有重叠，但站点级回退仍独有 | 略降，仍成立 |
| 多站点分发与遮蔽（global/project、shadowed/orphan） | home-only 时项目站点不激活；混合用法下仍在单仓深耕时生效 | 按工作流分配缩水，不是归零 |
| 项目采纳（adopt --to projects、unadopt 项目路径、collect --project） | 只在混合用法的项目腿上有场景 | 随项目腿使用频率下降 |
| 状态盘点与看板 | 站点变少，图更简单 | 保留，信息量下降 |
| 工具接入 | 原文把 CLI 列为 home 后期合法居民 | 不受影响，反而是位置 |

现状量化：`projects/` 下 3 个项目、6 个技能（flowable-plus 1、intelligent-control-platform 4、pingpong 1）；按 scope 拆是 5 个 `project` + 1 个 `fork` 且 `project_only`（pingpong/teach），六者都只投项目站点。`public/` 6 个、`vendor/matt-pocock` 27 个。`overrides/` 4 份里，3 份 `only_on` 仅列 `codebuddy-global`，1 份（implement）`only_on` 为空即全站点，没有项目专属覆盖层；home 模式只削掉它在项目站点那一腿，全局仍生效。重数方法：`find projects -name skill.json | wc -l`、`find overrides -name override.json | wc -l`。也就是说，被稀释的是少数派路径，不是主路径。

结论：**消解不成立；稀释成立，但只稀释项目作用域，且量级由工作流决定。** home-first 是上界，混合用法是下界——项目站点继续服务单仓深耕。重心仍应从「往项目里铺技能」转向「治理一套长期共享的技能供给」，但这是资源配置判断，不是「项目站点没用了」的判断。

还要区分「能力权重变化」与「模式冲突」：副本收敛成一个后，遮蔽、回收、多站点分发的价值确实下降，但这是本仓内部权重变化，不是与 Home Repo 的冲突，不能拿来当冲突论据。

## 5. 决策与适配建议

### 先定锚点：当前不采用 Home Repo，等触发条件

Matt 的 setup prompt 把「新仓还是既有仓」列为 Step 1 必须回答的问题。这里更前置的答案是「现在不需要」，而且判据不是仓库数量，是**关联性**：Home Repo 聚合的是多个相关仓之间共享的 steering、技能与跨仓上下文。多个互不关联的个人小项目 + 一个公司项目，既没有第二份共享材料可去重，也没有跨仓功能要规划；把个人与公司的上下文塞进同一个 home，只会制造污染，还多一层启动路径。

**关联性复核（2026-11-26）：** flowable-plus 的构建坐标是 `io.github.flowable.plus:flowable-plus:1.1.0`；在 intelligent-control-platform 的 `pom.xml`、`*.xml`、`*.gradle`、`package.json`、`*.yml`、`*.properties` 中按 `flowable[-_.]?plus` 扫描，零命中，两者无构建期依赖。其余个人项目未逐一扫描，按同一方法抽查即可；判据是构建期引用，文档或技能描述里提到不算。

**决定：不启用 Home Repo，各自在项目仓启动。** 技能由全局站点统一供给，项目专属技能留在各自的项目站点；registry 只做资产库，不做 launch pad。项目侧 6 个技能不动。公司项目的 CODEBUDDY.md 与内部规范留在公司仓，不为了统一搬进个人 registry；确需共用时，先确认 registry 的可见性允许承载。

**启用触发（任一命中再回来做）：** 两个及以上**互相关联**的仓开始共享同一套 AGENTS.md / 规范 / 技能；同一份**手工维护、非投射产生**的材料（如同一份 coding-standards.md）在两个仓各自演化——`sync` 投射出来的副本不算；一个功能需要同时改两个仓。互不关联的项目再多也不触发。

**触发后的启用包（现在不建）：** registry 当 home（零新仓）；导航实例写 `AGENTS.local.md`（gitignore），`CODEBUDDY.md` 留一行「跨仓导航见 AGENTS.local.md，不存在则跳过」；模板放 `docs/agents/home-repo.md`。

**上收信号（已经在用 home 会话时）：** 仍留在项目侧的技能在 home 会话里不可达，说明它有跨仓使用需求——把它上收 `public/`，或启用 home 站点。这是上收信号，不是回退信号。

### 现在做（零代码或极低成本）

1. **把关系写进定位。** 在 README / DESIGN 加一节：Home Repo 是多仓导航层，适用于互相关联的仓；当前（互不关联的个人项目 + 公司项目）不采用。本仓是技能供给与治理层，与仓数无关。触发条件与启用包指向本调研第 5 节。避免以后把两者当竞品反复讨论。
2. **复核 6 个项目侧技能的归属（只做判据级拆分）。** 按 docs/customization-paths.md 的仓内卫生判据过一遍：把跨项目成立的判据抽出来，环境事实留在项目侧。这一步与 Home Repo 无关，现在就做。是否把整份技能迁到 `public/` 由启用触发或上收信号决定，现在不迁。

### 若上收 public/：代价与回退触发器

`requires` / `project_only` 是机器强制的加载边界；「全局可用 + 文档声明适用项目」只是 prose 约定。上收等于用强制换约定：6 个技能进入全局命名空间，适用性判断从部署期（sync 决定投不投）挪到阅读期（agent 读 description 自己判断）。n=6 时噪声可控，值得做，但要把回退写清：

- 项目侧技能到两位数，或全局描述里「仅用于某项目」的限定语明显增多；
- 出现一次误触发——在 A 项目调用了只该给 B 项目的技能，或 agent 在错误项目里读了项目专属文档。

任一条命中，就重评两个选项：home 站点（把技能物化进 home，按站点套用）或按项目条件加载。命中之前不预先造机制。

### 观察，先不做

3. **home 站点类型**（把全局技能物化进 `<home>/.codebuddy/skills`）。推迟的理由是 YAGNI，不是违律：投射本来就是受控复制，原文 FAQ 也给出「把仓 clone 进 home 再 gitignore」的变体，物化后用 gitignore 排除与单一真相源并不冲突。真正的理由是：只要 CodeBuddy 仍加载全局目录，全局站点已经覆盖这个需求。等出现「技能要随主仓 clone 即可用、不依赖本机全局配置」的真实需求再评估。
4. **多人 / 多 harness。** 这是 Home Repo 真正的增量场景，也是本仓 DESIGN 明确排除的范围。等出现团队共享主仓的真实需求再立项，不要为了概念对齐预先改数据模型。

### 不做

5. **不要因为 Home Repo 删掉项目站点。** 它的存续价值不在当前存量，而在两个场景：单仓深耕需要按仓收窄技能集；将来多项目或混合用法时，它是唯一的作用域机制。删了会把「项目专属」逼回全局，制造新的噪声。保持可用、不再加码即可。
6. **不要在 registry 里做仓库发现/指针自动生成。** 那是 agent 侧的文件系统与 git 操作（原文也是让 agent 自己盘点），不是资产库的职责；做了会让资产库承担本机发现，并把路径写进版本库。

## 6. 一句话回答

Home Repo 不消灭这个项目，它只是把「技能放哪、从哪启动」从每仓一份改成一处。护城河不是「钉版」——submodule 也能把 commit 钉死；护城河是钉版之后的一整套集成生命周期：上游升级与本地 override 重放共存、fork 基线提示、hold 区分有意落后、collect 回笼、失败即信号的快照回退。可复刻的是代码，不可速成的是这些坐标、历史与策展积累。当前是多个互不关联的项目（个人 + 公司），不启用 home；技能仍由全局站点供给，registry 的价值与仓数无关。等出现互相关联、需要跨仓协作的仓，再按第 5 节的触发条件启用。要改的不是架构，是重心：**从可复刻的分发层，挪到不可速成的治理层；项目站点保持可用，但不继续加码。**

## 7. 来源

- Matt Pocock, *The Home Repo Pattern*（更新于 2026-11-12）— https://www.aihero.dev/the-home-repo-pattern
- AI Coding Dictionary, *Home Repo* — https://www.aihero.dev/ai-coding-dictionary/home-repo
- 推文存档（2026-11-10）— https://archive.codenewsletter.ai/2120260969750540327
- 原文 FAQ 原句：`No. Pointers in AGENTS.md and the tools you already have are enough to start. Later, the Home Repo is a good place for tooling, such as a CLI that connects the agent to external services, with the environment variables it needs kept in the same repo.`；`Should I use git submodules? You can. At 5-10 repos a submodules-style setup is fine. Plain pointers do the same job without submodules.`；`Some setups clone the repos inside the Home Repo and gitignore them instead.`（commit 级钉版是 git submodule 的语义，不是原文的话）
- 本仓事实：README「四条铁律」；docs/contracts/sync.md「项目站点（T06 定稿）」；src/lib/deploy.ts 的 runProjectSync（项目站点只投项目自有技能与 mode: project 引用）；lock.json（matt-pocock v1.3.2，27 个技能）；各 `skill.json` 的 scope/targets 汇总。
- 相关前作：docs/research/skill-management-landscape.md（生态盘点，未覆盖 Home Repo 这一层）。
