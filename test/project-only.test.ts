import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  globalDeployDir,
  projectDeployDir,
  projectMetaDir,
  readStatus,
  skillFiles,
  writeConfig,
  writeProjectManifest,
  writeRegistrySkill,
} from "./helpers/fixtures.js";
import { createWorld } from "./helpers/world.js";

interface ProjectRow {
  project: string;
  requires: { name: string; mode: string; resolved: boolean }[];
  broken_ref: { name: string; alias_candidates: string[] }[];
}

const projectRow = (world: ReturnType<typeof createWorld>): ProjectRow | undefined =>
  (readStatus(world).projects as ProjectRow[])[0];

test("project_only 技能不铺全局，只投到声明它的项目", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const files = skillFiles("teach", { scope: "public", targets: [], project_only: true });
  writeRegistrySkill(world, "public/teach", files);
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "teach", mode: "project" }],
    declined: [],
  });

  const result = world.run(["sync"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);

  assert.equal(existsSync(join(globalDeployDir(world), "teach")), false, "project_only 不铺全局");
  assert.ok(existsSync(join(projectDeployDir(world), "teach", "SKILL.md")), "项目站点照常投射");

  assert.equal(world.run(["status"], { cwd: world.project }).code, 0);
  const project = projectRow(world);
  assert.deepEqual(project?.requires, [{ name: "teach", mode: "project", resolved: true }]);
  assert.deepEqual(project?.broken_ref, []);
});

test("project_only 又列全局 target：同步直接失败，不猜哪个算数", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/teach", skillFiles("teach", {
    scope: "public",
    targets: ["codebuddy-global"],
    project_only: true,
  }));

  const result = world.run(["sync"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /project_only/);
  assert.match(result.stderr, /互斥/);
  assert.equal(existsSync(join(globalDeployDir(world), "teach")), false);
});

test("mode: global 引用 project_only 技能：判引用失效并给出改法", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/teach", skillFiles("teach", {
    scope: "public",
    targets: [],
    project_only: true,
  }));
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "teach", mode: "global" }],
    declined: [],
  });

  const result = world.run(["sync"], { cwd: world.project });
  assert.equal(result.code, 1);
  assert.match(result.stdout + result.stderr, /只投项目站点/);
  assert.match(result.stdout + result.stderr, /mode: project/);
  assert.equal(existsSync(join(projectDeployDir(world), "teach")), false, "写错模式不得投进项目");

  assert.equal(world.run(["status"], { cwd: world.project }).code, 0);
  const project = projectRow(world);
  assert.deepEqual(project?.requires, [{ name: "teach", mode: "global", resolved: false }]);
  assert.deepEqual(project?.broken_ref, [{ name: "teach", alias_candidates: [] }]);
});

test("excludes 声明的两个技能同项目引用：双方都判失效，一份都不投", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/teach", skillFiles("teach", {
    scope: "public",
    targets: [],
    project_only: true,
    excludes: ["teach-for-drill"],
  }));
  writeRegistrySkill(world, "public/teach-for-drill", skillFiles("teach-for-drill", {
    scope: "public",
    targets: [],
    project_only: true,
    excludes: ["teach"],
  }));
  writeProjectManifest(world, {
    project: "mine",
    requires: [
      { name: "teach", mode: "project" },
      { name: "teach-for-drill", mode: "project" },
    ],
    declined: [],
  });

  const result = world.run(["sync"], { cwd: world.project });
  assert.equal(result.code, 1);
  assert.match(result.stdout + result.stderr, /互斥/);
  assert.equal(existsSync(join(projectDeployDir(world), "teach")), false, "互斥时不得投其中一份");
  assert.equal(existsSync(join(projectDeployDir(world), "teach-for-drill")), false);

  assert.equal(world.run(["status"], { cwd: world.project }).code, 0);
  const project = projectRow(world);
  assert.deepEqual(
    (project?.broken_ref ?? []).map((row) => row.name).sort(),
    ["teach", "teach-for-drill"],
  );
});
test("项目站点首次投射记一次 clean sync，重复 sync 不改 state", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/teach", skillFiles("teach", {
    scope: "public",
    targets: [],
    project_only: true,
  }));
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "teach", mode: "project" }],
    declined: [],
  });

  assert.equal(world.run(["sync"], { cwd: world.project }).code, 0);

  const statePath = join(projectMetaDir(world), "state.json");
  const state = JSON.parse(readFileSync(statePath, "utf8")) as {
    last_clean_sync: unknown;
    skills: Record<string, { target?: string }>;
  };
  assert.ok(state.last_clean_sync, "有真实部署的轮次应记 clean sync");
  assert.equal(state.skills.teach?.target, "project:mine");

  const before = readFileSync(statePath, "utf8");
  assert.equal(world.run(["sync"], { cwd: world.project }).code, 0);
  assert.equal(readFileSync(statePath, "utf8"), before, "内容一致时不重写 state");
});

test("项目只有 mode: global 引用时不写空 state", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/shared", skillFiles("shared"));
  assert.equal(world.run(["sync"]).code, 0, "先铺全局，让 mode: global 引用可解析");
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "shared", mode: "global" }],
    declined: [],
  });

  const result = world.run(["sync"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(
    existsSync(join(projectMetaDir(world), "state.json")),
    false,
    "零写入的项目不建 state",
  );
});
