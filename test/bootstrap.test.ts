import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, REPO_ROOT } from "./helpers/world.js";

const BOOTSTRAP = join(REPO_ROOT, "scripts", "bootstrap.mjs");

/** 临时中心仓：有 package.json 就够，--dry-run 不该碰别的东西。 */
function fakeRegistry(world: ReturnType<typeof createWorld>, name = "checkout"): string {
  const dir = join(world.root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "fake", version: "0.0.0" })}\n`);
  return dir;
}

function configPath(world: ReturnType<typeof createWorld>): string {
  return join(world.home, ".codebuddy", ".skills", "config.json");
}

test("--dry-run 只打印计划，不写配置、不装依赖、不生成启动器", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  const repo = fakeRegistry(world);

  const result = world.runNode(BOOTSTRAP, ["--dry-run"], {
    env: world.env({ SKILLS_REPO_ROOT: repo }),
  });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /--dry-run/);
  assert.match(result.stdout, /sync/);
  assert.ok(!existsSync(configPath(world)), "不应写本机配置");
  assert.ok(!existsSync(join(repo, "node_modules")), "不应装依赖");
  assert.ok(!existsSync(join(world.home, ".local", "bin", "skills")), "不应生成启动器");
});

test("本机配置已指向另一个中心仓时拒绝改指向", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  const repo = fakeRegistry(world);
  mkdirSync(join(world.home, ".codebuddy", ".skills"), { recursive: true });
  writeFileSync(
    configPath(world),
    `${JSON.stringify({ registry: "d:/somewhere/else", targets: {}, active_forks: {} })}\n`,
  );

  const result = world.runNode(BOOTSTRAP, [], { env: world.env({ SKILLS_REPO_ROOT: repo }) });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /--force/);
  assert.equal(JSON.parse(readFileSync(configPath(world), "utf8")).registry, "d:/somewhere/else");
});

test("未知参数按用法错误退出", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  const repo = fakeRegistry(world);

  const result = world.runNode(BOOTSTRAP, ["--nope"], { env: world.env({ SKILLS_REPO_ROOT: repo }) });

  assert.equal(result.code, 2);
  assert.match(result.stderr, /用法/);
});
