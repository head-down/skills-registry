import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deploySkill,
  globalDeployDir,
  hashMap,
  projectDeployDir,
  projectMetaDir,
  readStatus,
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

function registryText(world: World, relative: string): string {
  return readFileSync(join(world.registry, relative), "utf8");
}

function registryJson(world: World, relative: string): Record<string, unknown> {
  return JSON.parse(registryText(world, relative)) as Record<string, unknown>;
}

function vendorDemo(world: World): void {
  writeRegistrySkill(
    world,
    "vendor/acme/demo",
    skillFiles("demo", {
      scope: "vendor",
      targets: ["codebuddy-global"],
      upstream: "github.com/acme/skills",
      pinned: "v1.0.0",
    }),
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

function forkAndDeploy(world: World): void {
  writeConfig(world);
  vendorDemo(world);
  assert.equal(world.run(["fork", "demo", "--as", "mine"]).code, 0);
  assert.equal(world.run(["sync"], { env: world.env({ SKILLS_UPSTREAM_PROBE: "throw" }) }).code, 0);
}

test("collect 把部署目录的改动收回 fork，保留 skill.json，并形成一个 commit", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  forkAndDeploy(world);
  const before = commitCount(world);
  const edited = "---\nname: demo\ndescription: 演示技能\n---\n\n部署目录里改过的正文。\n";
  writeFileSync(join(globalDeployDir(world), "demo", "SKILL.md"), edited);

  const result = world.run(["collect", "demo"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(registryText(world, "forks/demo@mine/SKILL.md"), edited);
  assert.equal(commitCount(world), before + 1);
  assert.equal(lastCommit(world), "collect: demo");
  assert.equal(git(world, ["status", "--porcelain"]), "");

  const meta = registryJson(world, "forks/demo@mine/skill.json");
  assert.equal(meta.scope, "fork");
  assert.equal((meta.derived_from as Record<string, unknown>).commit, COMMIT);

  // 收进后 registry 即新真相：status 不再把它当 drifted。
  assert.equal(world.run(["status"]).code, 0);
  const skills = readStatus(world).skills as { name: string; status: string }[];
  assert.equal(skills.find((entry) => entry.name === "demo")?.status, "clean");
});

test("collect 对引用技能报错（退出 1），不写 registry、不动部署目录", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);
  assert.equal(world.run(["sync"], { env: world.env({ SKILLS_UPSTREAM_PROBE: "throw" }) }).code, 0);
  const before = commitCount(world);
  const edited = "---\nname: demo\ndescription: 演示技能\n---\n\n我顺手改了引用。\n";
  const deployedFile = join(globalDeployDir(world), "demo", "SKILL.md");
  writeFileSync(deployedFile, edited);

  const named = world.run(["collect", "demo"]);

  assert.equal(named.code, 1);
  assert.match(named.stderr, /引用只读.*collect --to override/u);
  assert.doesNotMatch(registryText(world, "vendor/acme/demo/SKILL.md"), /我顺手改了引用/);
  assert.equal(commitCount(world), before);
  assert.equal(readFileSync(deployedFile, "utf8"), edited);

  const bare = world.run(["collect"]);
  assert.equal(bare.code, 1);
  assert.match(bare.stderr, /引用只读.*collect --to override/u);
  assert.equal(commitCount(world), before);
});

test("collect 在一次运行里收回多个 drifted 的 fork", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);
  assert.equal(world.run(["fork", "demo", "--as", "mine"]).code, 0);
  writeRegistrySkill(world, "forks/other@mine", skillFiles("other", { scope: "fork" }));
  commitAll(world, "feat: other fork");
  writeConfig(world, { active_forks: { demo: "mine", other: "mine" } });
  assert.equal(world.run(["sync"], { env: world.env({ SKILLS_UPSTREAM_PROBE: "throw" }) }).code, 0);

  const before = commitCount(world);
  writeFileSync(join(globalDeployDir(world), "demo", "SKILL.md"), "---\nname: demo\ndescription: 演示技能\n---\n\n改一。\n");
  writeFileSync(join(globalDeployDir(world), "other", "SKILL.md"), "---\nname: other\ndescription: other 测试技能\n---\n\n改二。\n");

  const result = world.run(["collect"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(registryText(world, "forks/demo@mine/SKILL.md"), /改一/);
  assert.match(registryText(world, "forks/other@mine/SKILL.md"), /改二/);
  assert.equal(commitCount(world), before + 2);
});

test("collect --project 收回项目自有技能", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);
  writeProjectManifest(world, { project: "mine", registry: world.registry });
  const fork = world.run(["fork", "demo", "--as", "mine", "--project"], { cwd: world.project });
  assert.equal(fork.code, 0, fork.stderr);

  const deployed = {
    "SKILL.md": "---\nname: demo\ndescription: 演示技能\n---\n\n项目第一版。\n",
    "skill.json": registryText(world, "projects/mine/demo/skill.json"),
  };
  deploySkill(projectDeployDir(world), "demo", deployed);
  writeState(world, "project", { demo: { rendered: deployed } });
  const before = commitCount(world);

  writeFileSync(
    join(projectDeployDir(world), "demo", "SKILL.md"),
    "---\nname: demo\ndescription: 演示技能\n---\n\n项目里改过的正文。\n",
  );

  const result = world.run(["collect", "--project"], { cwd: world.project });

  assert.equal(result.code, 0, result.stderr);
  assert.match(registryText(world, "projects/mine/demo/SKILL.md"), /项目里改过的正文/);
  assert.equal(commitCount(world), before + 1);
  assert.equal(lastCommit(world), "collect: demo");
  assert.equal(registryJson(world, "projects/mine/demo/skill.json").scope, "project");
});

const REFERENCE_ORIGINS: Record<string, unknown>[] = [
  { type: "vendor" },
  { type: "public" },
  { type: "fork" },
  { type: "local" },
  { type: "override", override: "overrides/demo/override.json" },
];

/** 项目站点上的一份引用副本：origin 记源技能的身份，只有 project 才是项目自有。 */
function projectReference(world: World, origin: Record<string, unknown>): string {
  writeConfig(world);
  vendorDemo(world);
  writeProjectManifest(world, {
    project: "mine",
    registry: world.registry,
    requires: [{ name: "demo", mode: "project" }],
  });

  const deployed = skillFiles("demo", { scope: "vendor", targets: ["codebuddy-global"] }, "引用第一版。\n");
  const deployDir = deploySkill(projectDeployDir(world), "demo", deployed);
  writeJson(join(projectMetaDir(world), "state.json"), {
    schema_version: 1,
    site: "mine",
    last_clean_sync: null,
    skills: {
      demo: {
        target: "project:mine",
        path: deployDir,
        owner: "acme/demo",
        origin,
        resolved_commit: null,
        deployed_at: "2026-11-07T10:15:00+08:00",
        deployed_files: Object.keys(deployed).sort(),
        source_sha256: hashMap(deployed),
        rendered_sha256: hashMap(deployed),
        last_restore: null,
      },
    },
  });
  return deployDir;
}

for (const origin of REFERENCE_ORIGINS) {
  test(`collect --project 把 origin.type=${String(origin.type)} 的项目副本当引用拒绝`, (t) => {
    const world = createWorld();
    t.after(() => world.dispose());
    const deployDir = projectReference(world, origin);
    const before = commitCount(world);
    const edited = "---\nname: demo\ndescription: 演示技能\n---\n\n引用被顺手改了。\n";
    writeFileSync(join(deployDir, "SKILL.md"), edited);

    const result = world.run(["collect", "--project"], { cwd: world.project });

    assert.equal(result.code, 1);
    assert.match(result.stderr, /引用只读.*collect --to override/u);
    assert.equal(commitCount(world), before);
    assert.doesNotMatch(registryText(world, "vendor/acme/demo/SKILL.md"), /引用被顺手改了/);
    assert.equal(readFileSync(join(deployDir, "SKILL.md"), "utf8"), edited);
  });
}

test("collect --project 不收回 target 不是 project: 前缀的记录", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  const deployDir = projectReference(world, { type: "project" });
  const statePath = join(projectMetaDir(world), "state.json");
  const state = JSON.parse(readFileSync(statePath, "utf8")) as {
    skills: Record<string, { target: string }>;
  };
  const entry = state.skills.demo;
  assert.ok(entry !== undefined);
  entry.target = "codebuddy-global";
  writeJson(statePath, state);
  writeFileSync(join(deployDir, "SKILL.md"), "---\nname: demo\ndescription: 演示技能\n---\n\n改过。\n");
  const before = commitCount(world);

  const result = world.run(["collect", "--project"], { cwd: world.project });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /引用只读.*collect --to override/u);
  assert.equal(commitCount(world), before);
});

test("collect 在没有部署记录时给出可读错误", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  vendorDemo(world);

  const result = world.run(["collect", "demo"]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /没有.*部署记录/);
});
