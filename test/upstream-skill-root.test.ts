import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commitRegistry, writeConfig, writeLock, writeRegistrySkill } from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";

const V1 = "---\nname: demo\ndescription: 演示技能\n---\n\n第一版。\n";
const V2 = "---\nname: demo\ndescription: 演示技能\n---\n\n第二版。\n";

function git(cwd: string, args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error("git " + args.join(" ") + " 失败：" + result.stderr);
}

function pin(world: World, extra: Record<string, unknown> = {}): void {
  writeConfig(world);
  writeLock(world, {
    demo: {
      repo_url: world.upstream,
      version: "1.0.0",
      resolved_ref: "v1.0.0",
      skill_subset: ["demo"],
      ...extra,
    },
  });
  writeRegistrySkill(world, "vendor/demo/demo", { "SKILL.md": V1 });
  commitRegistry(world, "chore: pin demo");
}

/** 把上游技能搬到任意深度的自定义目录，内容改成第二版并打 v1.1.0。 */
function buryUpstream(world: World, relative: string): void {
  const from = join(world.upstream, "skills", "demo");
  const to = join(world.upstream, relative, "demo");
  mkdirSync(join(world.upstream, relative), { recursive: true });
  renameSync(from, to);
  writeFileSync(join(to, "SKILL.md"), V2);
  rmSync(join(world.upstream, "skills"), { recursive: true, force: true });
  git(world.upstream, ["add", "-A"]);
  git(world.upstream, ["commit", "-q", "-m", "refactor: 技能搬到自定义目录"]);
  git(world.upstream, ["tag", "-f", "v1.1.0"]);
}

test("技能埋在默认扫描深度之外时，失败并提示写 skill_root", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pin(world);
  buryUpstream(world, "deep/a/b/c/d");

  const result = world.run(["check"]);
  assert.notEqual(result.code, 0, "识别不出来就该退出 1，不能写假观测");
  assert.match(result.stderr, /skill_root/, "错误里必须给出人肉兜底的办法");
});

test("写了 skill_root 之后同一个包照常 check 与 upgrade", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pin(world);
  buryUpstream(world, "deep/a/b/c/d");

  pin(world, { skill_root: "deep/a/b/c/d" });
  const check = world.run(["check"]);
  assert.equal(check.code, 0, check.stderr);

  const packs = JSON.parse(readFileSync(join(world.home, ".codebuddy", ".skills", "upstream.json"), "utf8")) as {
    packs: Record<string, Record<string, unknown>>;
  };
  const observed = packs.packs.demo;
  assert.ok(observed !== undefined);
  assert.deepEqual(observed.removed, []);
  assert.equal(observed.changed_files, 1);

  const up = world.run(["upgrade", "demo", "--to", "v1.1.0"]);
  assert.equal(up.code, 0, up.stderr);
  assert.match(readFileSync(join(world.registry, "vendor", "demo", "demo", "SKILL.md"), "utf8"), /第二版/);
  assert.match(readFileSync(join(world.registry, "lock.json"), "utf8"), /"skill_root": "deep\/a\/b\/c\/d"/);
});

test("同名技能分处不同分类但深度相同时，不猜，报错要人指定根", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  pin(world);

  mkdirSync(join(world.upstream, "skills", "misc", "demo"), { recursive: true });
  writeFileSync(join(world.upstream, "skills", "misc", "demo", "SKILL.md"), "---\nname: demo\ndescription: 重复\n---\n\n另一份。\n");
  rmSync(join(world.upstream, "skills", "demo"), { recursive: true, force: true });
  git(world.upstream, ["add", "-A"]);
  git(world.upstream, ["commit", "-q", "-m", "chore: 同名挪到分类下"]);
  git(world.upstream, ["tag", "-f", "v1.1.0"]);

  const result = world.run(["check"]);
  assert.equal(result.code, 0, "只差一层时不该撞名：" + result.stderr);

  // 再制造一份同深度同名：skills/eng/demo 与 skills/misc/demo
  mkdirSync(join(world.upstream, "skills", "eng", "demo"), { recursive: true });
  writeFileSync(join(world.upstream, "skills", "eng", "demo", "SKILL.md"), "---\nname: demo\ndescription: 另一份\n---\n\n正文。\n");
  git(world.upstream, ["add", "-A"]);
  git(world.upstream, ["commit", "-q", "-m", "chore: 同深度同名"]);
  git(world.upstream, ["tag", "-f", "v1.2.0"]);

  const ambiguous = world.run(["check"]);
  assert.notEqual(ambiguous.code, 0, "同深度撞名必须失败，不能挑一份");
  assert.match(ambiguous.stderr, /skill_root/);
});
