import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { generateCommandsIndex } from "./gen-commands-index.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

function gitSha() {
  const result = spawnSync("git", ["rev-parse", "--short=7", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.status === 0) {
    const sha = result.stdout.trim();
    if (/^[0-9a-f]{7,}$/.test(sha)) return sha.slice(0, 7);
  }
  return "0000000";
}

// 命令注册表是生成产物：目录与 docs/contracts/commands.md 不一致时构建直接失败。
try {
  generateCommandsIndex(root);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
if (!existsSync(tsc)) {
  process.stderr.write("找不到 typescript，请先在仓库根目录运行 npm install。\n");
  process.exit(1);
}

// 构建信息写入源码树（gitignore），随 tsc 一起编进产物，运行时不读额外文件。
mkdirSync(join(root, "src", "generated"), { recursive: true });
writeFileSync(
  join(root, "src", "generated", "build-info.ts"),
  [
    "// 由 scripts/build.mjs 生成，请勿手改。",
    `export const BUILD_SHA = ${JSON.stringify(gitSha())};`,
    `export const BUILD_AT = ${JSON.stringify(new Date().toISOString())};`,
    "",
  ].join("\n"),
);

// 清空产物目录，避免删掉的源码留下陈旧 js。
rmSync(join(root, "dist"), { recursive: true, force: true });

const result = spawnSync(process.execPath, [tsc, "-p", join(root, "tsconfig.json")], {
  cwd: root,
  stdio: "inherit",
});
process.exit(result.status ?? 1);
