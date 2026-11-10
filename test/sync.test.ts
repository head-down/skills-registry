import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deploySkill,
  gitOutput,
  globalDeployDir,
  globalMetaDir,
  hashMap,
  readStatus,
  skillFiles,
  writeConfig,
  writeJson,
  writeRegistrySkill,
  writeState,
} from "./helpers/fixtures.js";
import { createWorld, type World } from "./helpers/world.js";

function writeOverride(world: World, name: string, record: Record<string, unknown>): void {
  writeJson(join(world.registry, "overrides", name, "override.json"), {
    for: null,
    reason: null,
    only_on: [],
    ...record,
  });
}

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
      const child = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        out.push(`${child}/`);
        walk(dir, child);
        continue;
      }
      const stats = statSync(join(dir, child));
      out.push(`${child}|${stats.size}|${stats.mtimeMs}`);
    }
  }
}

function snapshotDirs(world: World): string[] {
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

test("sync --dry-run 分类四种差异，且不写任何字节", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/new-skill", skillFiles("new-skill"));
  writeRegistrySkill(world, "public/changed", skillFiles("changed", undefined, "新内容。\n"));
  writeRegistrySkill(world, "public/same", skillFiles("same"));
  writeRegistrySkill(world, "public/stale", skillFiles("stale", undefined, "含 /code-review 的正文。\n"));
  writeOverride(world, "stale", {
    edits: [{ file: "SKILL.md", find: "不存在的锚点", replace: "替换" }],
  });

  const changedOld = skillFiles("changed", undefined, "旧内容。\n");
  deploySkill(globalDeployDir(world), "changed", changedOld);
  deploySkill(globalDeployDir(world), "same", skillFiles("same"));
  writeState(world, "global", {
    changed: { rendered: changedOld },
    same: { rendered: skillFiles("same") },
  });

  const before = fingerprint(world.root);
  const result = world.run(["sync", "--dry-run"]);

  assert.equal(result.code, 1, "存在 blocked 时退出 1");
  assert.deepEqual(fingerprint(world.root), before, "dry-run 不得改动磁盘任何字节");
  assert.deepEqual(snapshotDirs(world), []);

  assert.match(result.stdout, /new-skill\s+missing/);
  assert.match(result.stdout, /changed\s+updated/);
  assert.match(result.stdout, /same\s+identical/);
  assert.match(result.stdout, /stale\s+blocked/);
  assert.match(result.stderr, /上游|覆盖层/);
});
test("sync 铺入新技能并如实记账，重复 sync 零写入", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const files = skillFiles("fresh");
  writeRegistrySkill(world, "public/fresh", files);

  const first = world.run(["sync"]);
  assert.equal(first.code, 0, first.stderr);

  const dir = join(globalDeployDir(world), "fresh");
  assert.equal(readFileSync(join(dir, "SKILL.md"), "utf8").replace(/\r\n/g, "\n"), files["SKILL.md"]);
  assert.equal(readFileSync(join(dir, "skill.json"), "utf8"), files["skill.json"]);

  const state = stateOf(world);
  const entry = (state.skills as Record<string, Record<string, unknown>>).fresh;
  assert.ok(entry, "state.json 应有 fresh 条目");
  assert.equal(entry.target, "codebuddy-global");
  assert.equal(entry.path, dir);
  assert.deepEqual(entry.origin, { type: "public" });
  assert.match(String(entry.resolved_commit), /^[0-9a-f]{7}$/);
  assert.deepEqual(entry.deployed_files, ["SKILL.md", "skill.json"]);
  assert.deepEqual(entry.source_sha256, hashMap(files));
  assert.deepEqual(entry.rendered_sha256, hashMap(files));
  assert.equal(entry.owner, null);
  assert.equal(entry.last_restore, null);
  assert.ok(!Number.isNaN(Date.parse(String(entry.deployed_at))));
  assert.equal(state.site, "global");
  assert.equal(state.schema_version, 1);
  assert.deepEqual(state.last_clean_sync, {
    at: entry.deployed_at,
    commit: entry.resolved_commit,
  });
  assert.deepEqual(snapshotDirs(world), [], "首次铺入没有可快照的旧版本");

  const statePath = join(globalMetaDir(world), "state.json");
  const before = readFileSync(statePath, "utf8");
  const second = world.run(["sync"]);
  assert.equal(second.code, 0, second.stderr);
  assert.match(second.stdout, /fresh\s+identical/);
  assert.equal(readFileSync(statePath, "utf8"), before, "内容一致时不写 state.json");
  assert.deepEqual(snapshotDirs(world), []);
});

test("内容变化时先留快照再换入，快照保留旧内容", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const dir = writeRegistrySkill(world, "public/fresh", skillFiles("fresh", undefined, "旧内容。\n"));
  assert.equal(world.run(["sync"]).code, 0);

  writeFileSync(join(dir, "SKILL.md"), `---\nname: fresh\ndescription: fresh 测试技能\n---\n\n新内容。\n`);
  const result = world.run(["sync"]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /fresh\s+updated/);

  const snapshots = snapshotDirs(world);
  assert.equal(snapshots.length, 1);
  const snapshotDir = join(globalMetaDir(world), "snapshots", snapshots[0] ?? "");
  assert.match(snapshots[0] ?? "", /^deploy-fresh-\d{8}T\d{6}Z$/);
  assert.match(readFileSync(join(snapshotDir, "SKILL.md"), "utf8").replace(/\r\n/g, "\n"), /旧内容/);

  const deployed = readFileSync(join(globalDeployDir(world), "fresh", "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
  assert.match(deployed, /新内容/);

  const entry = entryOf(world, "fresh");
  assert.deepEqual(entry.source_sha256, hashMap({
    "SKILL.md": readFileSync(join(dir, "SKILL.md"), "utf8"),
    "skill.json": readFileSync(join(dir, "skill.json"), "utf8"),
  }));
});

test("覆盖层失配：不投射、不删除，保留上一个已部署版本", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const dir = writeRegistrySkill(
    world,
    "vendor/pack/guarded",
    skillFiles("guarded", { scope: "vendor", targets: ["codebuddy-global"] }, "收尾用 /code-review 检查。\n"),
  );
  writeOverride(world, "guarded", {
    edits: [{ file: "SKILL.md", find: "/code-review", replace: "/my-code-review" }],
  });

  assert.equal(world.run(["sync"]).code, 0);
  const deployedPath = join(globalDeployDir(world), "guarded", "SKILL.md");
  const deployedRendered = readFileSync(deployedPath, "utf8").replace(/\r\n/g, "\n");
  assert.match(deployedRendered, /\/my-code-review/);

  const stateBefore = readFileSync(join(globalMetaDir(world), "state.json"), "utf8");
  writeFileSync(join(dir, "SKILL.md"), "---\nname: guarded\ndescription: guarded 测试技能\n---\n\n上游重写了这一段，锚点不在了。\n");

  const result = world.run(["sync"]);
  assert.equal(result.code, 1, "覆盖层失配必须非零退出");
  assert.match(result.stdout, /guarded\s+blocked/);
  assert.match(result.stdout + result.stderr, /覆盖层失配/);
  assert.equal(readFileSync(deployedPath, "utf8").replace(/\r\n/g, "\n"), deployedRendered, "失配时部署内容不得改动");
  assert.equal(readFileSync(join(globalMetaDir(world), "state.json"), "utf8"), stateBefore, "失配时不写 state");
  assert.deepEqual(snapshotDirs(world), []);
});

test("只读 scope 的本地改动默认拒绝，--force 才丢弃并先留快照", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/pinned", skillFiles("pinned", undefined, "上游正文。\n"));
  assert.equal(world.run(["sync"]).code, 0);

  const deployedPath = join(globalDeployDir(world), "pinned", "SKILL.md");
  writeFileSync(deployedPath, "---\nname: pinned\ndescription: 本地手改\n---\n\n本机补丁。\n");

  const refused = world.run(["sync"]);
  assert.equal(refused.code, 1);
  assert.match(refused.stdout, /pinned\s+blocked/);
  assert.match(refused.stdout + refused.stderr, /--force/);
  assert.match(readFileSync(deployedPath, "utf8"), /本机补丁/);

  const forced = world.run(["sync", "--force"]);
  assert.equal(forced.code, 0, forced.stderr);
  assert.match(forced.stdout, /pinned\s+updated/);
  assert.doesNotMatch(readFileSync(deployedPath, "utf8"), /本机补丁/, "强制覆盖后应回到中心仓内容");

  const snapshots = snapshotDirs(world);
  assert.equal(snapshots.length, 1, "覆盖前必须留快照");
  assert.match(
    readFileSync(join(globalMetaDir(world), "snapshots", snapshots[0] ?? "", "SKILL.md"), "utf8"),
    /本机补丁/,
  );
});

test("目标位置是符号链接时拒绝且不跟随，其它技能照常", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/linked", skillFiles("linked"));
  writeRegistrySkill(world, "public/fresh", skillFiles("fresh"));

  const elsewhere = join(world.root, "elsewhere");
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(join(elsewhere, "SKILL.md"), "外部内容。\n");
  const link = join(globalDeployDir(world), "linked");
  mkdirSync(globalDeployDir(world), { recursive: true });
  try {
    symlinkSync(elsewhere, link, process.platform === "win32" ? "junction" : "dir");
  } catch {
    t.skip("当前环境不允许创建符号链接");
    return;
  }

  const result = world.run(["sync"]);
  assert.equal(result.code, 1);
  assert.match(result.stdout, /linked\s+blocked/);
  assert.match(result.stdout + result.stderr, /目标不是真实目录/);
  assert.ok(lstatSync(link).isSymbolicLink(), "符号链接不得被删除或替换");
  assert.equal(readFileSync(join(elsewhere, "SKILL.md"), "utf8"), "外部内容。\n", "不得跟随链接写入");
  assert.ok(existsSync(join(globalDeployDir(world), "fresh", "SKILL.md")), "其它技能仍应完成");
});


test("单个技能失败不中断其它技能：退出 1、点名失败者、其余照常铺入", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "public/beta", skillFiles("beta", undefined, "第一版。\n"));
  assert.equal(world.run(["sync"]).code, 0);
  const betaDeployed = join(globalDeployDir(world), "beta", "SKILL.md");
  const betaBefore = readFileSync(betaDeployed, "utf8");

  writeRegistrySkill(world, "public/alpha", skillFiles("alpha"));
  writeRegistrySkill(world, "public/beta", skillFiles("beta", undefined, "第二版。\n"));
  // 让 beta 的快照步骤必然失败：snapshots 位置被一个文件占住。
  writeFileSync(join(globalMetaDir(world), "snapshots"), "不是目录\n");

  const result = world.run(["sync"]);
  assert.equal(result.code, 1);
  assert.match(result.stdout, /beta\s+failed/, "失败在汇总里点名");
  assert.match(result.stdout, /汇总：.*失败 1/);
  assert.match(result.stderr, /beta\s+failed/);

  assert.equal(readFileSync(betaDeployed, "utf8"), betaBefore, "失败者保留上一个已部署版本");
  assert.ok(existsSync(join(globalDeployDir(world), "alpha", "SKILL.md")), "其它技能仍应完成");

  const entry = entryOf(world, "beta");
  assert.deepEqual(entry.source_sha256, hashMap(skillFiles("beta", undefined, "第一版。\n")), "失败者不更新记录");
});

test("每个（站点, 技能）只保留最近三份快照", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const dir = writeRegistrySkill(world, "public/fresh", skillFiles("fresh", undefined, "第一版。\n"));
  assert.equal(world.run(["sync"]).code, 0);
  for (const body of ["第二版。\n", "第三版。\n", "第四版。\n", "第五版。\n"]) {
    writeFileSync(join(dir, "SKILL.md"), "---\nname: fresh\ndescription: fresh 测试技能\n---\n\n" + body);
    assert.equal(world.run(["sync"]).code, 0);
  }

  const snapshots = snapshotDirs(world);
  assert.equal(snapshots.length, 3);
  for (const snapshot of snapshots) {
    const body = readFileSync(join(globalMetaDir(world), "snapshots", snapshot, "SKILL.md"), "utf8");
    assert.doesNotMatch(body, /第一版/, "最旧的快照应被回收：" + snapshot);
  }
});

test("state 记双哈希与 origin：覆盖层与 fork 可区分", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world, { active_forks: { tdd: "home" } });

  const source = skillFiles(
    "implement",
    { scope: "vendor", targets: ["codebuddy-global"], upstream: "matt-pocock", pinned: "v1.3.2" },
    "收尾用 /code-review 检查。\n",
  );
  writeRegistrySkill(world, "vendor/matt-pocock/implement", source);
  writeOverride(world, "implement", {
    for: "vendor/matt-pocock/implement",
    edits: [{ file: "SKILL.md", find: "/code-review", replace: "/my-code-review" }],
  });
  writeRegistrySkill(world, "forks/tdd@home", skillFiles("tdd"));

  const result = world.run(["sync"]);
  assert.equal(result.code, 0, result.stderr);

  const implement = entryOf(world, "implement");
  assert.deepEqual(implement.origin, {
    type: "override",
    override: "overrides/implement/override.json",
  });
  assert.equal(implement.owner, "matt-pocock/implement");
  assert.notDeepEqual(implement.source_sha256, implement.rendered_sha256, "双哈希必须不同");
  assert.deepEqual(implement.rendered_sha256, hashMap({
    ...source,
    "SKILL.md": (source["SKILL.md"] ?? "").replace("/code-review", "/my-code-review"),
  }));
  assert.match(
    readFileSync(join(globalDeployDir(world), "implement", "SKILL.md"), "utf8"),
    /\/my-code-review/,
  );

  const tdd = entryOf(world, "tdd");
  assert.deepEqual(tdd.origin, { type: "fork" });
});

test("--json 时 stdout 只有同步结果对象", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeRegistrySkill(world, "public/fresh", skillFiles("fresh"));

  const preview = world.run(["sync", "--dry-run", "--json"]);
  assert.equal(preview.code, 0, preview.stderr);
  const previewDoc = JSON.parse(preview.stdout) as Record<string, unknown>;
  assert.equal(previewDoc.dry_run, true);
  assert.equal(previewDoc.ok, true);
  assert.equal(previewDoc.site, "global");
  assert.equal((previewDoc.skills as { kind: string; written: boolean }[])[0]?.kind, "missing");
  assert.equal((previewDoc.skills as { kind: string; written: boolean }[])[0]?.written, false);
  assert.doesNotMatch(preview.stdout, /汇总/);

  const real = world.run(["sync", "--json"]);
  assert.equal(real.code, 0, real.stderr);
  const doc = JSON.parse(real.stdout) as Record<string, unknown>;
  assert.equal(doc.dry_run, false);
  assert.equal((doc.summary as Record<string, number>).missing, 1);
  assert.equal((doc.skills as { written: boolean }[])[0]?.written, true);
  assert.doesNotMatch(real.stdout, /汇总/);
});

test("上游检查抛错时只提示并继续，不阻断投射", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeRegistrySkill(world, "public/fresh", skillFiles("fresh"));

  const result = world.run(["sync"], { env: world.env({ SKILLS_UPSTREAM_PROBE: "throw" }) });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /上游检查跳过（网络失败），按当前钉的版本继续/);
  assert.ok(existsSync(join(globalDeployDir(world), "fresh", "SKILL.md")));
});

test("目标被删后下次 sync 补回，且没有旧内容可快照", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeRegistrySkill(world, "public/fresh", skillFiles("fresh"));
  assert.equal(world.run(["sync"]).code, 0);

  rmSync(join(globalDeployDir(world), "fresh"), { recursive: true, force: true });

  const result = world.run(["sync"]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /fresh\s+missing/);
  assert.ok(existsSync(join(globalDeployDir(world), "fresh", "SKILL.md")));
  assert.deepEqual(snapshotDirs(world), []);
});


test("覆盖层指向 fork 是配置错误：整轮拒绝，不采用任何一方内容", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world, { active_forks: { tdd: "home" } });

  writeRegistrySkill(world, "forks/tdd@home", skillFiles("tdd", undefined, "自有变体。\n"));
  writeOverride(world, "tdd", { edits: [{ file: "SKILL.md", find: "自有", replace: "覆盖" }] });

  const result = world.run(["sync"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /覆盖层与 fork 只能存在一种/);
  assert.equal(existsSync(join(globalDeployDir(world), "tdd")), false, "冲突时不投射任何一方");
  assert.equal(existsSync(join(globalMetaDir(world), "state.json")), false, "配置错误不写 state");
});

test("blocked 与其它技能同轮：state 条目原样保留，不判 missing", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const guardedDir = writeRegistrySkill(
    world,
    "vendor/pack/guarded",
    skillFiles("guarded", { scope: "vendor", targets: ["codebuddy-global"] }, "收尾用 /code-review 检查。\n"),
  );
  writeOverride(world, "guarded", {
    edits: [{ file: "SKILL.md", find: "/code-review", replace: "/my-code-review" }],
  });
  assert.equal(world.run(["sync"]).code, 0);

  const entryBefore = JSON.stringify(entryOf(world, "guarded"));
  writeFileSync(join(guardedDir, "SKILL.md"), "---\nname: guarded\ndescription: guarded 测试技能\n---\n\n锚点被上游删掉了。\n");
  writeRegistrySkill(world, "public/fresh", skillFiles("fresh"));

  const result = world.run(["sync"]);
  assert.equal(result.code, 1);
  assert.ok(existsSync(join(globalDeployDir(world), "fresh", "SKILL.md")), "同轮的其它技能照常铺入");
  assert.equal(JSON.stringify(entryOf(world, "guarded")), entryBefore, "blocked 的 state 条目不得被改写或清除");

  assert.equal(world.run(["status"]).code, 0);
  const doc = readStatus(world);
  const guarded = (doc.skills as { name: string; status: string }[]).find((skill) => skill.name === "guarded");
  assert.equal(guarded?.status, "override-stale", "state 记录还在，status 不得判 missing/drifted");
});

test("换入失败时从快照放回既有部署，退出非零且内容完整", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const dir = writeRegistrySkill(world, "public/fresh", skillFiles("fresh", undefined, "旧内容。\n"));
  assert.equal(world.run(["sync"]).code, 0);

  writeFileSync(join(dir, "SKILL.md"), `---\nname: fresh\ndescription: fresh 测试技能\n---\n\n新内容。\n`);
  const result = world.run(["sync"], { env: world.env({ SKILLS_TEST_RENAME_FAIL: "EACCES" }) });

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, /换入/);

  // 既有部署已经在上一步被删掉：必须从快照原样放回，不能留下空目录。
  const deployed = join(globalDeployDir(world), "fresh");
  assert.match(readFileSync(join(deployed, "SKILL.md"), "utf8").replace(/\r\n/g, "\n"), /旧内容/);
  assert.ok(existsSync(join(deployed, "skill.json")), "整目录都要回来");
  const entry = entryOf(world, "fresh");
  assert.deepEqual(entry.rendered_sha256, hashMap(skillFiles("fresh", undefined, "旧内容。\n")));
});

test("换入遇跨盘（EXDEV）退回复制目录，部署照常成功", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const dir = writeRegistrySkill(world, "public/fresh", skillFiles("fresh", undefined, "旧内容。\n"));
  assert.equal(world.run(["sync"]).code, 0);
  writeFileSync(join(dir, "SKILL.md"), `---\nname: fresh\ndescription: fresh 测试技能\n---\n\n新内容。\n`);

  const result = world.run(["sync"], { env: world.env({ SKILLS_TEST_RENAME_FAIL: "EXDEV" }) });

  assert.equal(result.code, 0, result.stderr);
  const text = readFileSync(join(globalDeployDir(world), "fresh", "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
  assert.match(text, /新内容/);
});

test("首次部署换入失败：退出 1、站点不留半成品、tmp 清理干净", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeRegistrySkill(world, "public/fresh", skillFiles("fresh"));

  const result = world.run(["sync"], { env: world.env({ SKILLS_TEST_RENAME_FAIL: "EACCES" }) });

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, /本次没有既有部署，站点保持为空/);
  assert.ok(!existsSync(join(globalDeployDir(world), "fresh")), "不得留下空目录或半成品");
  const tmpDir = join(globalMetaDir(world), "tmp");
  assert.deepEqual(existsSync(tmpDir) ? readdirSync(tmpDir) : [], [], "临时目录必须清理");
});
test("上游有更新时只提示跑 upgrade，sync 不自行升级", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeRegistrySkill(world, "public/fresh", skillFiles("fresh"));

  const before = gitOutput(world.registry, ["rev-parse", "HEAD"]).trim();
  const result = world.run(["sync"], { env: world.env({ SKILLS_UPSTREAM_PROBE: "stale" }) });

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /上游 demo 有更新：v1\.0\.0 → v1\.1\.0/);
  assert.match(result.stderr, /升级请跑 skills-registry upgrade demo/);
  // 探针只观测：中心仓不该多出一个升级提交。
  assert.equal(gitOutput(world.registry, ["rev-parse", "HEAD"]).trim(), before);
  assert.ok(existsSync(join(globalDeployDir(world), "fresh", "SKILL.md")));
});
