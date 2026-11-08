import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  commitRegistry,
  readUpstream,
  writeConfig,
  writeLock,
  writeRegistrySkill,
} from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";

const V1 = "---\nname: demo\ndescription: 演示技能\n---\n\n第一版。\n";
const V2 = "---\nname: demo\ndescription: 演示技能\n---\n\n第二版。\n";

function git(cwd: string, args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error("git " + args.join(" ") + " 失败：" + result.stderr);
}

/** 中心仓钉在 v1.0.0，vendor 里放第一版。 */
function pinnedWorld(world: World): void {
  writeConfig(world);
  writeLock(world, {
    demo: {
      repo_url: world.upstream,
      version: "1.0.0",
      resolved_ref: "v1.0.0",
      skill_subset: ["demo"],
    },
  });
  writeRegistrySkill(world, "vendor/demo/demo", { "SKILL.md": V1 });
  commitRegistry(world, "chore: pin demo v1.0.0");
}

/** check 写入的 demo 观测；缺了说明 check 根本没跑成。 */
function packOf(world: World): Record<string, unknown> {
  const packs = readUpstream(world).packs as Record<string, Record<string, unknown>>;
  const pack = packs.demo;
  assert.ok(pack !== undefined, "check 应写入 demo 的观测");
  return pack;
}

/** 把上游技能从 skills/<name> 挪到 skills/<分类>/<name>，内容改成第二版并打 v1.1.0。 */
function categorizeUpstream(world: World, name: string, category: string): void {
  const from = join(world.upstream, "skills", name);
  const to = join(world.upstream, "skills", category, name);
  mkdirSync(join(world.upstream, "skills", category), { recursive: true });
  renameSync(from, to);
  writeFileSync(join(to, "SKILL.md"), V2);
  git(world.upstream, ["add", "-A"]);
  git(world.upstream, ["commit", "-q", "-m", "refactor: 技能按分类分层"]);
  git(world.upstream, ["tag", "-f", "v1.1.0"]);
}

test("上游按分类分层时 check 不再把技能认成已删除", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world);
  categorizeUpstream(world, "demo", "engineering");

  const result = world.run(["check"]);
  assert.equal(result.code, 0, result.stderr);
  const pack = packOf(world);

  assert.equal(pack.latest_ref, "v1.1.0");
  assert.deepEqual(pack.removed, [], "分类布局里的技能不能被算成上游已删除");
  assert.deepEqual(pack.added, []);
  assert.equal(pack.changed_files, 1, "只该有 SKILL.md 一处上游变更");
});

test("上游按分类分层时 upgrade 能按名字找到目录并替换 vendor", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world);
  categorizeUpstream(world, "demo", "engineering");

  const result = world.run(["upgrade", "demo", "--to", "v1.1.0"]);
  assert.equal(result.code, 0, result.stderr);

  const vendor = readFileSync(join(world.registry, "vendor", "demo", "demo", "SKILL.md"), "utf8");
  assert.match(vendor, /第二版/, "vendor 应换成分类目录里的那份内容");
  assert.match(readFileSync(join(world.registry, "lock.json"), "utf8"), /"resolved_ref": "v1.1.0"/);
});

test("混合布局：顶层技能与分类目录里的技能都要收", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world);

  const extra = join(world.upstream, "skills", "misc", "extra");
  mkdirSync(extra, { recursive: true });
  writeFileSync(join(extra, "SKILL.md"), "---\nname: extra\ndescription: 附加技能\n---\n\n正文。\n");
  git(world.upstream, ["add", "-A"]);
  git(world.upstream, ["commit", "-q", "-m", "feat: 新增分类下的技能"]);
  git(world.upstream, ["tag", "-f", "v1.1.0"]);

  const result = world.run(["check"]);
  assert.equal(result.code, 0, result.stderr);
  const pack = packOf(world);

  assert.deepEqual(pack.added, ["extra"], "分类下的新技能应被认出来");
  assert.deepEqual(pack.removed, [], "顶层 demo 仍在，不该被判删除");
});

test("同名技能同时出现在顶层与分类目录时，浅层那份生效且不重复", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world);

  // 顶层那份退回第一版（与 vendor 一致），分类目录里塞一份内容不同的同名项。
  // 若扫描误取了深层那份，changed_files 会变成 1，断言就抓得到。
  writeFileSync(join(world.upstream, "skills", "demo", "SKILL.md"), V1);
  const duplicate = join(world.upstream, "skills", "misc", "demo");
  mkdirSync(duplicate, { recursive: true });
  writeFileSync(join(duplicate, "SKILL.md"), "---\nname: demo\ndescription: 重复项\n---\n\n不该被选中。\n");
  git(world.upstream, ["add", "-A"]);
  git(world.upstream, ["commit", "-q", "-m", "chore: 制造同名项"]);
  git(world.upstream, ["tag", "v1.2.0"]);

  const result = world.run(["check"]);
  assert.equal(result.code, 0, result.stderr);
  const pack = packOf(world);

  assert.deepEqual(pack.added, [], "同名项不产生一条新技能");
  assert.deepEqual(pack.removed, []);
  assert.equal(pack.changed_files, 0, "浅层那份没变，就不该报上游变更");
});

test("来源没有提交号时 lock 写 null，下一次 upgrade 不会被误判成 noop", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pinnedWorld(world);

  // 先把中心仓推到 v1.1.0，再制造一份摊平的 v1.0.0 取件缓存（没有 .git，拿不到提交号）。
  const upFirst = world.run(["upgrade", "demo", "--to", "v1.1.0"]);
  assert.equal(upFirst.code, 0, upFirst.stderr);
  const flat = join(world.home, ".codebuddy", ".skills-cache", "demo", "v1.0.0", "skills", "demo");
  mkdirSync(flat, { recursive: true });
  writeFileSync(join(flat, "SKILL.md"), V1);

  const down = world.run(["upgrade", "demo", "--to", "v1.0.0"]);
  assert.equal(down.code, 0, down.stderr);

  const lock = JSON.parse(readFileSync(join(world.registry, "lock.json"), "utf8")) as {
    packs: Record<string, Record<string, unknown>>;
  };
  assert.equal(lock.packs.demo?.resolved_ref, "v1.0.0");
  assert.equal(lock.packs.demo?.resolved_commit, null, "拿不到提交号就写 null，不能留着 v1.1.0 的");

  const up = world.run(["upgrade", "demo", "--to", "v1.1.0"]);
  assert.equal(up.code, 0, up.stderr);
  assert.doesNotMatch(up.stdout + up.stderr, /无需升级/, "回滚之后升回来不能被当成 noop");
  assert.match(readFileSync(join(world.registry, "vendor", "demo", "demo", "SKILL.md"), "utf8"), /第二版/);
});

