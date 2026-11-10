import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  globalDeployDir,
  projectDeployDir,
  readStatus,
  skillFiles,
  writeConfig,
  writeJson,
  writeProjectManifest,
  writeRegistrySkill,
} from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";

const COMMIT = "a".repeat(40);

function git(world: World, args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: world.registry,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return (result.stdout ?? "").trim();
}

function vendorDemo(world: World): void {
  writeRegistrySkill(
    world,
    "vendor/acme/demo",
    skillFiles("demo", {
      scope: "vendor",
      targets: ["codebuddy-global"],
      upstream: "github.com/acme/skills",
      pinned: "v1.0.0",
    }),
  );
  writeJson(join(world.registry, "lock.json"), {
    schema_version: 1,
    packs: {
      acme: {
        repo_url: "https://github.com/acme/skills",
        host: "github.com",
        package_type: "git",
        version: "1.0.0",
        resolved_ref: "v1.0.0",
        resolved_commit: COMMIT,
        skill_subset: ["demo"],
      },
    },
  });
  git(world, ["add", "-A"]);
  git(world, ["commit", "-q", "-m", "feat: vendor demo"]);
}

/** 一个已把 demo 以 mode: project 投进项目站点的世界。 */
function projectWorld(): World {
  const world = createWorld();
  writeConfig(world);
  vendorDemo(world);
  writeProjectManifest(world, {
    project: "mine",
    requires: [{ name: "demo", mode: "project" }],
    declined: [],
  });
  const synced = world.run(["sync"], { cwd: world.project });
  assert.equal(synced.code, 0, synced.stderr);
  return world;
}

function deployedSkill(world: World): string {
  return join(projectDeployDir(world), "demo", "SKILL.md");
}

function editDeployed(world: World, body: string): void {
  writeFileSync(deployedSkill(world), `---\nname: demo\ndescription: demo 测试技能\n---\n\n${body}`);
}

function overridePath(world: World): string {
  return join(world.registry, "overrides", "demo", "override.json");
}

test("collect --to override：把项目里的文本改动收成覆盖层，sync 后保留", (t) => {
  const world = projectWorld();
  t.after(() => world.dispose());

  editDeployed(world, "正文（改）。\n");
  const dry = world.run(["collect", "demo", "--to", "override", "--reason", "收尾走个人规范版", "--dry-run", "--project"], { cwd: world.project });
  assert.equal(dry.code, 0, dry.stderr);
  assert.match(dry.stdout, /可收成覆盖层/);
  assert.equal(existsSync(overridePath(world)), false, "--dry-run 不写盘");

  const result = world.run(["collect", "demo", "--to", "override", "--reason", "收尾走个人规范版", "--project"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /收成覆盖层/);

  const record = JSON.parse(readFileSync(overridePath(world), "utf8")) as {
    for: string;
    reason: string;
    only_on: string[];
    edits: { file: string; find: string; replace: string }[];
  };
  assert.equal(record.for, "vendor/acme/demo");
  assert.equal(record.reason, "收尾走个人规范版");
  assert.deepEqual(record.only_on, ["project:mine"], "缺省只作用于收编时的站点");
  assert.equal(record.edits.length, 1);
  assert.equal(record.edits[0]?.file, "SKILL.md");
  assert.match(record.edits[0]?.find ?? "", /正文。/);
  assert.match(record.edits[0]?.replace ?? "", /正文（改）。/);
  assert.equal(git(world, ["log", "-1", "--pretty=%s"]), "collect: demo (override)");

  assert.equal(world.run(["status"], { cwd: world.project }).code, 0);
  const skills = readStatus(world, "project").skills as { name: string; site: string; status: string }[];
  assert.equal(skills.find((skill) => skill.name === "demo" && skill.site === "mine")?.status, "overridden");

  const synced = world.run(["sync"], { cwd: world.project });
  assert.equal(synced.code, 0, synced.stderr);
  assert.match(readFileSync(deployedSkill(world), "utf8"), /正文（改）。/);
});

test("collect --to override：部署副本是 CRLF 也能收编，sync 不改写它的换行", (t) => {
  const world = projectWorld();
  t.after(() => world.dispose());

  const path = deployedSkill(world);
  const crlf = `${readFileSync(path, "utf8").replace(/\r?\n/g, "\r\n")}正文（改）。\r\n`;
  writeFileSync(path, crlf);

  const result = world.run(["collect", "demo", "--to", "override", "--reason", "CRLF 环境收编", "--project"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);

  const record = JSON.parse(readFileSync(overridePath(world), "utf8")) as { edits: { find: string; replace: string }[] };
  assert.match(record.edits[0]?.replace ?? "", /正文（改）。/);

  const synced = world.run(["sync"], { cwd: world.project });
  assert.equal(synced.code, 0, synced.stderr);
  assert.equal(readFileSync(path, "utf8"), crlf, "回放与部署一致时 sync 不该改写字节");
});

test("collect --to override：新增文件表达不了，明确拒绝并指向 fork", (t) => {
  const world = projectWorld();
  t.after(() => world.dispose());

  editDeployed(world, "正文（改）。\n");
  mkdirSync(join(projectDeployDir(world), "demo", "assets"), { recursive: true });
  writeFileSync(join(projectDeployDir(world), "demo", "assets", "note.md"), "辅助文件\n");

  const result = world.run(["collect", "demo", "--to", "override", "--reason", "加了辅助文件", "--project"], { cwd: world.project });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /新增文件|多出文件/u);
  assert.match(result.stderr, /fork/u);
  assert.equal(existsSync(overridePath(world)), false);
  assert.equal(git(world, ["status", "--porcelain"]), "", "拒绝后不得留下改动");
});

test("collect --to override：整文件重写表达不了", (t) => {
  const world = projectWorld();
  t.after(() => world.dispose());

  editDeployed(world, "");
  writeFileSync(deployedSkill(world), "完全不同的正文。\n另一行。\n");

  const result = world.run(["collect", "demo", "--to", "override", "--reason", "整篇重写", "--project"], { cwd: world.project });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /整文件替换/u);
  assert.equal(existsSync(overridePath(world)), false);
});

test("已有覆盖层时要求 --replace", (t) => {
  const world = projectWorld();
  t.after(() => world.dispose());

  editDeployed(world, "正文（改一）。\n");
  assert.equal(world.run(["collect", "demo", "--to", "override", "--reason", "第一版", "--project"], { cwd: world.project }).code, 0);

  editDeployed(world, "正文（改二）。\n");
  const blocked = world.run(["collect", "demo", "--to", "override", "--reason", "第二版", "--project"], { cwd: world.project });
  assert.equal(blocked.code, 1);
  assert.match(blocked.stderr, /--replace/u);

  const replaced = world.run(["collect", "demo", "--to", "override", "--reason", "第二版", "--replace", "--project"], { cwd: world.project });
  assert.equal(replaced.code, 0, replaced.stderr);
  const record = JSON.parse(readFileSync(overridePath(world), "utf8")) as { reason: string; edits: { replace: string }[] };
  assert.equal(record.reason, "第二版");
  assert.match(record.edits[0]?.replace ?? "", /改二/u);
});

test("collect --to override：--all-sites 显式放宽到所有站点", (t) => {
  const world = projectWorld();
  t.after(() => world.dispose());

  editDeployed(world, "正文（改）。\n");
  const result = world.run(
    ["collect", "demo", "--to", "override", "--reason", "全站收编", "--all-sites", "--project"],
    { cwd: world.project },
  );
  assert.equal(result.code, 0, result.stderr);
  const record = JSON.parse(readFileSync(overridePath(world), "utf8")) as { only_on: string[] };
  assert.deepEqual(record.only_on, []);
  assert.match(result.stdout, /对所有站点生效/);
});

test("collect --to override：全局站点收编默认只写 codebuddy-global", (t) => {
  const world = projectWorld();
  t.after(() => world.dispose());

  writeFileSync(
    join(globalDeployDir(world), "demo", "SKILL.md"),
    "---\nname: demo\ndescription: demo 测试技能\n---\n\n全局正文（改）。\n",
  );

  const result = world.run(
    ["collect", "demo", "--to", "override", "--reason", "全局收编"],
    { cwd: world.project },
  );
  assert.equal(result.code, 0, result.stderr);
  const record = JSON.parse(readFileSync(overridePath(world), "utf8")) as { only_on: string[] };
  assert.deepEqual(record.only_on, ["codebuddy-global"]);
  assert.match(result.stdout, /codebuddy-global/);
});
test("覆盖层记下 based_on；上游改过别处时 status 提示基线已过期", (t) => {
  const world = projectWorld();
  t.after(() => world.dispose());

  editDeployed(world, "正文（改）。\n");
  const collected = world.run(["collect", "demo", "--to", "override", "--reason", "收尾走个人规范版", "--project"], { cwd: world.project });
  assert.equal(collected.code, 0, collected.stderr);

  const record = JSON.parse(readFileSync(overridePath(world), "utf8")) as {
    based_on: Record<string, string> | null;
  };
  assert.ok(record.based_on, "写入时记下源目录的逐文件哈希");
  assert.match(String(record.based_on?.["SKILL.md"]), /^sha256:[0-9a-f]{64}$/);

  // 上游改了锚点之外的一段：补丁照样能套用，但基线已经不是当前正文。
  const sourcePath = join(world.registry, "vendor", "acme", "demo", "SKILL.md");
  writeFileSync(sourcePath, `${readFileSync(sourcePath, "utf8")}上游追加的一段。\n`);
  git(world, ["add", "-A"]);
  git(world, ["commit", "-q", "-m", "feat: 上游追加"]);

  const status = world.run(["status"], { cwd: world.project });
  assert.equal(status.code, 0, status.stderr);
  assert.match(status.stderr, /覆盖层基线已过期（上游改过 SKILL\.md）/);
  assert.match(status.stderr, /collect --to override --replace/);
});
