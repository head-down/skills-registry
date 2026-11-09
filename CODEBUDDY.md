## 本地命令

- 构建：`npm run build` → `dist/`，同时按 `docs/contracts/commands.md` 重新生成命令表；产物入库后不许手改。
- 全量测试：`npm test`（先 `pretest` 构建再跑 `.test-dist`，约两百条）。
- 只跑一条：`npm run pretest && node --test .test-dist/test/<name>.test.js`。定位失败用例别先跑全量。
- 改完 `public/` 里的技能记得 `node dist/cli.js sync`，否则站点会显示 drifted。

## 代码地图

- `src/lib/registry.ts` `readRegistry` — 扫五类 scope、解析 skill.json（字段白名单在此）
- `src/lib/deploy.ts` `planSkill`/`runSync` — 投到哪个站点、同名冲突、覆盖层套用
- `src/lib/override.ts` `readRecord`/`overrideAppliesOn` — 覆盖层记录校验与 `only_on` 作用域（sync 据此决定是否套用）
- `src/lib/status.ts` `computeStatus` — 状态词与 orphan/shadowed/zombie 判定
- `src/lib/binding.ts` `resolveRequires` — `.skills.json` 的 requires 解析
- `src/lib/ownership.ts` `projectOwned`/`projectOwnedNames` — 项目站点归属判定（sync 冲突与 collect 可收性共用）
- `src/lib/pack-upgrade.ts` `applyPackVersion` — 升级/回滚时 skill.json 的继承与重写

## Agent skills

### Issue tracker

Issues and specs for this repo live as GitHub issues. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles map 1:1 to their label strings. See `docs/agents/triage-labels.md`.

### 契约文档

改 `skill.json` 字段、站点语义、部署或状态判定，都算动共享字段：先读 `docs/contracts/README.md` 的索引表，再只打开相关那一份；解决契约冲突也先读它。

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.