import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  skillFiles,
  writeConfig,
  writeJson,
  writeProjectManifest,
  writeRegistrySkill,
} from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";function writeSkill(world: World, dir: string, files: Record<string, string>): string {
  const root = join(world.project, dir);
  mkdirSync(root, { recursive: true });
  for (const [relative, content] of Object.entries(files)) {
    const path = join(root, relative);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}function sourceSkill(world: World, name: string, body = "正文。\n"): string {
  return writeSkill(world, name, {
    "SKILL.md": `---\nname: ${name}\ndescription: ${name} 的技能\n---\n\n${body}`,
    "notes.md": "补充说明。\n",
  });
}

function git(world: World, args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: world.registry,
    encoding: "utf8",
  });
  return (result.stdout ?? "").trim();
}

function commitRegistry(world: World, message: string): void {
  git(world, ["add", "-A"]);
  git(world, ["commit", "-q", "-m", message]);
}

function registryStatus(world: World): string {
  return git(world, ["status", "--porcelain"]);
}

function lastCommit(world: World): string {
  return git(world, ["log", "-1", "--pretty=%s"]);
}

function manifestOf(world: World): Record<string, unknown> {
  return JSON.parse(readFileSync(join(world.project, ".skills.json"), "utf8")) as Record<string, unknown>;
}

function registryJson(world: World, relative: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(world.registry, relative), "utf8")) as Record<string, unknown>;
}

function snapshots(world: World): string[] {
  try {
    return readdirSync(join(world.project, ".skills", "snapshots")).sort();
  } catch {
    return [];
  }
}

test("adopt 到 public：目录入库、元数据落盘、requires 改写、项目副本删除、一个 commit、快照在位", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  const source = sourceSkill(world, "alpha");
  const original = readFileSync(join(source, "SKILL.md"), "utf8");

  const result = world.run(["adopt", "alpha", "--to", "public"], { cwd: world.project });

  assert.equal(result.code, 0, result.stderr);
  assert.ok(existsSync(join(world.registry, "public", "alpha", "SKILL.md")));
  assert.ok(existsSync(join(world.registry, "public", "alpha", "notes.md")));

  const meta = registryJson(world, "public/alpha/skill.json");
  assert.equal(meta.scope, "public");
  assert.deepEqual(meta.targets, ["codebuddy-global"]);
  const adopted = meta.adopted as Record<string, unknown>;
  assert.equal(typeof adopted.at, "string");
  assert.match(String(adopted.at), /^\d{4}-\d{2}-\d{2}$/);

  const manifest = manifestOf(world);
  assert.equal(typeof manifest.project, "string");
  assert.deepEqual(manifest.requires, [{ name: "alpha", mode: "global" }]);

  assert.ok(!existsSync(source), "项目副本应被删除");
  assert.equal(lastCommit(world), `adopt: alpha from ${String(manifest.project)}`);
  assert.equal(registryStatus(world), "", "采纳后工作区必须干净");

  const dirs = snapshots(world);
  assert.equal(dirs.length, 1, `快照数量：${dirs.join(",")}`);
  assert.match(dirs[0] ?? "", /^adopt-alpha-\d{8}T\d{6}Z$/);
  assert.equal(readFileSync(join(world.project, ".skills", "snapshots", dirs[0] ?? "", "SKILL.md"), "utf8"), original); 
});

test("没有 .skills.json 时创建，含 project 字段", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  sourceSkill(world, "beta");

  const result = world.run(["adopt", "beta", "--to", "public"], { cwd: world.project });

  assert.equal(result.code, 0, result.stderr);
  const manifest = manifestOf(world);
  assert.equal(manifest.project, "project");
  assert.deepEqual(manifest.requires, [{ name: "beta", mode: "global" }]);
});

test("同 scope 撞名被拒绝，registry 保持原样", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeRegistrySkill(world, "public/alpha", skillFiles("alpha"));
  commitRegistry(world, "feat: 已有 alpha");
  sourceSkill(world, "alpha");

  const result = world.run(["adopt", "alpha", "--to", "public"], { cwd: world.project });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /撞名/);
  assert.equal(registryStatus(world), "");
  assert.ok(existsSync(join(world.project, "alpha")), "项目副本不得被删");
});

test("跨 scope 撞名未带 --shadow 被拒绝", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeRegistrySkill(world, "projects/mine/alpha", skillFiles("alpha"));
  commitRegistry(world, "feat: 项目技能 alpha");
  sourceSkill(world, "alpha");

  const result = world.run(["adopt", "alpha", "--to", "public"], { cwd: world.project });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /--shadow/);
  assert.ok(!existsSync(join(world.registry, "public", "alpha")));
});

test("跨 scope 带 --shadow 成功，并在 skill.json 记录 shadows", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeRegistrySkill(world, "projects/mine/alpha", skillFiles("alpha"));
  commitRegistry(world, "feat: 项目技能 alpha");
  sourceSkill(world, "alpha");

  const result = world.run(["adopt", "alpha", "--to", "public", "--shadow"], { cwd: world.project });

  assert.equal(result.code, 0, result.stderr);
  const meta = registryJson(world, "public/alpha/skill.json");
  assert.deepEqual(meta.shadows, [{ name: "alpha", scope: "project" }]);
});

test("--no-bind 只入库，不动项目", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  const source = sourceSkill(world, "alpha");

  const result = world.run(["adopt", "alpha", "--to", "public", "--no-bind"], { cwd: world.project });

  assert.equal(result.code, 0, result.stderr);
  assert.ok(existsSync(join(world.registry, "public", "alpha", "SKILL.md")));
  assert.ok(existsSync(source), "项目副本应保留");
  assert.ok(!existsSync(join(world.project, ".skills.json")), "不得创建项目声明");
  assert.equal(snapshots(world).length, 0);
});

test("registry 工作区不干净时拒绝，且不留半成品", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeFileSync(join(world.registry, "README.md"), "# registry\n\n未提交的改动。\n");
  sourceSkill(world, "alpha");

  const result = world.run(["adopt", "alpha", "--to", "public"], { cwd: world.project });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /不干净/);
  assert.ok(!existsSync(join(world.registry, "public", "alpha")));
  assert.ok(existsSync(join(world.project, "alpha")));
});

test("lint 不过的技能被采纳门拒绝，不写任何字节", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeSkill(world, "alpha", {
    "SKILL.md": "---\nname: alpha\ndescription: 带密钥\n---\n\nOPENAI_API_KEY=sk-abcdef0123456789abcdef\n",
  });

  const result = world.run(["adopt", "alpha", "--to", "public"], { cwd: world.project });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /密钥/);
  assert.match(result.stderr, /SKILL\.md:6/);
  assert.ok(!existsSync(join(world.registry, "public", "alpha")));
  assert.ok(!existsSync(join(world.project, ".skills.json")));
});

test("vendor 必须带 --upstream 与 --pinned，落 lock.json 条目", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  sourceSkill(world, "alpha");

  const missing = world.run(
    ["adopt", "alpha", "--to", "vendor/matt-pocock", "--upstream", "github.com/mattpocock/skills"],
    { cwd: world.project },
  );
  assert.equal(missing.code, 2);

  const result = world.run(
    [
      "adopt",
      "alpha",
      "--to",
      "vendor/matt-pocock",
      "--upstream",
      "github.com/mattpocock/skills",
      "--pinned",
      "v1.3.2",
    ],
    { cwd: world.project },
  );

  assert.equal(result.code, 0, result.stderr);
  const meta = registryJson(world, "vendor/matt-pocock/alpha/skill.json");
  assert.equal(meta.scope, "vendor");
  assert.equal(meta.upstream, "github.com/mattpocock/skills");
  assert.equal(meta.pinned, "v1.3.2");

  const lock = registryJson(world, "lock.json");
  const packs = lock.packs as Record<string, Record<string, unknown>>;
  const pack = packs["matt-pocock"];
  assert.ok(pack, `lock.json 缺少 matt-pocock：${JSON.stringify(lock)}`);
  assert.equal(pack.repo_url, "https://github.com/mattpocock/skills");
  assert.equal(pack.host, "github.com");
  assert.equal(pack.resolved_ref, "v1.3.2");
  assert.match(String(pack.content_hash), /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(pack.skill_subset, ["alpha"]);
  assert.ok(!existsSync(join(world.project, "alpha")));
});

test("--as 改名：目录与 frontmatter 一起改到新名字", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  sourceSkill(world, "caveman");

  const result = world.run(["adopt", "caveman", "--to", "public", "--as", "caveman-v2"], {
    cwd: world.project,
  });

  assert.equal(result.code, 0, result.stderr);
  const text = readFileSync(join(world.registry, "public", "caveman-v2", "SKILL.md"), "utf8");
  assert.match(text, /^---\nname: caveman-v2\n/m);
  assert.deepEqual(manifestOf(world).requires, [{ name: "caveman-v2", mode: "global" }]);
});

test("提交失败时报「文件已落盘未提交」，不回滚工作区", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  const hook = join(world.registry, ".git", "hooks", "pre-commit");
  writeFileSync(hook, "#!/bin/sh\nexit 1\n");
  sourceSkill(world, "alpha");

  const result = world.run(["adopt", "alpha", "--to", "public"], { cwd: world.project });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /未提交/);
  assert.ok(existsSync(join(world.registry, "public", "alpha", "SKILL.md")));
  assert.notEqual(registryStatus(world), "", "提交失败时改动应留在工作区");
});

test("--to projects/<n> 进项目 scope，skill.json 不记全局 targets", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  sourceSkill(world, "alpha");

  const result = world.run(["adopt", "alpha", "--to", "projects/mine"], { cwd: world.project });

  assert.equal(result.code, 0, result.stderr);
  assert.ok(existsSync(join(world.registry, "projects", "mine", "alpha", "SKILL.md")));
  const meta = registryJson(world, "projects/mine/alpha/skill.json");
  assert.equal(meta.scope, "project");
  assert.equal(meta.targets, undefined);
  assert.equal(lastCommit(world), `adopt: alpha from ${String(manifestOf(world).project)}`);
});
