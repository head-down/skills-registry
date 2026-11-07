import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  commitRegistry,
  gitOutput,
  globalDeployDir,
  readStatus,
  readUpstream,
  upstreamPath,
  upstreamSha,
  writeConfig,
  writeJson,
  writeLock,
  writeRegistrySkill,
} from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";

const V1 = "---\nname: demo\ndescription: 演示技能\n---\n\n第一版。\n";
const V2 = "---\nname: demo\ndescription: 演示技能\n---\n\n第二版。\n";

/** 中心仓钉在 ref 上，vendor 里放这个 ref 的 SKILL.md，工作区干净。 */
function pinnedWorld(world: World, ref: string, body: string): void {
  writeConfig(world);
  writeLock(world, {
    demo: {
      repo_url: world.upstream,
      version: ref.replace(/^v/, ""),
      resolved_ref: ref,
      resolved_commit: upstreamSha(world, ref),
      skill_subset: ["demo"],
    },
  });
  writeRegistrySkill(world, "vendor/demo/demo", { "SKILL.md": body });
  commitRegistry(world, `chore: pin demo ${ref}`);
}

function lockOf(world: World): Record<string, unknown> {
  return JSON.parse(readFileSync(join(world.registry, "lock.json"), "utf8")) as Record<string, unknown>;
}

function packOf(world: World): Record<string, unknown> {
  return (lockOf(world).packs as Record<string, Record<string, unknown>>).demo as Record<string, unknown>;
}

function observeLatest(world: World, ref: string): void {
  writeJson(upstreamPath(world), {
    schema_version: 1,
    packs: {
      demo: {
        checked_at: "2026-11-07T10:00:00.000Z",
        latest_ref: ref,
        latest_commit: upstreamSha(world, ref),
        added: [],
        removed: [],
        changed_files: 1,
      },
    },
  });
}

test("upgrade 默认升到最新：改锁、替换 vendor、重投射、一个 commit、注记 tag", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world, "v1.0.0", V1);

  const result = world.run(["upgrade", "demo"]);

  assert.equal(result.code, 0, result.stderr);
  const pack = packOf(world);
  assert.equal(pack.resolved_ref, "v1.1.0");
  assert.equal(pack.version, "1.1.0");
  assert.equal(pack.resolved_commit, upstreamSha(world, "v1.1.0"));
  assert.equal(pack.hold, undefined, "升到最新应清空 hold");
  assert.match(String(pack.content_hash), /^sha256:[0-9a-f]{64}$/);

  assert.match(readFileSync(join(world.registry, "vendor", "demo", "demo", "SKILL.md"), "utf8"), /第二版/);
  assert.match(readFileSync(join(globalDeployDir(world), "demo", "SKILL.md"), "utf8"), /第二版/);

  assert.equal(gitOutput(world.registry, ["log", "-1", "--pretty=%s"]).trim(), "upgrade: demo v1.0.0 → v1.1.0");
  assert.equal(gitOutput(world.registry, ["cat-file", "-t", "vendor/demo@v1.1.0"]).trim(), "tag");
  assert.equal(
    gitOutput(world.registry, ["rev-parse", "vendor/demo@v1.1.0^{commit}"]).trim(),
    gitOutput(world.registry, ["rev-parse", "HEAD"]).trim(),
  );
});

test("upgrade --to 更旧 ref 是回滚：写 hold、status 变 held 且不告警", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world, "v1.1.0", V2);
  observeLatest(world, "v1.1.0");

  const result = world.run(["upgrade", "demo", "--to", "v1.0.0"]);

  assert.equal(result.code, 0, result.stderr);
  const pack = packOf(world);
  assert.equal(pack.resolved_ref, "v1.0.0");
  assert.deepEqual(pack.hold, { ref: "v1.0.0", since: new Date().toISOString().slice(0, 10) });
  assert.match(readFileSync(join(world.registry, "vendor", "demo", "demo", "SKILL.md"), "utf8"), /第一版/);
  assert.equal(gitOutput(world.registry, ["log", "-1", "--pretty=%s"]).trim(), "upgrade: demo v1.1.0 → v1.0.0 (hold)");
  assert.equal(gitOutput(world.registry, ["cat-file", "-t", "vendor/demo@v1.0.0"]).trim(), "tag");

  const status = world.run(["status"]);
  assert.equal(status.code, 0, status.stderr);
  assert.equal((readStatus(world).skills as Record<string, unknown>[])[0]?.status, "held");
  assert.match(status.stdout, /held at v1\.0\.0（上游已有 v1\.1\.0）/);
  assert.doesNotMatch(status.stderr, /落后/);
});

test("ref 在中心仓、缓存和上游三处都没有时拒绝，不退化成最新版", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world, "v1.0.0", V1);
  const headBefore = gitOutput(world.registry, ["rev-parse", "HEAD"]).trim();

  const result = world.run(["upgrade", "demo", "--to", "v9.9.9"]);

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, /拿不到 demo@v9\.9\.9/);
  assert.equal(gitOutput(world.registry, ["rev-parse", "HEAD"]).trim(), headBefore, "拒绝时不得产生提交");
  assert.equal(packOf(world).resolved_ref, "v1.0.0");
  assert.match(readFileSync(join(world.registry, "vendor", "demo", "demo", "SKILL.md"), "utf8"), /第一版/);
});

test("工作区不干净时拒绝升级且不写任何文件", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world, "v1.0.0", V1);
  const lockBefore = readFileSync(join(world.registry, "lock.json"), "utf8");
  const headBefore = gitOutput(world.registry, ["rev-parse", "HEAD"]).trim();
  writeFileSync(join(world.registry, "dirty.txt"), "未提交\n");

  const result = world.run(["upgrade", "demo", "--to", "v1.1.0"]);

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, /不干净/);
  assert.equal(readFileSync(join(world.registry, "lock.json"), "utf8"), lockBefore);
  assert.equal(gitOutput(world.registry, ["rev-parse", "HEAD"]).trim(), headBefore);
  assert.match(readFileSync(join(world.registry, "vendor", "demo", "demo", "SKILL.md"), "utf8"), /第一版/);
});

test("upgrade 再来一次同版本是 noop：不产生新提交", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world, "v1.1.0", V2);
  observeLatest(world, "v1.1.0");
  const headBefore = gitOutput(world.registry, ["rev-parse", "HEAD"]).trim();

  const result = world.run(["upgrade", "demo"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /已在 v1\.1\.0/);
  assert.equal(gitOutput(world.registry, ["rev-parse", "HEAD"]).trim(), headBefore);
});

test("sync 遇到网络失败只提示，按当前钉的版本继续投射", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world, "v1.0.0", V1);
  writeLock(world, {
    demo: {
      repo_url: join(world.root, "no-such-upstream"),
      version: "1.0.0",
      resolved_ref: "v1.0.0",
      resolved_commit: upstreamSha(world, "v1.0.0"),
      skill_subset: ["demo"],
    },
  });
  commitRegistry(world, "chore: 断网夹具");

  const result = world.run(["sync"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /上游检查跳过/);
  assert.match(result.stderr, /按当前钉的版本继续/);
  assert.ok(existsSync(join(globalDeployDir(world), "demo", "SKILL.md")));
  assert.match(readFileSync(join(globalDeployDir(world), "demo", "SKILL.md"), "utf8"), /第一版/);
});

test("sync --dry-run 不写观测：上游可达也只读不写", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world, "v1.0.0", V1);

  const result = world.run(["sync", "--dry-run"]);

  assert.equal(result.code, 0, result.stderr);
  assert.ok(!existsSync(upstreamPath(world)), "dry-run 不得写 upstream.json");
});
