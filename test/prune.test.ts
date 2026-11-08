import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deploySkill,
  globalDeployDir,
  globalMetaDir,
  projectDeployDir,
  projectMetaDir,
  skillFiles,
  writeAliases,
  writeConfig,
  writeProjectManifest,
  writeRegistrySkill,
  writeState,
} from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";

/** 世界指纹：路径 + 大小 + mtime。任何一次写盘都会改变它。 */
function fingerprint(root: string): string[] {
  const out: string[] = [];
  walk(root, "");
  return out.sort();

  function walk(dir: string, relative: string): void {
    let entries: Dirent[];
    try {
      entries = readdirSync(join(dir, relative), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = relative === "" ? entry.name : relative + "/" + entry.name;
      if (entry.isDirectory()) {
        out.push(child + "/");
        walk(dir, child);
        continue;
      }
      const stats = statSync(join(dir, child));
      out.push(child + "|" + stats.size + "|" + stats.mtimeMs);
    }
  }
}

function dirNames(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** 全局站点上一个不属于中心仓的技能：库存盘点里的 orphan。 */
function deployOrphan(world: World, name: string, body = "野技能。\n"): string {
  return deploySkill(globalDeployDir(world), name, skillFiles(name, undefined, body));
}

test("prune 缺省只列清单，零写入；declined 之外的 orphan / zombie 都点名", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/managed", skillFiles("managed"));
  deploySkill(globalDeployDir(world), "managed", skillFiles("managed"));
  deployOrphan(world, "stale-one");
  writeAliases(world, { "old-name": { deleted: true } });
  deployOrphan(world, "old-name");

  const before = fingerprint(world.root);
  const result = world.run(["prune"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /stale-one/);
  assert.match(result.stdout, /old-name/);
  assert.match(result.stdout, /orphan/);
  assert.match(result.stdout, /zombie/);
  assert.doesNotMatch(result.stdout, /managed/);
  assert.match(result.stdout, /dry-run/);

  assert.deepEqual(fingerprint(world.root), before, "缺省不得写任何字节");
  assert.equal(existsSync(join(globalMetaDir(world), "snapshots")), false);
  assert.equal(existsSync(join(globalMetaDir(world), "trash")), false);
  assert.ok(existsSync(join(globalDeployDir(world), "stale-one", "SKILL.md")));
});

test("非 TTY 未带 --yes：打印计划后拒绝，什么都不动", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  deployOrphan(world, "stale-one");

  const result = world.run(["prune", "--apply"]);

  assert.equal(result.code, 1);
  assert.match(result.stdout, /stale-one/);
  assert.match(result.stderr, /--yes/);
  assert.ok(existsSync(join(globalDeployDir(world), "stale-one", "SKILL.md")));
  assert.equal(existsSync(join(globalMetaDir(world), "snapshots")), false);
  assert.equal(existsSync(join(globalMetaDir(world), "trash")), false);
});

test("--apply：先留整树快照，再把待处置技能移入回收区", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/managed", skillFiles("managed"));
  deploySkill(globalDeployDir(world), "managed", skillFiles("managed"));
  deployOrphan(world, "stale-one", "该被收走的正文。\n");

  const result = world.run(["prune", "--apply", "--yes"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /stale-one/);

  const snapshots = dirNames(join(globalMetaDir(world), "snapshots"));
  assert.equal(snapshots.length, 1);
  assert.match(snapshots[0] ?? "", /^prune-\d{8}T\d{6}Z$/);
  const snapshotDir = join(globalMetaDir(world), "snapshots", snapshots[0] ?? "");
  assert.match(
    readFileSync(join(snapshotDir, "stale-one", "SKILL.md"), "utf8").replace(/\r\n/g, "\n"),
    /该被收走的正文/,
    "整树快照必须包含待处置目录",
  );
  assert.ok(existsSync(join(snapshotDir, "managed", "SKILL.md")), "快照是整棵树，不只是待处置项");

  assert.equal(existsSync(join(globalDeployDir(world), "stale-one")), false);
  assert.ok(existsSync(join(globalDeployDir(world), "managed", "SKILL.md")), "仍在管理的技能不得被动");

  const batches = dirNames(join(globalMetaDir(world), "trash"));
  assert.equal(batches.length, 1);
  assert.match(batches[0] ?? "", /^\d{8}T\d{6}Z$/);
  assert.match(
    readFileSync(join(globalMetaDir(world), "trash", batches[0] ?? "", "stale-one", "SKILL.md"), "utf8"),
    /该被收走的正文/,
  );
});

test("--purge 配合 --apply 才真删，回收区不留副本", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  deployOrphan(world, "junk");

  const result = world.run(["prune", "--apply", "--purge", "--yes"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(existsSync(join(globalDeployDir(world), "junk")), false);
  assert.deepEqual(dirNames(join(globalMetaDir(world), "trash")), [], "purge 不写回收区");

  const snapshots = dirNames(join(globalMetaDir(world), "snapshots"));
  assert.equal(snapshots.length, 1, "真删前仍必须留整树快照");
  assert.ok(existsSync(join(globalMetaDir(world), "snapshots", snapshots[0] ?? "", "junk", "SKILL.md")));
});

test("单独 --purge 是用法错误", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const result = world.run(["prune", "--purge"]);

  assert.equal(result.code, 2);
});

test("declined 不进清单；站点按 cwd 判定，只处置项目站点", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeProjectManifest(world, {
    project: "demo",
    requires: [],
    declined: [{ name: "ignored", reason: "项目自己维护", since: "2026-11-01" }],
  });
  deploySkill(projectDeployDir(world), "ignored", skillFiles("ignored"));
  deploySkill(projectDeployDir(world), "junk", skillFiles("junk"));
  deployOrphan(world, "global-junk");

  const listed = world.run(["prune"], { cwd: world.project });
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, /junk/);
  assert.doesNotMatch(listed.stdout, /ignored/, "declined 不得出现在清单里");
  assert.doesNotMatch(listed.stdout, /global-junk/, "项目内只处置项目站点");

  const applied = world.run(["prune", "--apply", "--yes"], { cwd: world.project });
  assert.equal(applied.code, 0, applied.stderr);
  assert.equal(existsSync(join(projectDeployDir(world), "junk")), false);
  assert.ok(existsSync(join(projectDeployDir(world), "ignored", "SKILL.md")), "declined 目录必须原样保留");
  assert.ok(existsSync(join(globalDeployDir(world), "global-junk", "SKILL.md")), "全局站点不得被项目内命令改动");
  assert.equal(dirNames(join(projectMetaDir(world), "trash")).length, 1);
  assert.equal(existsSync(join(globalMetaDir(world), "snapshots")), false);
  assert.equal(existsSync(join(globalMetaDir(world), "trash")), false);
});

test("没有可处置项时不动手，退出 0", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeRegistrySkill(world, "public/managed", skillFiles("managed"));
  deploySkill(globalDeployDir(world), "managed", skillFiles("managed"));

  const result = world.run(["prune", "--apply", "--yes"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /没有需要处置/);
  assert.equal(existsSync(join(globalMetaDir(world), "snapshots")), false);
  assert.equal(existsSync(join(globalMetaDir(world), "trash")), false);
});

test("回收区保留最近三批，更旧的整批删除", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  for (const name of ["junk-1", "junk-2", "junk-3", "junk-4"]) {
    deployOrphan(world, name);
    const result = world.run(["prune", "--apply", "--yes"]);
    assert.equal(result.code, 0, result.stderr);
  }

  const batches = dirNames(join(globalMetaDir(world), "trash"));
  assert.equal(batches.length, 3);

  const remaining = batches.flatMap((batch) => dirNames(join(globalMetaDir(world), "trash", batch)));
  assert.deepEqual(remaining.sort(), ["junk-2", "junk-3", "junk-4"]);
});

test("--json 时 stdout 只有清单对象", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  deployOrphan(world, "stale-one");

  const result = world.run(["prune", "--json"]);

  assert.equal(result.code, 0, result.stderr);
  const doc = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.equal(doc.site, "global");
  assert.equal(doc.dry_run, true);
  assert.equal(doc.applied, false);
  const items = doc.items as { kind: string; name: string; path: string }[];
  assert.equal(items.length, 1);
  assert.equal(items[0]?.kind, "orphan");
  assert.equal(items[0]?.name, "stale-one");
  assert.equal(items[0]?.path, join(globalDeployDir(world), "stale-one"));
  assert.equal((doc.summary as Record<string, number>).orphan, 1);
  assert.equal(doc.snapshot, null);
  assert.equal(doc.trash, null);
});

test("项目里有全局同名副本时，prune 在项目站点列出遮蔽项并指向项目那份", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeProjectManifest(world, { project: "demo", requires: [], declined: [] });
  writeRegistrySkill(world, "public/managed", skillFiles("managed"));
  deploySkill(globalDeployDir(world), "managed", skillFiles("managed"));
  deploySkill(projectDeployDir(world), "managed", skillFiles("managed", undefined, "项目副本。\n"));

  const listed = world.run(["prune", "--json"], { cwd: world.project });

  assert.equal(listed.code, 0, listed.stderr);
  const doc = JSON.parse(listed.stdout) as {
    site: string;
    items: { kind: string; name: string; path: string }[];
    summary: Record<string, number>;
  };
  assert.equal(doc.site, "demo");
  const shadowed = doc.items.filter((item) => item.kind === "shadowed");
  assert.deepEqual(shadowed.map((item) => item.name), ["managed"]);
  assert.equal(
    shadowed[0]?.path,
    join(projectDeployDir(world), "managed"),
    "要删的是项目里那份副本，不是全局那份",
  );
  assert.equal(doc.summary.shadowed, 1);
});

test("站在项目外时 prune 不产出遮蔽项：连副本在哪都不知道", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeProjectManifest(world, { project: "demo", requires: [], declined: [] });
  writeRegistrySkill(world, "public/managed", skillFiles("managed"));
  deploySkill(globalDeployDir(world), "managed", skillFiles("managed"));
  deploySkill(projectDeployDir(world), "managed", skillFiles("managed"));

  const listed = world.run(["prune", "--json"]);

  assert.equal(listed.code, 0, listed.stderr);
  const doc = JSON.parse(listed.stdout) as { site: string; items: unknown[] };
  assert.equal(doc.site, "global");
  assert.deepEqual(doc.items, [], "全局站点上没有可处置项：managed 受管、遮蔽副本在项目里");
});

test("处置遮蔽副本后 status 归零，全局那份从 shadowed 回到 clean", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeProjectManifest(world, { project: "demo", requires: [], declined: [] });
  writeRegistrySkill(world, "public/managed", skillFiles("managed"));
  deploySkill(globalDeployDir(world), "managed", skillFiles("managed"));
  writeState(world, "global", { managed: { rendered: skillFiles("managed") } });
  deploySkill(projectDeployDir(world), "managed", skillFiles("managed", undefined, "项目副本。\n"));

  const applied = world.run(["prune", "--apply", "--yes"], { cwd: world.project });
  assert.equal(applied.code, 0, applied.stderr);
  assert.equal(existsSync(join(projectDeployDir(world), "managed")), false, "项目副本应被收走");
  assert.ok(existsSync(join(globalDeployDir(world), "managed", "SKILL.md")), "全局那份不得被动");

  const status = world.run(["status", "--json"], { cwd: world.project });
  assert.equal(status.code, 0, status.stderr);
  const doc = JSON.parse(status.stdout) as {
    skills: { site: string; name: string; status: string }[];
    orphans: { kind: string; name: string; site: string }[];
    summary: Record<string, number>;
  };
  assert.deepEqual(doc.orphans.filter((entry) => entry.kind === "shadowed"), [], "遮蔽链应消失");
  const managed = doc.skills.find((entry) => entry.site === "global" && entry.name === "managed");
  assert.equal(managed?.status, "clean", "遮蔽解除后全局那份应报 clean");
  assert.equal(doc.summary.shadowed ?? 0, 0);
});

