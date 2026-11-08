import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { test } from "node:test";
import { CLI_PATH, createWorld, REPO_ROOT } from "./helpers/world.js";

const CONTRACT_PATH = join(REPO_ROOT, "docs", "contracts", "commands.md");

/** 期望值取自命令面契约表，本文件不重复写动词清单。 */
function contractCommands(): string[] {
  return readFileSync(CONTRACT_PATH, "utf8")
    .split(/\r?\n/)
    .map((line) => /^\|\s*`([a-z][a-z0-9-]*)`\s*\|/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);
}

test("--version 打印 7 位 commit sha 与 ISO 构建时间", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const result = world.run(["--version"]);

  assert.equal(result.code, 0);
  assert.match(result.stdout, /^skills [0-9a-f]{7} \(built \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\)\n$/);
  assert.equal(result.stderr, "");
});

test("--version 的 sha 等于仓库当前 HEAD，跑的不是旧构建", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const head = spawnSync("git", ["rev-parse", "--short=7", "HEAD"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  }).stdout.trim();

  const result = world.run(["--version"]);

  assert.equal(result.code, 0);
  assert.match(result.stdout, new RegExp(`^skills ${head} \\(built \\d{4}-\\d{2}-\\d{2}T[^)]+\\)\\n$`));
});

test("--version --json 的 stdout 只有 JSON", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const result = world.run(["--version", "--json"]);

  assert.equal(result.code, 0);
  const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsed), ["built_at", "sha"]);
  assert.match(String(parsed.sha), /^[0-9a-f]{7}$/);
  assert.match(String(parsed.built_at), /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(result.stdout.endsWith("\n"));
  assert.ok(!result.stdout.includes("skills "), "stdout 不得混入人类可读文案");
});

test("未知命令以 2 退出并在 stderr 说明", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const result = world.run(["nope"]);

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /未知命令/);
  assert.match(result.stderr, /nope/);
});

test("未知全局选项以 2 退出", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const result = world.run(["--bogus"]);

  assert.equal(result.code, 2);
  assert.match(result.stderr, /未知全局选项/);
});

test("没有命令时以 2 退出并打印用法", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const result = world.run([]);

  assert.equal(result.code, 2);
  assert.match(result.stderr, /用法/);
});

test("--help 以 0 退出并列出全部命令与退出码", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const result = world.run(["--help"]);

  assert.equal(result.code, 0);
  for (const name of contractCommands()) {
    assert.match(result.stdout, new RegExp(`^\\s*${name}\\s`, "m"), `帮助缺少命令 ${name}`);
  }
  assert.match(result.stdout, /退出码/);
});

test("帮助的命令块与命令面契约表逐行一致，无重复、无多余", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const result = world.run(["--help"]);

  assert.equal(result.code, 0);
  const block = result.stdout.split("命令：")[1]?.split("全局选项：")[0] ?? "";
  const names = block
    .split("\n")
    .map((line) => line.trim().split(/\s+/)[0])
    .filter((name): name is string => name !== undefined && name.length > 0);
  assert.deepEqual(names, contractCommands(), "帮助里的动词与顺序必须与 docs/contracts/commands.md 一致");
});

test("测试唯一的入口是编译后的 dist/cli.js", () => {
  assert.ok(existsSync(CLI_PATH), "先运行 npm run build");
  assert.ok(CLI_PATH.split(sep).includes("dist"), CLI_PATH);
  assert.ok(!CLI_PATH.split(sep).includes("src"), CLI_PATH);
});
