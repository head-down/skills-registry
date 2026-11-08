## 本地命令

- 构建：`npm run build` → `dist/`，同时按 `docs/contracts/commands.md` 重新生成命令表；产物入库后不许手改。
- 全量测试：`npm test`（先 `pretest` 构建再跑 `.test-dist`，约两百条）。
- 只跑一条：`npm run pretest && node --test .test-dist/test/<name>.test.js`。定位失败用例别先跑全量。
- 改完 `public/` 里的技能记得 `node dist/cli.js sync`，否则站点会显示 drifted。

## Agent skills

### Issue tracker

Issues and specs for this repo live as GitHub issues. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles map 1:1 to their label strings. See `docs/agents/triage-labels.md`.

### 契约文档

跨票共享的字段与语义按票拆在 `docs/contracts/`；动共享字段或解决契约文档冲突前先读 `docs/contracts/README.md`。

### Domain docs

Single-context: `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.