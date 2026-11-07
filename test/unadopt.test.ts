import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deploySkill,
  globalDeployDir,
  globalMetaDir,
  projectDeployDir,
  projectMetaDir,
  writeConfig,
  writeJson,
  writeProjectManifest,
  writeRegistrySkill,
  writeState,
} from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";

const ORIGINAL = "---\nname: alpha\ndescription: 项目原版\n---\n\n项目原版正文。\n";
const SNAPSHOT_DIR = "adopt-alpha-20261101T000000Z";

interface SetupOptions {
  vendor?: boolean;
  snapshot?: boolean;
  lock?: Record<string, unknown>;
  /** 原样写入 lock.json 的文本，用来制造坏文件。 */
  lockRaw?: string;
  adoptedFrom?: string;
}

function git(world: World, args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: world.registry,
    encoding: "utf8",
  });
  return (result.stdout ?? "").trim();
}

function commitRegistry(world: World, message: string): void {
  git(world, ["add", "-A"]);
  git(world, ["commit", "-q", "-m", message]);
}

function registryStatus(world: World): string {
  return git(world, ["status", "--porcelain"]);
}

function lastSubject(world: World): string {
  return git(world, ["log", "-1", "--pretty=%s"]);
}

function commitCount(world: World): number {
  return Number(git(world, ["rev-list", "--count", "HEAD"]));
}

function stateSkills(world: World, site: "global" | "project"): Record<string, unknown> {
  const dir = site === "global" ? globalMetaDir(world) : projectMetaDir(world);
  const raw = JSON.parse(readFileSync(join(dir, "state.json"), "utf8")) as Record<string, unknown>;
  return raw.skills as Record<string, unknown>;
}

function requiresOf(world: World): Array<Record<string, unknown>> {
  const manifest = JSON.parse(readFileSync(join(world.project, ".skills.json"), "utf8")) as Record<string, unknown>;
  return manifest.requires as Array<Record<string, unknown>>;
}

function lockOf(world: World): Record<string, unknown> {
  return JSON.parse(readFileSync(join(world.registry, "lock.json"), "utf8")) as Record<string, unknown>;
}

/** 把一个「已采纳」的技能摆到位：中心仓目录 + 项目声明 + 可选快照。 */
function setupAdopted(world: World, options: SetupOptions = {}): string {
  writeConfig(world);
  const relative = options.vendor ? "vendor/matt-pocock/alpha" : "public/alpha";
  const meta: Record<string, unknown> = {
    scope: options.vendor ? "vendor" : "public",
    targets: ["codebuddy-global"],
    adopted: { from: options.adoptedFrom ?? "mine", at: "2026-11-01" },
  };
  if (options.vendor) {
    meta.upstream = "github.com/mattpocock/skills";
    meta.pinned = "v1.3.2";
  }
  writeRegistrySkill(world, relative, {
    "SKILL.md": "---\nname: alpha\ndescription: 采纳来的技能\n---\n\n中心仓正文。\n",
    "skill.json": JSON.stringify(meta, null, 2) + "\n",
  });

  writeProjectManifest(world, {
    project: "mine",
    registry: world.registry,
    requires: [
      { name: "alpha", mode: "global" },
      { name: "beta", mode: "global" },
    ],
  });

  if (options.snapshot !== false) {
    const dir = join(projectMetaDir(world), "snapshots", SNAPSHOT_DIR);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), ORIGINAL);
  }

  if (options.vendor) {
    if (options.lockRaw !== undefined) {
      writeFileSync(join(world.registry, "lock.json"), options.lockRaw);
    } else {
      writeJson(join(world.registry, "lock.json"), options.lock ?? {
        schema_version: 1,
        packs: {
          "matt-pocock": {
            repo_url: "https://github.com/mattpocock/skills",
            resolved_ref: "v1.3.2",
            skill_subset: ["alpha", "gamma"],
          },
        },
      });
    }
  }

  commitRegistry(world, "feat: 采纳 alpha");
  return relative;
}

/** 全局与项目两个站点都记账且都有部署副本，另有不受影响的 beta。 */
function deployAlphaAndBeta(world: World): void {
  const files = { "SKILL.md": "---\nname: alpha\ndescription: 部署版\n---\n\n部署正文。\n" };
  const beta = { "SKILL.md": "---\nname: beta\ndescription: 另一个技能\n---\n\nbeta 正文。\n" };
  deploySkill(globalDeployDir(world), "alpha", files);
  deploySkill(globalDeployDir(world), "beta", beta);
  deploySkill(projectDeployDir(world), "alpha", files);
  writeState(world, "global", { alpha: { rendered: files }, beta: { rendered: beta } });
  writeState(world, "project", { alpha: { rendered: files } });
}

test("unadopt 四步终态：项目副本还原、requires 摘掉、部署与 state 清理、registry 删除、一个 commit", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  setupAdopted(world);
  deployAlphaAndBeta(world);
  const before = commitCount(world);

  const result = world.run(["unadopt", "alpha", "--yes"], { cwd: world.project });

  assert.equal(result.code, 0, result.stderr);
  assert.equal(readFileSync(join(world.project, "alpha", "SKILL.md"), "utf8"), ORIGINAL, "项目副本应从快照还原");
  assert.deepEqual(requiresOf(world), [{ name: "beta", mode: "global" }]);

  assert.ok(!existsSync(join(globalDeployDir(world), "alpha")), "全局部署副本应删除");
  assert.ok(!existsSync(join(projectDeployDir(world), "alpha")), "项目部署副本应删除");
  assert.deepEqual(Object.keys(stateSkills(world, "global")), ["beta"]);
  assert.deepEqual(Object.keys(stateSkills(world, "project")), []);
  assert.ok(existsSync(join(globalDeployDir(world), "beta")), "其它技能的部署不得受牵连");

  assert.ok(!existsSync(join(world.registry, "public", "alpha")), "中心仓目录应删除");
  assert.equal(lastSubject(world), "unadopt: alpha");
  assert.equal(commitCount(world), before + 1, "撤销只产生一个 commit");
  assert.equal(registryStatus(world), "", "撤销后工作区必须干净");
  assert.match(git(world, ["log", "-1", "--pretty=%B"]), /mine/);
});

test("第③步失败后重跑幂等：不二次破坏、不覆盖已还原的副本、仍只有一个 commit", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  setupAdopted(world, { vendor: true, lockRaw: "{ 这不是 JSON\n" });
  deployAlphaAndBeta(world);
  const before = commitCount(world);

  const failed = world.run(["unadopt", "alpha", "--yes"], { cwd: world.project });

  assert.equal(failed.code, 1);
  assert.ok(existsSync(join(world.project, "alpha", "SKILL.md")), "第①步应先完成");
  assert.deepEqual(requiresOf(world), [{ name: "beta", mode: "global" }]);
  assert.ok(existsSync(join(globalDeployDir(world), "beta")));
  assert.deepEqual(Object.keys(stateSkills(world, "global")), ["beta"]);
  assert.ok(!existsSync(join(world.registry, "vendor", "matt-pocock", "alpha")), "第③步已删掉目录");
  assert.equal(lastSubject(world), "feat: 采纳 alpha", "失败时不得留下 unadopt 提交");
  assert.notEqual(registryStatus(world), "");

  // 人把 lock.json 的冲突改好，并确认不会把已还原的副本再覆盖一遍。
  writeJson(join(world.registry, "lock.json"), {
    schema_version: 1,
    packs: {
      "matt-pocock": {
        repo_url: "https://github.com/mattpocock/skills",
        resolved_ref: "v1.3.2",
        skill_subset: ["alpha", "gamma"],
      },
    },
  });
  writeFileSync(join(world.project, "alpha", "notes.md"), "还原后本地又加的东西。\n");

  const retried = world.run(["unadopt", "alpha", "--yes"], { cwd: world.project });

  assert.equal(retried.code, 0, retried.stderr);
  assert.equal(
    readFileSync(join(world.project, "alpha", "notes.md"), "utf8"),
    "还原后本地又加的东西。\n",
    "已存在的项目副本不得被快照覆盖",
  );
  const packs = lockOf(world).packs as Record<string, Record<string, unknown>>;
  assert.deepEqual(packs["matt-pocock"]?.skill_subset, ["gamma"]);
  assert.equal(lastSubject(world), "unadopt: alpha");
  assert.equal(commitCount(world), before + 1, "重跑不得出现第二个 commit");
  assert.equal(registryStatus(world), "");
});

test("没有 adopt 快照且未承认时拒绝，零写入", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  setupAdopted(world, { snapshot: false });
  deployAlphaAndBeta(world);
  const before = commitCount(world);

  const result = world.run(["unadopt", "alpha", "--yes"], { cwd: world.project });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /没有 adopt-alpha-/);
  assert.match(result.stderr, /快照（/);
  assert.match(result.stderr, /--no-restore/);
  assert.doesNotMatch(result.stderr, /内部错误/, "缺快照是用户可见的拒绝，不是内部错误");
  assert.ok(existsSync(join(world.registry, "public", "alpha")), "中心仓不得被删");
  assert.equal(requiresOf(world).length, 2);
  assert.ok(stateSkills(world, "global").alpha !== undefined, "state 不得被清");
  assert.ok(existsSync(join(globalDeployDir(world), "alpha")));
  assert.ok(!existsSync(join(world.project, "alpha")));
  assert.equal(commitCount(world), before);
  assert.equal(registryStatus(world), "");
});

test("--no-restore：跳过项目还原但仍摘 requires，registry 照删", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  setupAdopted(world, { snapshot: false });
  deployAlphaAndBeta(world);

  const result = world.run(["unadopt", "alpha", "--yes", "--no-restore"], { cwd: world.project });

  assert.equal(result.code, 0, result.stderr);
  assert.ok(!existsSync(join(world.project, "alpha")), "承认消失时不得重建副本");
  assert.deepEqual(requiresOf(world), [{ name: "beta", mode: "global" }]);
  assert.ok(!existsSync(join(world.registry, "public", "alpha")));
  assert.ok(!existsSync(join(globalDeployDir(world), "alpha")));
  assert.equal(lastSubject(world), "unadopt: alpha");
});

test("非 TTY 未带 --yes：打印计划后拒绝，零写入", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  setupAdopted(world);
  deployAlphaAndBeta(world);
  const before = commitCount(world);

  const result = world.run(["unadopt", "alpha"], { cwd: world.project });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /--yes/);
  assert.match(result.stdout, /项目副本/);
  assert.match(result.stdout, /unadopt: alpha/);
  assert.match(result.stdout, /public.alpha/);
  assert.ok(existsSync(join(world.registry, "public", "alpha")));
  assert.equal(requiresOf(world).length, 2);
  assert.ok(stateSkills(world, "global").alpha !== undefined);
  assert.ok(!existsSync(join(world.project, "alpha")));
  assert.equal(commitCount(world), before);
  assert.equal(registryStatus(world), "");
});

test("没有 adopted 记录的技能拒绝，指向 git rm 加 sync", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeRegistrySkill(world, "public/alpha", {
    "SKILL.md": "---\nname: alpha\ndescription: 自己写的\n---\n\n正文。\n",
    "skill.json": JSON.stringify({ scope: "public", targets: ["codebuddy-global"] }, null, 2) + "\n",
  });
  writeProjectManifest(world, { project: "mine", registry: world.registry, requires: [] });
  commitRegistry(world, "feat: 自有技能");

  const result = world.run(["unadopt", "alpha", "--yes"], { cwd: world.project });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /git rm/);
  assert.match(result.stderr, /sync/);
  assert.ok(existsSync(join(world.registry, "public", "alpha")));
  assert.equal(lastSubject(world), "feat: 自有技能");
});

test("vendor 条目删空后连 pack 一起删", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  setupAdopted(world, {
    vendor: true,
    lock: {
      schema_version: 1,
      packs: {
        "matt-pocock": {
          repo_url: "https://github.com/mattpocock/skills",
          resolved_ref: "v1.3.2",
          skill_subset: ["alpha"],
        },
      },
    },
  });

  const result = world.run(["unadopt", "alpha", "--yes"], { cwd: world.project });

  assert.equal(result.code, 0, result.stderr);
  assert.ok(!existsSync(join(world.registry, "vendor", "matt-pocock", "alpha")));
  assert.deepEqual(lockOf(world).packs, {});
  assert.equal(registryStatus(world), "");
});

test("cwd 不在项目内时拒绝，说明要在项目目录执行", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  setupAdopted(world);

  const result = world.run(["unadopt", "alpha", "--yes"], { cwd: world.registry });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /\.skills\.json/);
  assert.ok(existsSync(join(world.registry, "public", "alpha")));
});

test("adopted.from 与当前项目不一致时拒绝", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  setupAdopted(world, { adoptedFrom: "另一个项目" });

  const result = world.run(["unadopt", "alpha", "--yes"], { cwd: world.project });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /另一个项目/);
  assert.ok(existsSync(join(world.registry, "public", "alpha")));
});

test("重命名把文件移出技能目录后，重跑不被误判成自己的改动", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  setupAdopted(world);
  deployAlphaAndBeta(world);

  writeFileSync(join(world.registry, "public", "alpha", "notes.md"), "笔记。\n");
  commitRegistry(world, "feat: 笔记");
  mkdirSync(join(world.registry, "docs"), { recursive: true });
  git(world, ["mv", "public/alpha/notes.md", "docs/notes.md"]);

  const result = world.run(["unadopt", "alpha", "--yes"], { cwd: world.project });

  assert.equal(result.code, 1, "移出技能目录的重命名不属于这次撤销，必须拒绝");
  assert.match(result.stderr, /不干净/);
  assert.ok(existsSync(join(world.registry, "public", "alpha")), "中心仓不得被删");
  assert.equal(lastSubject(world), "feat: 笔记");
});
