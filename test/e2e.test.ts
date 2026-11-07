import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  commitRegistry,
  gitOutput,
  globalDeployDir,
  globalMetaDir,
  projectDeployDir,
  projectMetaDir,
  readStatus,
  readUpstream,
  upstreamSha,
  writeConfig,
  writeLock,
  writeRegistrySkill,
} from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";

const V1 = "---\nname: demo\ndescription: 演示技能\n---\n\n第一版。\n";
const V2 = "---\nname: demo\ndescription: 演示技能\n---\n\n第二版。\n";
const PROJECT_SKILL = "---\nname: alpha\ndescription: 项目里的技能\n---\n\n项目原版正文。\n";

function commitCount(world: World): number {
  return Number(gitOutput(world.registry, ["rev-list", "--count", "HEAD"]).trim());
}

function lastSubject(world: World): string {
  return gitOutput(world.registry, ["log", "-1", "--pretty=%s"]).trim();
}

function registryStatus(world: World): string {
  return gitOutput(world.registry, ["status", "--porcelain"]).trim();
}

function readJsonFile(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function deployedText(world: World, name: string, file = "SKILL.md"): string {
  return readFileSync(join(globalDeployDir(world), name, file), "utf8").replace(/\r\n/g, "\n");
}

function stateEntry(world: World, name: string): Record<string, unknown> {
  const state = readJsonFile(join(globalMetaDir(world), "state.json"));
  const skills = state.skills as Record<string, Record<string, unknown>>;
  const entry = skills[name];
  assert.ok(entry, "state.json 缺少 " + name);
  return entry;
}

function originType(world: World, name: string): string | null {
  const origin = stateEntry(world, name).origin;
  if (origin === null || typeof origin !== "object") return null;
  const type = (origin as Record<string, unknown>).type;
  return typeof type === "string" ? type : null;
}

function statusSkill(world: World, name: string): Record<string, unknown> {
  const doc = readStatus(world) as { skills: Record<string, unknown>[] };
  const skill = doc.skills.find((entry) => entry.name === name);
  assert.ok(skill, "status 里缺少 " + name);
  return skill;
}

/** 项目里放一份待采纳的技能：frontmatter 与目录名一致，lint 才会放行。 */
function writeProjectSkill(world: World): string {
  const dir = join(world.project, "alpha");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), PROJECT_SKILL);
  writeFileSync(join(dir, "notes.md"), "补充说明。\n");
  return dir;
}

test("端到端：采纳 → sync → status → check → upgrade → restore → unadopt", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  // 夹具：全局站点配置 + 一个钉在 v1.0.0 的 vendor 包，来源是临时世界里的本地 git 上游。
  writeConfig(world);
  writeLock(world, {
    demo: {
      repo_url: world.upstream,
      version: "1.0.0",
      resolved_ref: "v1.0.0",
      resolved_commit: upstreamSha(world, "v1.0.0"),
      skill_subset: ["demo"],
    },
  });
  writeRegistrySkill(world, "vendor/demo/demo", { "SKILL.md": V1 });
  commitRegistry(world, "chore: 夹具：demo 钉在 v1.0.0");
  const baseline = commitCount(world);

  // ① 采纳：项目技能升格为 public 资产，一个 commit，项目副本删除且留下 adopt 快照。
  const source = writeProjectSkill(world);
  const adopted = world.run(["adopt", "alpha", "--to", "public"], { cwd: world.project });

  assert.equal(adopted.code, 0, adopted.stderr);
  assert.ok(existsSync(join(world.registry, "public", "alpha", "SKILL.md")), "资产应进 public/");
  assert.ok(!existsSync(source), "项目副本应在采纳后删除");
  const manifest = readJsonFile(join(world.project, ".skills.json"));
  assert.deepEqual(manifest.requires, [{ name: "alpha", mode: "global" }]);
  assert.equal(commitCount(world), baseline + 1, "采纳产生一个 commit");
  assert.equal(lastSubject(world), "adopt: alpha from project");
  assert.equal(registryStatus(world), "", "采纳后工作区干净");
  assert.ok(
    existsSync(join(projectMetaDir(world), "snapshots")),
    "采纳前应留 adopt 快照，供撤销时还原",
  );

  // ② sync：把 public/alpha 与 vendor/demo 一起铺到全局站点；不改中心仓。
  const synced = world.run(["sync"]);
  assert.equal(synced.code, 0, synced.stderr);
  assert.equal(deployedText(world, "alpha"), PROJECT_SKILL, "项目技能应原样铺到全局");
  assert.equal(deployedText(world, "demo"), V1, "vendor 按钉住的 v1.0.0 投射");
  assert.equal(originType(world, "alpha"), "public");
  assert.equal(originType(world, "demo"), "vendor");
  assert.equal(commitCount(world), baseline + 1, "sync 不产生 commit");
  assert.equal(registryStatus(world), "", "sync 不改中心仓");

  // ③ status：只读盘点；sync 的上游探针已留下观测，所以 demo 报 behind，alpha 报 clean。
  const status = world.run(["status"], { cwd: world.project });
  assert.equal(status.code, 0, status.stderr);
  const statusDoc = readStatus(world) as { projects: Record<string, unknown>[] };
  assert.equal(statusSkill(world, "alpha").status, "clean");
  assert.equal(statusSkill(world, "demo").status, "behind");
  assert.deepEqual(statusDoc.projects[0]?.requires, [
    { name: "alpha", mode: "global", resolved: true },
  ]);
  assert.equal(commitCount(world), baseline + 1, "status 不产生 commit");

  // ④ check：手动检查上游，只写观测快照，不改中心仓。
  const checked = world.run(["check"]);
  assert.equal(checked.code, 0, checked.stderr);
  const upstream = readUpstream(world) as { packs: Record<string, Record<string, unknown>> };
  assert.equal(upstream.packs.demo?.latest_ref, "v1.1.0");
  assert.equal(commitCount(world), baseline + 1, "check 不产生 commit");

  // ⑤ upgrade：升到观测到的最新版，一个 commit、一枚注记 tag，并重新投射。
  const upgraded = world.run(["upgrade", "demo"]);
  assert.equal(upgraded.code, 0, upgraded.stderr);
  const lock = readJsonFile(join(world.registry, "lock.json")) as {
    packs: Record<string, Record<string, unknown>>;
  };
  assert.equal(lock.packs.demo?.resolved_ref, "v1.1.0");
  assert.equal(lock.packs.demo?.hold, undefined, "升到最新不写 hold");
  assert.equal(deployedText(world, "demo"), V2, "升级后应投射新版本");
  assert.equal(commitCount(world), baseline + 2, "升级产生一个 commit");
  assert.equal(lastSubject(world), "upgrade: demo v1.0.0 → v1.1.0");
  assert.equal(gitOutput(world.registry, ["cat-file", "-t", "vendor/demo@v1.1.0"]).trim(), "tag");
  assert.equal(registryStatus(world), "");

  // ⑥ restore：升级覆盖前留过 v1.0.0 快照；部署目录被改坏后按最近快照整目录换入。
  writeFileSync(join(globalDeployDir(world), "demo", "SKILL.md"), "被本地改坏。\n");
  const restored = world.run(["restore", "demo"]);
  assert.equal(restored.code, 0, restored.stderr);
  assert.equal(deployedText(world, "demo"), V1, "应回到最近一份部署前快照");
  const lastRestore = stateEntry(world, "demo").last_restore as Record<string, unknown>;
  assert.match(String(lastRestore.snapshot), /^deploy-demo-\d{8}T\d{6}Z$/);
  assert.equal(commitCount(world), baseline + 2, "restore 不产生 commit");
  // 快照是旧版，而中心仓已经前进：状态如实报 drifted，不冒充 clean。
  const afterRestore = world.run(["status"]);
  assert.equal(afterRestore.code, 0, afterRestore.stderr);
  assert.deepEqual(statusSkill(world, "demo").drift_files, ["SKILL.md"]);

  // ⑦ unadopt：项目副本还原、requires 摘掉、部署副本与中心仓目录删除，一个 commit。
  const unadopted = world.run(["unadopt", "alpha", "--yes"], { cwd: world.project });
  assert.equal(unadopted.code, 0, unadopted.stderr);
  assert.equal(readFileSync(join(world.project, "alpha", "SKILL.md"), "utf8"), PROJECT_SKILL);
  assert.equal(readFileSync(join(world.project, "alpha", "notes.md"), "utf8"), "补充说明。\n");
  assert.deepEqual(readJsonFile(join(world.project, ".skills.json")).requires, []);
  assert.ok(!existsSync(join(globalDeployDir(world), "alpha")), "全局部署副本应删除");
  assert.ok(!existsSync(join(projectDeployDir(world), "alpha")), "项目部署副本应删除");
  assert.ok(!existsSync(join(world.registry, "public", "alpha")), "中心仓目录应删除");
  assert.ok(existsSync(join(globalDeployDir(world), "demo")), "其它技能不得受牵连");
  assert.equal(commitCount(world), baseline + 3, "撤销产生一个 commit");
  assert.equal(lastSubject(world), "unadopt: alpha");
  assert.equal(registryStatus(world), "", "撤销后工作区干净");
});
