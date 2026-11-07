import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** 按 name 取技能记录：skills[] 的顺序不是契约，不能用下标。 */
function skillOf(world: World, name: string): Record<string, unknown> | undefined {
  return (readStatus(world).skills as Record<string, unknown>[]).find((entry) => entry.name === name);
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
  const hold = pack.hold as Record<string, unknown>;
  assert.equal(hold.ref, "v1.0.0");
  assert.match(String(hold.since), /^\d{4}-\d{2}-\d{2}$/, "hold.since 只记日期");
  assert.match(readFileSync(join(world.registry, "vendor", "demo", "demo", "SKILL.md"), "utf8"), /第一版/);
  assert.equal(gitOutput(world.registry, ["log", "-1", "--pretty=%s"]).trim(), "upgrade: demo v1.1.0 → v1.0.0 (hold)");
  assert.equal(gitOutput(world.registry, ["cat-file", "-t", "vendor/demo@v1.0.0"]).trim(), "tag");

  const status = world.run(["status"]);
  assert.equal(status.code, 0, status.stderr);
  assert.equal(skillOf(world, "demo")?.status, "held");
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

test("没有观测时 upgrade --to 旧 ref 照样写 hold，status 报 held 且不编造上游", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world, "v1.1.0", V2);

  const result = world.run(["upgrade", "demo", "--to", "v1.0.0"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal((packOf(world).hold as Record<string, unknown>).ref, "v1.0.0");
  assert.ok(!existsSync(upstreamPath(world)), "本用例刻意不写观测");

  const status = world.run(["status"]);
  assert.equal(status.code, 0, status.stderr);
  const skill = skillOf(world, "demo");
  assert.equal(skill?.status, "held");
  assert.equal(skill?.held_ref, "v1.0.0");
  assert.match(status.stdout, /held at v1\.0\.0/);
  assert.doesNotMatch(status.stdout, /上游已有/, "没有观测就不该编造上游版本");
  assert.doesNotMatch(status.stderr, /落后/);
});

test("回滚写下的 hold 在下一次升级时清空：不依赖观测", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world, "v1.1.0", V2);
  observeLatest(world, "v1.1.0");
  assert.equal(world.run(["upgrade", "demo", "--to", "v1.0.0"]).code, 0);
  assert.ok(packOf(world).hold !== undefined, "回滚应写 hold");

  // 观测删掉：清 hold 是升级语义，不该等下一轮 check。
  rmSync(upstreamPath(world), { force: true });
  const result = world.run(["upgrade", "demo", "--to", "v1.1.0"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(packOf(world).hold, undefined, "升级离开被 hold 的版本即清空 hold");

  assert.equal(world.run(["status"]).code, 0);
  const skill = skillOf(world, "demo");
  assert.equal(skill?.status, "clean");
  assert.equal(skill?.held_ref, null);
});

test("来源里缺技能目录时整体拒绝：vendor 与 lock 一个字节都不变", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world, "v1.0.0", V1);
  // 锁里声明两个技能，上游只有 demo：ghost 取不到。
  writeLock(world, {
    demo: {
      repo_url: world.upstream,
      version: "1.0.0",
      resolved_ref: "v1.0.0",
      resolved_commit: upstreamSha(world, "v1.0.0"),
      skill_subset: ["demo", "ghost"],
    },
  });
  commitRegistry(world, "chore: 声明两个技能");

  const headBefore = gitOutput(world.registry, ["rev-parse", "HEAD"]).trim();
  const vendorBefore = readFileSync(join(world.registry, "vendor", "demo", "demo", "SKILL.md"), "utf8");
  const lockBefore = readFileSync(join(world.registry, "lock.json"), "utf8");

  const result = world.run(["upgrade", "demo", "--to", "v1.1.0"]);

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, /没有技能目录 ghost/);
  assert.equal(packOf(world).resolved_ref, "v1.0.0");
  assert.equal(readFileSync(join(world.registry, "vendor", "demo", "demo", "SKILL.md"), "utf8"), vendorBefore);
  assert.equal(readFileSync(join(world.registry, "lock.json"), "utf8"), lockBefore);
  assert.equal(gitOutput(world.registry, ["rev-parse", "HEAD"]).trim(), headBefore);
});

test("以 - 开头的 ref 被拒绝，不会被当成 git 选项", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world, "v1.0.0", V1);
  const headBefore = gitOutput(world.registry, ["rev-parse", "HEAD"]).trim();

  const result = world.run(["upgrade", "demo", "--to", "-x"]);

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, /不得以 - 开头/);
  assert.equal(gitOutput(world.registry, ["rev-parse", "HEAD"]).trim(), headBefore);
});

test("升级已提交但投射失败时，单独说明 vendor 与 lock 已升级", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world, "v1.0.0", V1);
  // 覆盖层锚点在新版本里不存在：升级本身成功，投射被阻断。
  writeJson(join(world.registry, "overrides", "demo", "override.json"), {
    for: null,
    reason: null,
    only_on: [],
    edits: [{ file: "SKILL.md", find: "这段锚点在两版里都不存在", replace: "x" }],
  });
  commitRegistry(world, "feat: 覆盖层");

  const result = world.run(["upgrade", "demo", "--to", "v1.1.0"]);

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stdout, /upgrade: demo v1\.0\.0 → v1\.1\.0/);
  assert.match(result.stderr, /只是投射失败/);
  assert.match(result.stderr, /vendor 与 lock 已升级并提交 [0-9a-f]{7}/);
  assert.equal(packOf(world).resolved_ref, "v1.1.0", "锁已前进");
});
