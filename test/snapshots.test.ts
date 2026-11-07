import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  globalMetaDir,
  projectMetaDir,
  skillFiles,
  writeConfig,
  writeProjectManifest,
  writeRegistrySkill,
} from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";

interface ListedSnapshot {
  site: string;
  name: string | null;
  reason: string;
  ts: string;
  dir: string;
  path: string;
}

function snapshotNames(world: World): string[] {
  const dir = join(globalMetaDir(world), "snapshots");
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function synced(world: World, name: string, bodies: string[]): void {
  writeRegistrySkill(world, `public/${name}`, skillFiles(name, undefined, bodies[0] ?? "正文。\n"));
  assert.equal(world.run(["sync"]).code, 0);
  for (const body of bodies.slice(1)) {
    writeRegistrySkill(world, `public/${name}`, skillFiles(name, undefined, body));
    assert.equal(world.run(["sync"]).code, 0);
  }
}

function listJson(world: World, cwd?: string): ListedSnapshot[] {
  const result = world.run(["snapshots", "list", "--json"], cwd === undefined ? {} : { cwd });
  assert.equal(result.code, 0, result.stderr);
  const doc = JSON.parse(result.stdout) as { snapshots: ListedSnapshot[] };
  return doc.snapshots;
}

function makeSnapshot(metaDir: string, dirName: string, body: string): void {
  const dir = join(metaDir, "snapshots", dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), body);
}

function dirsIn(metaDir: string): string[] {
  try {
    return readdirSync(join(metaDir, "snapshots"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

test("snapshots list 按站点/技能/原因/时间列举，--json 与人类表格同源", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  synced(world, "fresh", ["第一版。\n", "第二版。\n", "第三版。\n", "第四版。\n"]);
  assert.equal(snapshotNames(world).length, 3, "默认每个 (站点, 技能) 保留三份");

  const human = world.run(["snapshots", "list"]);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /fresh/);
  assert.match(human.stdout, /deploy/);
  assert.match(human.stdout, /站点/);

  const listed = listJson(world);
  assert.equal(listed.length, 3);
  for (const entry of listed) {
    assert.equal(entry.site, "global");
    assert.equal(entry.name, "fresh");
    assert.equal(entry.reason, "deploy");
    assert.match(entry.ts, /^\d{8}T\d{6}Z$/);
    assert.match(entry.dir, /^deploy-fresh-\d{8}T\d{6}Z$/);
    assert.ok(entry.path.endsWith(entry.dir));
  }
  const stamps = listed.map((entry) => entry.ts);
  assert.deepEqual(stamps, [...stamps].sort(), "按时间升序");
  for (const entry of listed) assert.match(human.stdout, new RegExp(entry.dir));

  const empty = world.run(["snapshots", "list", "--json"], { cwd: world.project });
  assert.equal(empty.code, 0, empty.stderr);
  assert.equal((JSON.parse(empty.stdout) as { snapshots: unknown[] }).snapshots.length, 3);
});

test("snapshots gc --keep 按（站点, 技能）保留，打印删除清单", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  synced(world, "fresh", ["一。\n", "二。\n", "三。\n", "四。\n"]);
  synced(world, "other", ["一。\n", "二。\n"]);
  const before = snapshotNames(world);
  const freshBefore = before.filter((name) => name.includes("-fresh-"));
  assert.equal(freshBefore.length, 3);
  assert.equal(before.length, 4);

  const result = world.run(["snapshots", "gc", "--keep", "1"]);
  assert.equal(result.code, 0, result.stderr);

  const left = snapshotNames(world);
  assert.deepEqual(left, [freshBefore[2] ?? "", before.find((name) => name.includes("-other-")) ?? ""].sort());
  assert.equal((result.stdout.match(/deploy-/g) ?? []).length, 2, "删除清单应列出两份");
  assert.match(result.stdout, new RegExp(freshBefore[0] ?? ""));
  assert.match(result.stdout, new RegExp(freshBefore[1] ?? ""));

  const again = world.run(["snapshots", "gc", "--keep", "1"]);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /没有需要回收/);
  assert.deepEqual(snapshotNames(world), left);
});

test("snapshots gc 按站点分组，项目与全局互不影响", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeProjectManifest(world, { project: "demo" });

  makeSnapshot(globalMetaDir(world), "deploy-fresh-20260101T000000Z", "全局旧。\n");
  makeSnapshot(globalMetaDir(world), "deploy-fresh-20260101T000100Z", "全局新。\n");
  makeSnapshot(projectMetaDir(world), "deploy-fresh-20260101T000000Z", "项目旧。\n");
  makeSnapshot(projectMetaDir(world), "deploy-fresh-20260101T000100Z", "项目新。\n");

  const listed = listJson(world, world.project);
  assert.deepEqual(listed.map((entry) => entry.site), ["demo", "demo", "global", "global"]);
  assert.equal(listed.length, 4);

  const result = world.run(["snapshots", "gc", "--keep", "1"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);
  assert.equal((result.stdout.match(/deploy-fresh-/g) ?? []).length, 2);
  assert.deepEqual(dirsIn(globalMetaDir(world)), ["deploy-fresh-20260101T000100Z"]);
  assert.deepEqual(dirsIn(projectMetaDir(world)), ["deploy-fresh-20260101T000100Z"]);
});

test("snapshots 用法错误退出 2", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  assert.equal(world.run(["snapshots"]).code, 2);
  assert.equal(world.run(["snapshots", "frobnicate"]).code, 2);
  assert.equal(world.run(["snapshots", "gc"]).code, 2);
  assert.equal(world.run(["snapshots", "gc", "--keep", "abc"]).code, 2);
  assert.equal(world.run(["snapshots", "list", "--bogus"]).code, 2);
});
