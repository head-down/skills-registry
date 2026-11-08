import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const result = spawnSync("git", ["config", "core.hooksPath", ".githooks"], {
  cwd: root,
  encoding: "utf8",
});

if (result.status !== 0) {
  process.stderr.write((result.stderr || "") + "git config 失败，确认当前目录是 git 仓库。\n");
  process.exit(1);
}
process.stdout.write("已启用 .githooks：pre-commit 跑构建，pre-push 跑全量测试。\n");
