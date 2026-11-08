import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** 读契约表，按出现顺序返回动词名。表是本仓唯一的命令顺序来源。 */
export function readCommandOrder(repoRoot = root) {
  const file = join(repoRoot, "docs", "contracts", "commands.md");
  const names = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const hit = /^\|\s*`([a-z][a-z0-9-]*)`\s*\|/.exec(line);
    if (hit && hit[1] !== undefined) names.push(hit[1]);
  }
  return names;
}

function commandFiles(repoRoot) {
  return readdirSync(join(repoRoot, "src", "commands"))
    .filter((name) => name.endsWith(".ts") && name !== "index.ts" && name !== "types.ts")
    .map((name) => name.slice(0, -3));
}

function identifier(name) {
  return name.replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase()) + "Command";
}

/**
 * 按契约表重写 src/commands/index.ts。目录与表不一致时抛错，让构建直接失败。
 */
export function generateCommandsIndex(repoRoot = root) {
  const order = readCommandOrder(repoRoot);
  const files = commandFiles(repoRoot);

  const missing = order.filter((name) => !files.includes(name));
  const extra = files.filter((name) => !order.includes(name));
  if (missing.length > 0) {
    throw new Error(
      `docs/contracts/commands.md 列出但没有对应命令文件：${missing.join(", ")}`,
    );
  }
  if (extra.length > 0) {
    throw new Error(
      `src/commands/ 有未登记进 docs/contracts/commands.md 的命令：${extra.join(", ")}`,
    );
  }

  const content = [
    "// 由 scripts/gen-commands-index.mjs 生成，请勿手改。",
    "// 顺序取自 docs/contracts/commands.md，即 --help 里的顺序。",
    ...[...order]
      .sort()
      .map((name) => `import { command as ${identifier(name)} } from "./${name}.js";`),
    'import type { Command } from "./types.js";',
    "",
    "/**",
    " * 命令面固定为一组不重叠的动词，顺序即帮助里的顺序。",
    " * 新增能力只能挂到已有动词上，不要新增动词。",
    " */",
    "export const COMMANDS: readonly Command[] = [",
    ...order.map((name) => `  ${identifier(name)},`),
    "];",
    "",
  ].join("\n");

  writeFileSync(join(repoRoot, "src", "commands", "index.ts"), content);
  return order;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const order = generateCommandsIndex();
    process.stdout.write(`COMMANDS 已生成（${order.length} 个动词）：${order.join(" ")}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
