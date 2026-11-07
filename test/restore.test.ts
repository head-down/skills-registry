import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  globalDeployDir,
  globalMetaDir,
  skillFiles,
  writeConfig,
  writeRegistrySkill,
} from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";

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

function stateOf(world: World): Record<string, unknown> {
  return JSON.parse(readFileSync(join(globalMetaDir(world), "state.json"), "utf8")) as Record<string, unknown>;
}

function entryOf(world: World, name: string): Record<string, unknown> {
  const skills = stateOf(world).skills as Record<string, Record<string, unknown>>;
  const entry = skills[name];
  assert.ok(entry, `state.json 缺少 ${name}`);
  return entry;
}

function deployedText(world: World, name: string, file = "SKILL.md"): string {
  return readFileSync(join(globalDeployDir(world), name, file), "utf8").replace(/\r\n/g, "\n");
}

function statusSkill(world: World, name: string): Record<string, unknown> {
  const result = world.run(["status", "--json"]);
  assert.equal(result.code, 0, result.stderr);
  const doc = JSON.parse(result.stdout) as { skills: Record<string, unknown>[] };
  const skill = doc.skills.find((entry) => entry.name === name);
  assert.ok(skill, `status 里缺少 ${name}`);
  return skill;
}

test("restore 默认取最近一份快照，整目录换入并写 last_restore", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const v1 = skillFiles("fresh", undefined, "第一版。\n");
  writeRegistrySkill(world, "public/fresh", v1);
  assert.equal(world.run(["sync"]).code, 0);

  writeRegistrySkill(world, "public/fresh", skillFiles("fresh", undefined, "第二版。\n"));
  assert.equal(world.run(["sync"]).code, 0);
  const before = entryOf(world, "fresh");
  const cleanSyncBefore = stateOf(world).last_clean_sync;

  const snapshots = snapshotNames(world);
  assert.equal(snapshots.length, 1, "覆盖前应留一份 deploy 快照");
  const latest = snapshots[0] ?? "";
  assert.match(latest, /^deploy-fresh-\d{8}T\d{6}Z$/);

  // 改坏部署目录：改内容 + 塞入多余文件，restore 应整目录换入。
  writeFileSync(join(globalDeployDir(world), "fresh", "SKILL.md"), "坏掉了。\n");
  writeFileSync(join(globalDeployDir(world), "fresh", "extra.txt"), "残留。\n");

  const result = world.run(["restore", "fresh"]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /已恢复 fresh/);
  assert.match(result.stdout, new RegExp(latest));

  assert.equal(deployedText(world, "fresh"), v1["SKILL.md"]);
  assert.ok(!existsSync(join(globalDeployDir(world), "fresh", "extra.txt")), "整目录换入应丢弃多余文件");

  const entry = entryOf(world, "fresh");
  const lastRestore = entry.last_restore as { snapshot: string; at: string };
  assert.equal(lastRestore.snapshot, latest);
  assert.ok(!Number.isNaN(Date.parse(lastRestore.at)), "last_restore.at 应是 ISO 时间");
  assert.deepEqual(entry.rendered_sha256, before.rendered_sha256, "恢复不得改渲染哈希");
  assert.deepEqual(stateOf(world).last_clean_sync, cleanSyncBefore, "恢复不得改 last_clean_sync");

  const restoreSnapshots = snapshotNames(world).filter((name) => name.startsWith("restore-fresh-"));
  assert.equal(restoreSnapshots.length, 1, "换入前应把坏内容也留一份快照");
  assert.match(
    readFileSync(join(globalMetaDir(world), "snapshots", restoreSnapshots[0] ?? "", "SKILL.md"), "utf8"),
    /坏掉了/,
  );

  const skill = statusSkill(world, "fresh");
  assert.deepEqual(skill.last_restore, lastRestore, "status 应能看到 last_restore");
  assert.equal(skill.status, "drifted", "快照内容不等于当前期望内容时如实报 drifted");
});

test("restore --from 指定快照，恢复后 status 认回 clean", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const v1 = skillFiles("fresh", undefined, "第一版。\n");
  writeRegistrySkill(world, "public/fresh", v1);
  assert.equal(world.run(["sync"]).code, 0);

  writeRegistrySkill(world, "public/fresh", skillFiles("fresh", undefined, "第二版。\n"));
  assert.equal(world.run(["sync"]).code, 0);

  // 回到第一版：此刻 state 期望第一版，磁盘上留有一份第一版快照与一份第二版快照。
  writeRegistrySkill(world, "public/fresh", v1);
  assert.equal(world.run(["sync"]).code, 0);

  const snapshots = snapshotNames(world);
  assert.equal(snapshots.length, 2);
  const v1Snapshot = snapshots.find((name) => {
    const body = readFileSync(join(globalMetaDir(world), "snapshots", name, "SKILL.md"), "utf8");
    return body.includes("第一版");
  });
  assert.ok(v1Snapshot, "应有第一版快照");

  // 删掉整个部署目录，模拟最彻底的坏投射。
  rmSync(join(globalDeployDir(world), "fresh"), { recursive: true, force: true });

  const result = world.run(["restore", "fresh", "--from", v1Snapshot]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(deployedText(world, "fresh"), v1["SKILL.md"]);

  const skill = statusSkill(world, "fresh");
  assert.equal(skill.status, "clean", "快照等于当前期望内容时应认回 clean");
  assert.deepEqual(skill.drift_files, []);
  assert.equal((skill.last_restore as { snapshot: string }).snapshot, v1Snapshot);
});

test("下一次 sync 成功部署后 last_restore 清空", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/fresh", skillFiles("fresh", undefined, "第一版。\n"));
  assert.equal(world.run(["sync"]).code, 0);
  writeRegistrySkill(world, "public/fresh", skillFiles("fresh", undefined, "第二版。\n"));
  assert.equal(world.run(["sync"]).code, 0);
  writeFileSync(join(globalDeployDir(world), "fresh", "SKILL.md"), "坏掉了。\n");

  assert.equal(world.run(["restore", "fresh"]).code, 0);
  assert.notEqual(entryOf(world, "fresh").last_restore, null);

  // public 是只读 scope，本地改动需要 --force 才会被覆盖；这里只关心成功部署后的清理。
  const synced = world.run(["sync", "--force"]);
  assert.equal(synced.code, 0, synced.stderr);
  assert.equal(entryOf(world, "fresh").last_restore, null, "正常部署应把 last_restore 清空");
  assert.equal(statusSkill(world, "fresh").last_restore, null);
});

test("快照缺失时退出 1，明确报错且不重建、不改部署目录", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/fresh", skillFiles("fresh"));
  assert.equal(world.run(["sync"]).code, 0);
  const target = join(globalDeployDir(world), "fresh", "SKILL.md");
  writeFileSync(target, "坏掉了。\n");

  const result = world.run(["restore", "fresh"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /快照/);
  assert.match(result.stderr, /不会重建/);
  assert.equal(readFileSync(target, "utf8"), "坏掉了。\n", "缺快照不得改动部署目录");
  assert.deepEqual(snapshotNames(world), [], "缺快照不得静默重建快照");

  const named = world.run(["restore", "fresh", "--from", "deploy-fresh-20000101T000000Z"]);
  assert.equal(named.code, 1);
  assert.match(named.stderr, /快照不存在/);
  assert.match(named.stderr, /deploy-fresh-20000101T000000Z/);
});

test("restore 用法错误退出 2", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  assert.equal(world.run(["restore"]).code, 2);
  assert.equal(world.run(["restore", "a", "b"]).code, 2);
  assert.equal(world.run(["restore", "fresh", "--bogus"]).code, 2);
});

test("换入失败时不丢部署内容、不写 last_restore", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/fresh", skillFiles("fresh", undefined, "第一版。\n"));
  assert.equal(world.run(["sync"]).code, 0);
  writeRegistrySkill(world, "public/fresh", skillFiles("fresh", undefined, "第二版。\n"));
  assert.equal(world.run(["sync"]).code, 0);

  const before = entryOf(world, "fresh");
  const textBefore = deployedText(world, "fresh");

  // 用旧名注入：两个变量名都得认（团队文档里两种写法都出现过）。
  const result = world.run(["restore", "fresh"], { env: world.env({ SKILLS_TEST_FAIL_RENAME: "EACCES" }) });

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, /换入 .* 失败/);
  assert.match(result.stderr, /已从快照 .* 恢复原部署/);
  assert.doesNotMatch(result.stderr, /内部错误/);
  assert.equal(deployedText(world, "fresh"), textBefore, "部署内容必须原样回来");
  assert.equal(entryOf(world, "fresh").last_restore, before.last_restore, "失败不得写 last_restore");
  assert.equal(entryOf(world, "fresh").last_restore, null);
});

test("跨盘换入（EXDEV）退回复制，restore 照常成功", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const v1 = skillFiles("fresh", undefined, "第一版。\n");
  writeRegistrySkill(world, "public/fresh", v1);
  assert.equal(world.run(["sync"]).code, 0);
  writeRegistrySkill(world, "public/fresh", skillFiles("fresh", undefined, "第二版。\n"));
  assert.equal(world.run(["sync"]).code, 0);

  const result = world.run(["restore", "fresh"], { env: world.env({ SKILLS_TEST_RENAME_FAIL: "EXDEV" }) });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(deployedText(world, "fresh"), v1["SKILL.md"]);
  assert.ok(entryOf(world, "fresh").last_restore, "换入成功后才写 last_restore");
});
