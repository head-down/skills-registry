import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  globalDeployDir,
  projectDeployDir,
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
