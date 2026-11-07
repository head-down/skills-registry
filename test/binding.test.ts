import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  writeAliases,
  writeConfig,
  writeProjectManifest,
  writeRegistrySkill,
  writeState,
} from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";

interface SkillRow {
  name: string;
  site: string;
  status: string;
  scope: string;
  drift_files: string[];
}

interface ProjectRow {
  project: string;
  requires: { name: string; mode: string; resolved: boolean }[];
  broken_ref: { name: string; alias_candidates: string[] }[];
  shadowed: string[];
}

function projectState(world: World): Record<string, unknown> {
  return JSON.parse(readFileSync(join(projectMetaDir(world), "state.json"), "utf8")) as Record<string, unknown>;
}

function projectSkills(world: World): Record<string, Record<string, unknown>> {
  return projectState(world).skills as Record<string, Record<string, unknown>>;
}

function snapshotsOf(metaDir: string): string[] {
  try {
    return readdirSync(join(metaDir, "snapshots"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function skillRow(world: World, name: string, site: string): SkillRow | undefined {
  const doc = readStatus(world);
  return (doc.skills as SkillRow[]).find((row) => row.name === name && row.site === site);
}

const text = (path: string): string => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

test("mode: global 只校验全局站点，不写项目目录、不建项目站点", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const files = skillFiles("grilling");
  writeRegistrySkill(world, "public/grilling", files);
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "grilling", mode: "global" }],
    declined: [],
  });

  const result = world.run(["sync"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);

  assert.ok(existsSync(join(globalDeployDir(world), "grilling", "SKILL.md")), "全局站点照常同步");
  assert.equal(existsSync(join(projectDeployDir(world), "grilling")), false, "mode: global 不得写项目目录");
  assert.equal(existsSync(join(projectMetaDir(world), "state.json")), false, "没有项目部署就不建项目记账");

  assert.equal(world.run(["status"], { cwd: world.project }).code, 0);
  const project = (readStatus(world).projects as ProjectRow[])[0];
  assert.deepEqual(project?.requires, [{ name: "grilling", mode: "global", resolved: true }]);
  assert.deepEqual(project?.broken_ref, []);
  assert.equal(skillRow(world, "grilling", "global")?.status, "clean");
});

test("mode: global 的源不铺全局时判未满足：sync 非零、status resolved=false", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/hidden", skillFiles("hidden", { scope: "public", targets: [] }));
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "hidden", mode: "global" }],
    declined: [],
  });

  const result = world.run(["sync"], { cwd: world.project });
  assert.equal(result.code, 1, "未满足的引用必须非零退出");
  assert.match(result.stdout, /hidden\s+blocked/);
  assert.match(result.stdout + result.stderr, /全局站点未投射/);
  assert.equal(existsSync(join(projectDeployDir(world), "hidden")), false);

  assert.equal(world.run(["status"], { cwd: world.project }).code, 0);
  const project = (readStatus(world).projects as ProjectRow[])[0];
  assert.deepEqual(project?.requires, [{ name: "hidden", mode: "global", resolved: false }]);
  assert.deepEqual(project?.broken_ref, [], "源存在只是没铺全局，不算引用失效");
});

test("mode: project 拷入项目站点并在项目 state 记账", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const files = skillFiles("teach");
  writeRegistrySkill(world, "public/teach", files);
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "teach", mode: "project" }],
    declined: [],
  });

  const result = world.run(["sync", "--json"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);
  const doc = JSON.parse(result.stdout) as Record<string, unknown>;
  const projects = doc.projects as Record<string, unknown>[];
  assert.equal(projects[0]?.project, "mine");
  assert.deepEqual(projects[0]?.conflicts, []);
  assert.deepEqual(projects[0]?.broken_ref, []);
  assert.equal(doc.ok, true);

  assert.ok(
    existsSync(join(globalDeployDir(world), "teach", "SKILL.md")),
    "全局站点恒同步：项目内只是额外处理项目站点",
  );

  const copy = join(projectDeployDir(world), "teach", "SKILL.md");
  assert.equal(text(copy), files["SKILL.md"], "项目站点拿到同一份内容");

  const entry = projectSkills(world).teach;
  assert.ok(entry, "项目 state 必须记账");
  assert.equal(entry.target, "project:mine");
  assert.equal(entry.path, join(projectDeployDir(world), "teach"));
  assert.deepEqual(entry.origin, { type: "public" });
  assert.deepEqual(entry.source_sha256, hashMap(files));
  assert.deepEqual(entry.rendered_sha256, hashMap(files));
  assert.deepEqual(entry.deployed_files, ["SKILL.md", "skill.json"]);
  assert.equal(projectState(world).site, "mine");

  assert.equal(world.run(["status"], { cwd: world.project }).code, 0);
  const project = (readStatus(world).projects as ProjectRow[])[0];
  assert.deepEqual(project?.requires, [{ name: "teach", mode: "project", resolved: true }]);
});

test("引用只读：项目内改动判 drifted，sync 拒绝覆盖，--force 覆盖前留快照", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/teach", skillFiles("teach", undefined, "上游正文。\n"));
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "teach", mode: "project" }],
    declined: [],
  });
  assert.equal(world.run(["sync"], { cwd: world.project }).code, 0);

  const copy = join(projectDeployDir(world), "teach", "SKILL.md");
  writeFileSync(copy, "---\nname: teach\ndescription: 本地手改\n---\n\n项目内补丁。\n");

  assert.equal(world.run(["status"], { cwd: world.project }).code, 0);
  const drifted = skillRow(world, "teach", "mine");
  assert.equal(drifted?.status, "drifted", "项目站点改动判 drifted");
  assert.deepEqual(drifted?.drift_files, ["SKILL.md"]);

  const refused = world.run(["sync"], { cwd: world.project });
  assert.equal(refused.code, 1);
  assert.match(refused.stdout, /teach\s+blocked/);
  assert.match(refused.stdout + refused.stderr, /--force/);
  assert.match(text(copy), /项目内补丁/);

  const forced = world.run(["sync", "--force"], { cwd: world.project });
  assert.equal(forced.code, 0, forced.stderr);
  assert.match(text(copy), /上游正文/);

  const snapshots = snapshotsOf(projectMetaDir(world));
  assert.equal(snapshots.length, 1, "覆盖前必须在项目站点留快照");
  assert.match(snapshots[0] ?? "", /^deploy-teach-/);
  assert.match(text(join(projectMetaDir(world), "snapshots", snapshots[0] ?? "", "SKILL.md")), /项目内补丁/);
});

test("源被删后项目仍能运行：status 报 broken-ref 与别名候选，sync 报错不影响其它技能", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/teach", skillFiles("teach", undefined, "第一版。\n"));
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "teach", mode: "project" }],
    declined: [],
  });
  assert.equal(world.run(["sync"], { cwd: world.project }).code, 0);

  const copy = join(projectDeployDir(world), "teach", "SKILL.md");
  const before = text(copy);

  rmSync(join(world.registry, "public", "teach"), { recursive: true, force: true });
  writeAliases(world, { teach: { to: "teach-v2" } });

  const status = world.run(["status"], { cwd: world.project });
  assert.equal(status.code, 0, status.stderr);

  const doc = readStatus(world);
  const project = (doc.projects as ProjectRow[])[0];
  assert.deepEqual(project?.broken_ref, [{ name: "teach", alias_candidates: ["teach-v2"] }]);
  assert.equal(project?.requires[0]?.resolved, false);

  const broken = skillRow(world, "teach", "mine");
  assert.equal(broken?.status, "broken-ref");
  assert.equal(text(copy), before, "源没了也不删项目里的旧副本");
  assert.match(status.stderr, /broken-ref/);
  assert.match(status.stderr, /teach-v2/);

  writeRegistrySkill(world, "public/fresh", skillFiles("fresh"));
  const sync = world.run(["sync"], { cwd: world.project });
  assert.equal(sync.code, 1, "引用失效让 sync 非零退出");
  assert.match(sync.stdout + sync.stderr, /broken-ref/);
  assert.ok(existsSync(join(globalDeployDir(world), "fresh", "SKILL.md")), "其它技能照常投射");
  assert.equal(text(copy), before, "sync 不动已失效的旧副本");
});

test("项目内同名硬冲突：拒绝投射该技能并退出 1，不按顺序覆盖", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const own = skillFiles("teach", { scope: "project", targets: [] }, "项目自有。\n");
  writeRegistrySkill(world, "projects/mine/teach", own);
  writeRegistrySkill(world, "public/teach", skillFiles("teach", undefined, "全局版。\n"));
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "teach", mode: "project" }],
    declined: [],
  });

  const result = world.run(["sync"], { cwd: world.project });
  assert.equal(result.code, 1, "硬冲突必须非零退出");
  assert.match(result.stdout + result.stderr, /同名硬冲突/);
  assert.match(result.stdout + result.stderr, /teach/);

  const deployed = join(projectDeployDir(world), "teach", "SKILL.md");
  assert.match(text(deployed), /项目自有/, "不按投射顺序被引用内容覆盖");
  assert.deepEqual(projectSkills(world).teach?.origin, { type: "project" });
});

test("projects[] 四项齐全，declined 留在顶层不重复进项目视图", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const grilling = skillFiles("grilling");
  writeRegistrySkill(world, "public/grilling", grilling);
  deploySkill(globalDeployDir(world), "grilling", grilling);
  writeState(world, "global", { grilling: { rendered: grilling } });

  const teach = skillFiles("teach");
  writeRegistrySkill(world, "public/teach", teach);
  deploySkill(projectDeployDir(world), "teach", teach);
  writeState(world, "project", { teach: { rendered: teach } });

  writeProjectManifest(world, {
    project: "mine",
    requires: [
      { name: "grilling", mode: "global" },
      { name: "teach", mode: "project" },
    ],
    declined: [{ name: "legacy", reason: "作废旧名", since: "2026-11-07" }],
  });

  const result = world.run(["status"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);

  const doc = readStatus(world);
  const project = (doc.projects as ProjectRow[])[0];
  assert.deepEqual(Object.keys(project ?? {}).sort(), ["broken_ref", "project", "requires", "shadowed"]);
  assert.deepEqual(project?.requires, [
    { name: "grilling", mode: "global", resolved: true },
    { name: "teach", mode: "project", resolved: true },
  ]);
  assert.deepEqual(project?.broken_ref, []);
  assert.deepEqual(project?.shadowed, []);

  assert.deepEqual(doc.declined, [{ name: "legacy", site: "mine", reason: "作废旧名" }], "declined 只在顶层出现一次");
  assert.equal(skillRow(world, "teach", "mine")?.status, "clean");
  assert.equal(skillRow(world, "grilling", "global")?.status, "clean");
});

test("local 技能本机独占：mode: project 引用拒绝投射到项目站点", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "local/secret", skillFiles("secret", { scope: "local", targets: ["codebuddy-global"] }));
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "secret", mode: "project" }],
    declined: [],
  });

  const result = world.run(["sync"], { cwd: world.project });
  assert.equal(result.code, 1);
  assert.match(result.stdout + result.stderr, /local 技能/);
  assert.equal(existsSync(join(projectDeployDir(world), "secret")), false);
  assert.ok(existsSync(join(globalDeployDir(world), "secret", "SKILL.md")), "全局站点照常同步 local 技能");
});

test("项目内 --dry-run 只出差异清单，不写任何站点", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/teach", skillFiles("teach"));
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "teach", mode: "project" }],
    declined: [],
  });

  const result = world.run(["sync", "--dry-run"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /teach\s+missing/);
  assert.equal(existsSync(projectDeployDir(world)), false);
  assert.equal(existsSync(projectMetaDir(world)), false);
  assert.equal(existsSync(join(globalDeployDir(world), "teach")), false);
});

test("projects/<p> 只投到同名项目的站点，别项目的技能不外溢", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "projects/mine/scoped", skillFiles("scoped", { scope: "project", targets: [] }));
  writeRegistrySkill(world, "projects/other/foreign", skillFiles("foreign", { scope: "project", targets: [] }));
  writeProjectManifest(world, { project: "mine", requires: [], declined: [] });

  const result = world.run(["sync"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);

  assert.ok(existsSync(join(projectDeployDir(world), "scoped", "SKILL.md")));
  assert.equal(existsSync(join(projectDeployDir(world), "foreign")), false, "别项目的技能不投");
  assert.equal(existsSync(join(globalDeployDir(world), "scoped")), false, "项目技能不铺全局");
  assert.deepEqual(projectSkills(world).scoped?.origin, { type: "project" });

  assert.equal(world.run(["status"], { cwd: world.project }).code, 0);
  assert.deepEqual(readStatus(world).orphans, [], "项目自有技能是受管的");
});
