import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deploySkill,
  globalDeployDir,
  globalMetaDir,
  skillFiles,
  writeConfig,
  writeJson,
  writeProjectManifest,
  writeRegistrySkill,
  writeState,
} from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";

const COMMIT = "a".repeat(40);

function git(world: World, args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: world.registry,
    encoding: "utf8",
  });
  return (result.stdout ?? "").trim();
}

function commitAll(world: World, message: string): void {
  git(world, ["add", "-A"]);
  git(world, ["commit", "-q", "-m", message]);
}

function commitCount(world: World): number {
  return Number(git(world, ["rev-list", "--count", "HEAD"]));
}

function lastCommit(world: World): string {
  return git(world, ["log", "-1", "--pretty=%s"]);
}

function registryJson(world: World, relative: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(world.registry, relative), "utf8")) as Record<string, unknown>;
}

function registryStatus(world: World): string {
  return git(world, ["status", "--porcelain"]);
}

/** 一份第三方包里的技能 + lock 记录，作为 fork 的基线。 */
function vendorDemo(world: World, body = "第一版。\n"): void {
  writeRegistrySkill(
    world,
    "vendor/acme/demo",
    skillFiles(
      "demo",
      {
        scope: "vendor",
        targets: ["codebuddy-global"],
        upstream: "github.com/acme/skills",
        pinned: "v1.0.0",
      },
      body,
    ),
  );
  writeJson(join(world.registry, "lock.json"), {
    schema_version: 1,
    packs: {
      acme: {
        repo_url: "https://github.com/acme/skills",
        host: "github.com",
        package_type: "git",
        version: "1.0.0",
        resolved_ref: "v1.0.0",
        resolved_commit: COMMIT,
        skill_subset: ["demo"],
      },
    },
  });
  commitAll(world, "feat: vendor demo");
}

test("fork 缺少 --as 是用法错误（退出 2），不落任何目录", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);

  const result = world.run(["fork", "demo"]);

  assert.equal(result.code, 2);
  assert.match(result.stderr, /--as/);
  assert.ok(!existsSync(join(world.registry, "forks")));
  assert.equal(registryStatus(world), "");
});

test("fork 生成 forks/<name>@<variant>、skill.json 记基线对象、一个 commit", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);
  const before = commitCount(world);

  const result = world.run(["fork", "demo", "--as", "mine"]);

  assert.equal(result.code, 0, result.stderr);
  const dir = join(world.registry, "forks", "demo@mine");
  assert.ok(existsSync(join(dir, "SKILL.md")));
  assert.match(readFileSync(join(dir, "SKILL.md"), "utf8"), /第一版/);

  const meta = registryJson(world, "forks/demo@mine/skill.json");
  assert.equal(meta.scope, "fork");
  assert.equal(meta.upstream, "github.com/acme/skills");
  assert.equal(meta.pinned, "v1.0.0");
  assert.deepEqual(meta.only_on, []);
  assert.deepEqual(meta.targets, ["codebuddy-global"]);
  const derived = meta.derived_from as Record<string, unknown>;
  assert.deepEqual(Object.keys(derived).sort(), ["commit", "package", "ref"]);
  assert.equal(derived.commit, COMMIT);
  assert.equal(derived.ref, "v1.0.0");
  assert.equal(derived.package, "acme");

  assert.equal(commitCount(world), before + 1);
  assert.equal(lastCommit(world), "fork: demo@mine");
  assert.equal(registryStatus(world), "");
});

test("fork --from 用指定 ref，commit 仍是完整基线", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);

  const result = world.run(["fork", "demo", "--as", "mine", "--from", "v1.1.0"]);

  assert.equal(result.code, 0, result.stderr);
  const derived = registryJson(world, "forks/demo@mine/skill.json").derived_from as Record<string, unknown>;
  assert.equal(derived.ref, "v1.1.0");
  assert.equal(derived.commit, COMMIT);
});

test("fork 后 sync 用新内容，投的仍是原名 demo", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);
  assert.equal(world.run(["fork", "demo", "--as", "mine"]).code, 0);

  const forkFile = join(world.registry, "forks", "demo@mine", "SKILL.md");
  writeFileSync(
    forkFile,
    "---\nname: demo\ndescription: 演示技能\n---\n\n自有变体的正文。\n",
  );

  const result = world.run(["sync"], { env: world.env({ SKILLS_UPSTREAM_PROBE: "throw" }) });

  assert.equal(result.code, 0, result.stderr);
  const deployed = readFileSync(join(globalDeployDir(world), "demo", "SKILL.md"), "utf8");
  assert.match(deployed, /自有变体的正文/);
  assert.match(deployed, /name: demo/);

  const state = JSON.parse(readFileSync(join(globalMetaDir(world), "state.json"), "utf8")) as {
    skills: Record<string, { origin: { type: string } }>;
  };
  assert.equal(state.skills.demo?.origin.type, "fork");
});

test("同一 name 的两个变体只投射 active_forks 选中的那份", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);
  // 两个变体并存，谁都不活跃时上游照旧；这里直接建两条。

  const makeFork = (variant: string, body: string): void => {
    writeRegistrySkill(
      world,
      `forks/demo@${variant}`,
      skillFiles("demo", { scope: "fork" }, body),
    );
  };
  makeFork("one", "变体一。\n");
  makeFork("two", "变体二。\n");
  commitAll(world, "feat: two variants");

  writeConfig(world, { active_forks: { demo: "two" } });
  assert.equal(world.run(["sync"], { env: world.env({ SKILLS_UPSTREAM_PROBE: "throw" }) }).code, 0);
  assert.match(readFileSync(join(globalDeployDir(world), "demo", "SKILL.md"), "utf8"), /变体二/);

  writeConfig(world, { active_forks: { demo: "one" } });
  assert.equal(world.run(["sync"], { env: world.env({ SKILLS_UPSTREAM_PROBE: "throw" }) }).code, 0);
  const deployed = readFileSync(join(globalDeployDir(world), "demo", "SKILL.md"), "utf8");
  assert.match(deployed, /变体一/);
  assert.doesNotMatch(deployed, /变体二/);
});

test("没有上游目录时从已部署内容 fork", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  const files = skillFiles("demo", { scope: "vendor", targets: ["codebuddy-global"] }, "部署里的版本。\n");
  deploySkill(globalDeployDir(world), "demo", files);
  writeState(world, "global", { demo: { rendered: files } });

  const result = world.run(["fork", "demo", "--as", "mine"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(readFileSync(join(world.registry, "forks", "demo@mine", "SKILL.md"), "utf8"), /部署里的版本/);
  assert.equal(registryJson(world, "forks/demo@mine/skill.json").scope, "fork");
});

test("覆盖层升格：内容取渲染版、override 目录消失、一个 commit、之后仍能投射", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);
  writeJson(join(world.registry, "overrides", "demo", "override.json"), {
    for: "vendor/acme/demo",
    reason: "本机改成定制版",
    only_on: [],
    edits: [{ file: "SKILL.md", find: "第一版。", replace: "定制版。" }],
  });
  commitAll(world, "feat: override demo");
  const before = commitCount(world);

  const result = world.run(["fork", "demo", "--as", "mine"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(readFileSync(join(world.registry, "forks", "demo@mine", "SKILL.md"), "utf8"), /定制版/);
  assert.ok(!existsSync(join(world.registry, "overrides", "demo")), "升格后不得保留覆盖层");
  assert.equal(registryJson(world, "forks/demo@mine/skill.json").scope, "fork");
  assert.equal(commitCount(world), before + 1);
  assert.equal(lastCommit(world), "fork: demo@mine (from override)");
  assert.equal(registryStatus(world), "");

  const sync = world.run(["sync"], { env: world.env({ SKILLS_UPSTREAM_PROBE: "throw" }) });
  assert.equal(sync.code, 0, sync.stderr);
  const deployed = readFileSync(join(globalDeployDir(world), "demo", "SKILL.md"), "utf8");
  assert.match(deployed, /定制版/);
  assert.match(deployed, /name: demo/);
});

test("--project 落在 projects/<project>/<name>，不写 forks/", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);
  writeProjectManifest(world, { project: "mine", registry: world.registry });

  const result = world.run(["fork", "demo", "--as", "mine", "--project"], { cwd: world.project });

  assert.equal(result.code, 0, result.stderr);
  assert.ok(existsSync(join(world.registry, "projects", "mine", "demo", "SKILL.md")));
  assert.ok(!existsSync(join(world.registry, "forks", "demo@mine")));
  const meta = registryJson(world, "projects/mine/demo/skill.json");
  assert.equal(meta.scope, "project");
  assert.ok(meta.derived_from !== null && typeof meta.derived_from === "object");
  assert.equal(lastCommit(world), "fork: demo@mine");
});

test("project_only 技能不能建全局变体：不带 --project 直接拒绝", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "vendor/acme/teach", skillFiles("teach", {
    scope: "vendor",
    targets: [],
    project_only: true,
    upstream: "github.com/acme/skills",
    pinned: "v1.0.0",
  }));
  commitAll(world, "feat: vendor teach");

  const result = world.run(["fork", "teach", "--as", "custom"]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /--project/);
  assert.ok(!existsSync(join(world.registry, "forks", "teach@custom")));
  assert.equal(registryStatus(world), "", "拒绝后不得留下任何改动");
});

test("project_only 技能带 --project 可以落成项目自有技能", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "vendor/acme/teach", skillFiles("teach", {
    scope: "vendor",
    targets: [],
    project_only: true,
    upstream: "github.com/acme/skills",
    pinned: "v1.0.0",
  }));
  commitAll(world, "feat: vendor teach");
  writeProjectManifest(world, { project: "mine", registry: world.registry });

  const result = world.run(["fork", "teach", "--as", "custom", "--project"], { cwd: world.project });

  assert.equal(result.code, 0, result.stderr);
  const meta = registryJson(world, "projects/mine/teach/skill.json");
  assert.equal(meta.scope, "project");
  assert.ok(!existsSync(join(world.registry, "forks", "teach@custom")));
});

test("fork 在脏工作区上拒绝执行", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);
  writeFileSync(join(world.registry, "notes.txt"), "未提交\n");

  const result = world.run(["fork", "demo", "--as", "mine"]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /不干净/);
  assert.ok(!existsSync(join(world.registry, "forks", "demo@mine")));
});

test("提交失败时报已落盘路径并要求先删掉再重跑，不承诺幂等", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);

  // pre-commit 一律失败：模拟「文件已落盘但没提交」，且不动工作区。
  const hooks = join(world.root, "hooks");
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n");
  git(world, ["config", "core.hooksPath", hooks]);

  const result = world.run(["fork", "demo", "--as", "mine"]);

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, /forks\/demo@mine 的文件已落盘但未提交/);
  assert.match(result.stderr, /先删掉 forks\/demo@mine\s*，?再重跑 fork/);
  assert.doesNotMatch(result.stderr, /幂等/);
  assert.ok(existsSync(join(world.registry, "forks", "demo@mine", "SKILL.md")), "文件确实已落盘");
  assert.equal(lastCommit(world), "feat: vendor demo", "不得留下半成品提交");
});
