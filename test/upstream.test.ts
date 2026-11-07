import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deploySkill,
  gitOutput,
  globalDeployDir,
  readStatus,
  readUpstream,
  skillFiles,
  upstreamPath,
  upstreamSha,
  writeConfig,
  writeJson,
  writeLock,
  writeRegistrySkill,
  writeState,
} from "./helpers/fixtures.js";
import { createWorld } from "./helpers/world.js";

function lockDemo(world: ReturnType<typeof createWorld>, repoUrl = world.upstream): void {
  writeLock(world, {
    demo: {
      repo_url: repoUrl,
      version: "1.0.0",
      resolved_ref: "v1.0.0",
      resolved_commit: upstreamSha(world, "v1.0.0"),
      skill_subset: ["demo"],
    },
  });
  writeRegistrySkill(
    world,
    "vendor/demo/demo",
    skillFiles("demo", { scope: "vendor", targets: ["codebuddy-global"], upstream: "demo", pinned: "v1.0.0" }),
  );
}

test("check 写入观测快照：latest_ref 取版本最高的 tag", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  lockDemo(world);

  const result = world.run(["check"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /v1\.1\.0/);

  const doc = readUpstream(world);
  assert.equal(doc.schema_version, 1);
  const pack = (doc.packs as Record<string, Record<string, unknown>>).demo;
  assert.ok(pack, "应写入 demo 的观测");
  assert.equal(pack.latest_ref, "v1.1.0");
  assert.equal(pack.latest_commit, upstreamSha(world, "v1.1.0"));
  assert.match(String(pack.checked_at), /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(pack.added, []);
  assert.deepEqual(pack.removed, []);
  assert.equal(pack.changed_files, 1);
});

test("check 没有版本 tag 时退回主干头，latest_ref 记作 main", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  const pinned = upstreamSha(world, "v1.0.0");
  const head = gitOutput(world.upstream, ["rev-parse", "HEAD"]).trim();
  gitOutput(world.upstream, ["tag", "-d", "v1.0.0"]);
  gitOutput(world.upstream, ["tag", "-d", "v1.1.0"]);
  writeConfig(world);
  writeLock(world, {
    demo: { repo_url: world.upstream, version: "1.0.0", resolved_ref: "v1.0.0", resolved_commit: pinned, skill_subset: ["demo"] },
  });
  writeRegistrySkill(
    world,
    "vendor/demo/demo",
    skillFiles("demo", { scope: "vendor", targets: ["codebuddy-global"], upstream: "demo", pinned: "v1.0.0" }),
  );

  const result = world.run(["check"]);

  assert.equal(result.code, 0, result.stderr);
  const pack = (readUpstream(world).packs as Record<string, Record<string, unknown>>).demo;
  assert.ok(pack, "应写入 demo 的观测");
  assert.equal(pack.latest_ref, "main");
  assert.equal(pack.latest_commit, head);
});

test("check --offline 只读已有观测，绝不联网", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  lockDemo(world, join(world.root, "no-such-upstream"));

  const missing = world.run(["check", "--offline"]);
  assert.equal(missing.code, 0, missing.stderr);
  assert.match(missing.stdout, /无观测/);
  assert.ok(!existsSync(upstreamPath(world)), "无观测时不得凭空写出观测文件");

  writeJson(upstreamPath(world), {
    schema_version: 1,
    packs: {
      demo: {
        checked_at: "2026-11-01T00:00:00.000Z",
        latest_ref: "v9.9.9",
        latest_commit: "f".repeat(40),
        added: [],
        removed: [],
        changed_files: 0,
      },
    },
  });
  const before = readFileSync(upstreamPath(world), "utf8");

  const offline = world.run(["check", "--offline"]);
  assert.equal(offline.code, 0, offline.stderr);
  assert.match(offline.stdout, /v9\.9\.9/);
  assert.equal(readFileSync(upstreamPath(world), "utf8"), before, "离线检查不得改写观测");
});

test("上游不可达时 check 打印查不到并以 1 退出，绝不把失败当最新", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  lockDemo(world, join(world.root, "no-such-upstream"));

  const result = world.run(["check"]);

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, /查不到/);
  assert.ok(!existsSync(upstreamPath(world)), "失败不得写入「最新=main」的假观测");
});


/** 按 name 取技能记录：skills[] 的顺序不是契约。 */
function skillOf(world: ReturnType<typeof createWorld>, name: string): Record<string, unknown> | undefined {
  return (readStatus(world).skills as Record<string, unknown>[]).find((entry) => entry.name === name);
}

function vendoredWorld(world: ReturnType<typeof createWorld>, hold?: Record<string, unknown>): Record<string, string> {
  writeConfig(world);
  const files = skillFiles("demo", {
    scope: "vendor",
    targets: ["codebuddy-global"],
    upstream: "demo",
    pinned: "v1.0.0",
  });
  writeRegistrySkill(world, "vendor/demo/demo", files);
  writeLock(world, {
    demo: {
      repo_url: world.upstream,
      version: "1.0.0",
      resolved_ref: "v1.0.0",
      resolved_commit: upstreamSha(world, "v1.0.0"),
      skill_subset: ["demo"],
      ...(hold === undefined ? {} : { hold }),
    },
  });
  deploySkill(globalDeployDir(world), "demo", files);
  writeState(world, "global", { demo: { rendered: files } });
  return files;
}

function observing(world: ReturnType<typeof createWorld>, latestRef: string): void {
  writeJson(upstreamPath(world), {
    schema_version: 1,
    packs: {
      demo: {
        checked_at: "2026-11-07T10:00:00.000Z",
        latest_ref: latestRef,
        latest_commit: "a".repeat(40),
        added: [],
        removed: [],
        changed_files: 1,
      },
    },
  });
}

test("status：resolved_ref 落后 latest_ref 时报 behind 并告警", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  vendoredWorld(world);
  observing(world, "v1.1.0");

  const result = world.run(["status"]);

  assert.equal(result.code, 0, result.stderr);
  const doc = readStatus(world);
  const skill = skillOf(world, "demo");
  assert.equal(skill?.status, "behind");
  assert.equal((doc.summary as Record<string, number>).behind, 1);
  assert.match(result.stderr, /落后/);
});

test("status：hold 存在时报 held，一行提示且不告警", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  vendoredWorld(world, { ref: "v1.0.0", since: "2026-11-07" });
  observing(world, "v1.1.0");

  const result = world.run(["status"]);

  assert.equal(result.code, 0, result.stderr);
  const doc = readStatus(world);
  assert.equal(skillOf(world, "demo")?.status, "held");
  assert.equal((doc.summary as Record<string, number>).held, 1);
  assert.match(result.stdout, /held at v1\.0\.0（上游已有 v1\.1\.0）/);
  assert.doesNotMatch(result.stderr, /落后/);
});

test("status：既 drift 又 behind 时是 diverged", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  vendoredWorld(world);
  writeFileSync(join(globalDeployDir(world), "demo", "SKILL.md"), "---\nname: demo\ndescription: 演示技能\n---\n\n改过。\n");
  observing(world, "v1.1.0");

  assert.equal(world.run(["status"]).code, 0);
  const doc = readStatus(world);
  assert.equal(skillOf(world, "demo")?.status, "diverged");
  assert.equal((doc.summary as Record<string, number>).diverged, 1);
});

test("status：没有观测时不产生 behind / diverged；没有 hold 也就不产生 held", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  vendoredWorld(world);

  assert.equal(world.run(["status"]).code, 0);
  const doc = readStatus(world);
  assert.equal(skillOf(world, "demo")?.status, "clean");
  const summary = doc.summary as Record<string, number>;
  assert.equal(summary.behind, 0);
  assert.equal(summary.held, 0);
  assert.equal(summary.diverged, 0);
});

test("status：fork 基线落后上游报 baseline-behind，只提示不阻断", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world, { active_forks: { forkdemo: "mine" } });
  const forkFiles = skillFiles("forkdemo", {
    scope: "fork",
    targets: ["codebuddy-global"],
    upstream: "demo",
    derived_from: { pack: "demo", commit: "b".repeat(40), ref: "v1.0.0" },
  });
  writeRegistrySkill(world, "forks/forkdemo@mine", forkFiles);
  deploySkill(globalDeployDir(world), "forkdemo", forkFiles);
  writeState(world, "global", { forkdemo: { rendered: forkFiles } });
  writeLock(world, { demo: { repo_url: world.upstream, resolved_ref: "v1.0.0", resolved_commit: "b".repeat(40), skill_subset: ["demo"] } });
  writeJson(upstreamPath(world), {
    schema_version: 1,
    packs: {
      demo: {
        checked_at: "2026-11-07T10:00:00.000Z",
        latest_ref: "v1.1.0",
        latest_commit: "c".repeat(40),
        added: [],
        removed: [],
        changed_files: 1,
      },
    },
  });

  const result = world.run(["status"]);

  assert.equal(result.code, 0, result.stderr);
  const doc = readStatus(world);
  assert.equal(skillOf(world, "forkdemo")?.status, "baseline-behind");
  assert.equal((doc.summary as Record<string, number>)["baseline-behind"], 1);
});
