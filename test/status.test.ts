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
  readStatus,
  skillFiles,
  writeAliases,
  writeConfig,
  writeJson,
  writeProjectManifest,
  writeRegistrySkill,
  writeState,
} from "./helpers/fixtures.js";
import { createWorld } from "./helpers/world.js";

const LIFECYCLE = [
  "clean",
  "drifted",
  "behind",
  "held",
  "diverged",
  "missing",
  "overridden",
  "override-stale",
  "broken-ref",
  "baseline-behind",
];

test("status 在空世界里落盘完整契约，退出 0", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const result = world.run(["status"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout.split("\n")[0] ?? "", /^skills [0-9a-f]{7} \(built .+\)$/);

  const statusPath = join(globalMetaDir(world), "status.json");
  assert.ok(existsSync(statusPath), "status.json 应落在全局站点元数据目录");

  const doc = readStatus(world);
  assert.equal(doc.schema_version, 1);
  assert.equal(doc.site, "global");
  assert.equal(typeof doc.generated_at, "string");
  assert.ok(!Number.isNaN(Date.parse(String(doc.generated_at))));

  const build = doc.build as Record<string, unknown>;
  assert.match(String(build.sha), /^[0-9a-f]{7}$/);
  assert.match(String(build.built_at), /^\d{4}-\d{2}-\d{2}T/);

  assert.deepEqual(doc.skills, []);
  assert.deepEqual(doc.orphans, []);
  assert.deepEqual(doc.declined, []);
  assert.deepEqual(doc.warnings, []);
  assert.ok(Array.isArray(doc.snapshots));
  assert.deepEqual(doc.projects, []);
  assert.equal(doc.last_clean_sync, null);

  const summary = doc.summary as Record<string, number>;
  for (const word of LIFECYCLE) assert.equal(summary[word], 0, `summary.${word}`);
  assert.equal(summary.orphans, 0);
});

test("status --json 的 stdout 与落盘 status.json 完全一致", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const result = world.run(["status", "--json"]);

  assert.equal(result.code, 0, result.stderr);
  const fromStdout = JSON.parse(result.stdout) as Record<string, unknown>;
  const fromFile = readStatus(world);
  assert.deepEqual(fromStdout, fromFile);
  assert.equal(result.stdout, readFileSync(join(globalMetaDir(world), "status.json"), "utf8"));
  assert.doesNotMatch(result.stdout, /^skills /m);
});

test("status 幂等：同盘重复运行只改变 generated_at，且不写中心仓", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  assert.equal(world.run(["status"]).code, 0);
  const first = readStatus(world);
  assert.equal(world.run(["status"]).code, 0);
  const second = readStatus(world);

  delete first.generated_at;
  delete second.generated_at;
  assert.deepEqual(second, first);

  const porcelain = spawnSync("git", ["status", "--porcelain"], {
    cwd: world.registry,
    encoding: "utf8",
  });
  assert.equal(porcelain.stdout.trim(), "", "status 不得改动中心仓");
});

test("status 不联网：代理指向不可达地址仍返回 0", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const result = world.run(["status"], {
    env: world.env({
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      ALL_PROXY: "http://127.0.0.1:9",
    }),
  });

  assert.equal(result.code, 0, result.stderr);
  assert.ok(existsSync(join(globalMetaDir(world), "status.json")));
});

test("status 识别 clean / drifted / missing，drift 归因到文件", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const clean = skillFiles("clean-skill");
  const drifted = skillFiles("drift-skill");
  const missing = skillFiles("missing-skill");
  writeRegistrySkill(world, "public/clean-skill", clean);
  writeRegistrySkill(world, "public/drift-skill", drifted);
  writeRegistrySkill(world, "public/missing-skill", missing);

  deploySkill(globalDeployDir(world), "clean-skill", clean);
  const driftDir = deploySkill(globalDeployDir(world), "drift-skill", drifted);
  writeFileSync(join(driftDir, "SKILL.md"), "---\nname: drift-skill\ndescription: 被改过\n---\n\n本地改动。\n");

  writeState(world, "global", {
    "clean-skill": { rendered: clean },
    "drift-skill": { rendered: drifted },
  });

  const result = world.run(["status"]);
  assert.equal(result.code, 0, result.stderr);

  const doc = readStatus(world);
  const skills = doc.skills as { name: string; status: string; drift_files: string[] }[];
  const byName = new Map(skills.map((skill) => [skill.name, skill]));

  assert.equal(byName.get("clean-skill")?.status, "clean");
  assert.equal(byName.get("drift-skill")?.status, "drifted");
  assert.deepEqual(byName.get("drift-skill")?.drift_files, ["SKILL.md"]);
  assert.equal(byName.get("missing-skill")?.status, "missing");
  assert.deepEqual(byName.get("missing-skill")?.drift_files, []);

  const summary = doc.summary as Record<string, number>;
  assert.equal(summary.clean, 1);
  assert.equal(summary.drifted, 1);
  assert.equal(summary.missing, 1);

  assert.match(result.stdout, /clean-skill\s+clean/);
  assert.match(result.stdout, /drift-skill\s+drifted/);
  assert.match(result.stdout, /missing-skill\s+missing/);
});

test("state.json 缺失即视为未部署：目录在盘上也报 missing", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const files = skillFiles("unrecorded");
  writeRegistrySkill(world, "public/unrecorded", files);
  deploySkill(globalDeployDir(world), "unrecorded", files);

  assert.equal(world.run(["status"]).code, 0);

  const doc = readStatus(world);
  const skill = (doc.skills as { name: string; status: string }[])
    .find((entry) => entry.name === "unrecorded");
  assert.equal(skill?.status, "missing");
});

test("drift 比对 state 记录的整份文件集：多出文件也算 drifted", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const files = skillFiles("extra-skill");
  writeRegistrySkill(world, "public/extra-skill", files);
  const dir = deploySkill(globalDeployDir(world), "extra-skill", files);
  writeFileSync(join(dir, "NOTES.md"), "多出来的\n");
  writeState(world, "global", { "extra-skill": { rendered: files } });

  assert.equal(world.run(["status"]).code, 0);

  const doc = readStatus(world);
  const skill = (doc.skills as { name: string; status: string; drift_files: string[] }[])
    .find((entry) => entry.name === "extra-skill");
  assert.equal(skill?.status, "drifted");
  assert.deepEqual(skill?.drift_files, ["NOTES.md"]);
});

test("状态词覆盖 version / upstream / pinned / last_sync / override 字段", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const files = skillFiles("vendored", {
    scope: "vendor",
    targets: ["codebuddy-global"],
    upstream: "pack",
    pinned: "v1.0.0",
  });
  writeRegistrySkill(world, "vendor/pack/vendored", files);
  deploySkill(globalDeployDir(world), "vendored", files);
  writeState(world, "global", { vendored: { rendered: files } }, {
    at: "2026-11-07T10:15:00+08:00",
    commit: "abc1234",
  });

  const result = world.run(["status"]);
  assert.equal(result.code, 0, result.stderr);
  const doc = readStatus(world);
  const skill = (doc.skills as Record<string, unknown>[]).find((entry) => entry.name === "vendored");
  assert.equal(skill?.scope, "vendor");
  assert.equal(skill?.upstream, "pack");
  assert.equal(skill?.pinned, "v1.0.0");
  assert.equal(skill?.version, null);
  assert.equal(skill?.held_ref, null);
  assert.equal(skill?.override, null);
  assert.equal(skill?.last_sync, "2026-11-07T10:15:00+08:00");
  assert.deepEqual(doc.last_clean_sync, { at: "2026-11-07T10:15:00+08:00", commit: "abc1234" });
});

test("普通 orphan 按站点一行计数，不逐条点名", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  deploySkill(globalDeployDir(world), "stray-a", skillFiles("stray-a"));
  deploySkill(globalDeployDir(world), "stray-b", skillFiles("stray-b"));
  writeProjectManifest(world, { project: "mine", requires: [], declined: [] });
  deploySkill(projectDeployDir(world), "stray-c", skillFiles("stray-c"));

  const result = world.run(["status"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);

  const doc = readStatus(world);
  const orphans = doc.orphans as { name: string; site: string; kind: string }[];
  assert.deepEqual(
    orphans.map((entry) => `${entry.site}|${entry.kind}|${entry.name}`).sort(),
    ["global|orphan|stray-a", "global|orphan|stray-b", "mine|orphan|stray-c"],
  );
  assert.deepEqual(doc.skills, []);
  assert.equal((doc.summary as Record<string, number>).orphans, 3);

  assert.match(result.stderr, /全局站点有 2 个未纳管的技能（orphan）/);
  assert.match(result.stderr, /项目 mine 有 1 个未纳管的技能（orphan）/);
  assert.doesNotMatch(result.stderr, /stray-a|stray-b|stray-c/);
});

test("shadowed 逐条点名并打印完整遮蔽链，项目上下文多写一份 status.json", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const files = skillFiles("grilling");
  writeRegistrySkill(world, "public/grilling", files);
  deploySkill(globalDeployDir(world), "grilling", files);
  writeState(world, "global", { grilling: { rendered: files } });

  writeProjectManifest(world, { project: "mine", requires: [], declined: [] });
  deploySkill(projectDeployDir(world), "grilling", files);

  const result = world.run(["status"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);

  const doc = readStatus(world);
  assert.deepEqual(doc.orphans, [{
    kind: "shadowed",
    name: "grilling",
    site: "global",
    message: "项目 mine 的 grilling 遮蔽全局 grilling",
  }]);
  assert.deepEqual(doc.skills, [], "被遮蔽的全局副本不进 skills[]");
  const project = (doc.projects as Record<string, unknown>[])[0];
  assert.deepEqual(project?.shadowed, ["grilling"]);

  const warnings = doc.warnings as { code: string; message: string }[];
  assert.equal(warnings[0]?.code, "shadowed-copy");
  assert.match(String(warnings[0]?.message), /项目 mine 的 grilling 遮蔽全局 grilling/);
  assert.match(result.stderr, /项目 mine 的 grilling 遮蔽全局 grilling/);

  assert.ok(existsSync(join(projectMetaDir(world), "status.json")));
  assert.deepEqual(readStatus(world, "project"), readStatus(world));
});

test("zombie 逐条点名，orphan 只计数，declined 静默", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  deploySkill(globalDeployDir(world), "caveman", skillFiles("caveman"));
  deploySkill(globalDeployDir(world), "stray", skillFiles("stray"));
  deploySkill(globalDeployDir(world), "legacy-x", skillFiles("legacy-x"));
  writeAliases(world, { caveman: { deleted: true } });

  writeProjectManifest(world, {
    project: "mine",
    requires: [],
    declined: [{ name: "legacy-x", reason: "作废旧名", since: "2026-11-07" }],
  });

  const result = world.run(["status"], { cwd: world.project });
  assert.equal(result.code, 0, result.stderr);

  const doc = readStatus(world);
  const orphans = doc.orphans as { name: string; site: string; kind: string; message: string }[];
  assert.deepEqual(
    orphans.map((entry) => `${entry.kind}|${entry.name}`).sort(),
    ["orphan|stray", "zombie|caveman"],
  );
  // 每条异常自带解释，看板不必再按 (code, name, site) 反查 warnings[]。
  assert.deepEqual(
    orphans.map((entry) => entry.message).sort(),
    [
      "全局站点的 caveman 已被 aliases.json 标记删除（zombie）",
      "全局站点的 stray 未纳管（orphan）",
    ],
  );
  assert.deepEqual(doc.declined, [{ name: "legacy-x", site: "mine", reason: "作废旧名" }]);

  assert.match(result.stderr, /caveman.*zombie/);
  assert.match(result.stderr, /全局站点有 1 个未纳管的技能（orphan）/);
  assert.doesNotMatch(result.stderr, /stray/);
  assert.doesNotMatch(result.stderr, /legacy-x/);
});

test("projects[] 给出 requires / broken_ref / shadowed，项目自有技能不被当成 orphan", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const grilling = skillFiles("grilling");
  writeRegistrySkill(world, "public/grilling", grilling);
  deploySkill(globalDeployDir(world), "grilling", grilling);
  writeState(world, "global", { grilling: { rendered: grilling } });

  const teach = skillFiles("teach", { scope: "project", targets: ["codebuddy-global"] });
  writeRegistrySkill(world, "projects/mine/teach", teach);
  deploySkill(projectDeployDir(world), "teach", teach);

  writeProjectManifest(world, {
    project: "mine",
    requires: [
      { name: "grilling", mode: "global" },
      { name: "teach", mode: "project" },
      { name: "ghost", mode: "global" },
    ],
    declined: [],
  });

  const nested = join(world.project, "src", "deep");
  mkdirSync(nested, { recursive: true });
  const result = world.run(["status"], { cwd: nested });
  assert.equal(result.code, 0, result.stderr);

  const doc = readStatus(world);
  const project = (doc.projects as Record<string, unknown>[])[0];
  assert.equal(project?.project, "mine");
  assert.deepEqual(project?.requires, [
    { name: "grilling", mode: "global", resolved: true },
    { name: "teach", mode: "project", resolved: false },
    { name: "ghost", mode: "global", resolved: false },
  ]);
  assert.deepEqual(project?.broken_ref, [{ name: "ghost", alias_candidates: [] }]);
  assert.deepEqual(project?.shadowed, []);
  assert.deepEqual(doc.orphans, [], "项目自有技能是受管的，不是 orphan");
});

test("同 scope 撞名以 1 退出并明确报错，不落盘、不随机取一份", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const files = skillFiles("demo", { scope: "vendor", targets: ["codebuddy-global"] });
  writeRegistrySkill(world, "vendor/pack-a/demo", files);
  writeRegistrySkill(world, "vendor/pack-b/demo", files);

  const result = world.run(["status"]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /同 scope 撞名/);
  assert.match(result.stderr, /demo/);
  assert.match(result.stderr, /pack-a/);
  assert.match(result.stderr, /pack-b/);
  assert.ok(!existsSync(join(globalMetaDir(world), "status.json")));
});

test("snapshots[] 列举快照目录，prune 没有技能名", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const snapshots = join(globalMetaDir(world), "snapshots");
  mkdirSync(join(snapshots, "deploy-grilling-20261107T101500Z"), { recursive: true });
  mkdirSync(join(snapshots, "adopt-teach-20261107T102500Z"), { recursive: true });
  mkdirSync(join(snapshots, "prune-20261107T110000Z"), { recursive: true });

  assert.equal(world.run(["status"]).code, 0);
  const doc = readStatus(world);
  assert.deepEqual(doc.snapshots, [
    { site: "global", name: "grilling", reason: "deploy", ts: "20261107T101500Z" },
    { site: "global", name: "teach", reason: "adopt", ts: "20261107T102500Z" },
    { site: "global", name: null, reason: "prune", ts: "20261107T110000Z" },
  ]);
});

test("本地事实一次扫描：40 个技能也远低于宽松上限", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const state: Record<string, { rendered: Record<string, string> }> = {};
  for (let index = 0; index < 40; index += 1) {
    const name = `skill-${String(index).padStart(2, "0")}`;
    const files = skillFiles(name);
    writeRegistrySkill(world, `public/${name}`, files);
    deploySkill(globalDeployDir(world), name, files);
    state[name] = { rendered: files };
  }
  writeState(world, "global", state);

  const started = Date.now();
  const result = world.run(["status"]);
  const elapsed = Date.now() - started;

  assert.equal(result.code, 0, result.stderr);
  const doc = readStatus(world);
  assert.equal((doc.skills as unknown[]).length, 40);
  assert.ok(elapsed < 15000, `status 耗时 ${elapsed}ms，超出宽松上限`);
});

test("全局站点以配置里的 target 目录为准", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  const custom = join(world.root, "custom-site");
  writeConfig(world, { targets: { "codebuddy-global": custom } });

  const files = skillFiles("custom");
  writeRegistrySkill(world, "public/custom", files);
  deploySkill(custom, "custom", files);
  writeState(world, "global", { custom: { rendered: files } });

  const result = world.run(["status"]);
  assert.equal(result.code, 0, result.stderr);

  const doc = readStatus(world);
  assert.equal((doc.skills as { name: string; status: string }[])[0]?.status, "clean");
  assert.match(result.stdout, new RegExp(custom.replace(/\\/g, "\\\\")));
  assert.ok(!existsSync(join(world.home, ".codebuddy", "skills", "custom")));
});

test("没有 config.json 也返回 0，并落到默认全局元数据目录", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const result = world.run(["status"]);

  assert.equal(result.code, 0, result.stderr);
  const doc = readStatus(world);
  assert.deepEqual(doc.skills, []);
  assert.equal(doc.site, "global");
});

test("active_forks 选中变体：只有活跃变体参与全局索引", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world, { active_forks: { demo: "home" } });

  const home = skillFiles("demo", {
    scope: "fork",
    targets: ["codebuddy-global"],
    upstream: "up",
    pinned: "v1.0.0",
  }, "家里变体。\n");
  const work = skillFiles("demo", {
    scope: "fork",
    targets: ["codebuddy-global"],
    upstream: "up",
    pinned: "v1.0.0",
  }, "公司变体。\n");
  writeRegistrySkill(world, "forks/demo@home", home);
  writeRegistrySkill(world, "forks/demo@work", work);
  deploySkill(globalDeployDir(world), "demo", home);
  writeState(world, "global", { demo: { rendered: home } });

  const result = world.run(["status"]);
  assert.equal(result.code, 0, result.stderr);
  const doc = readStatus(world);
  const skills = doc.skills as { name: string; scope: string; status: string }[];
  assert.deepEqual(skills.map((skill) => `${skill.name}|${skill.scope}|${skill.status}`), ["demo|fork|clean"]);
});

test("CRLF 归一：中心仓 CRLF、部署 LF 仍为 clean", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const crlf = skillFiles("line-endings");
  const lf = skillFiles("line-endings");
  crlf["SKILL.md"] = String(crlf["SKILL.md"]).replace(/\n/g, "\r\n");
  writeRegistrySkill(world, "public/line-endings", crlf);
  deploySkill(globalDeployDir(world), "line-endings", lf);
  writeState(world, "global", { "line-endings": { rendered: crlf } });

  assert.equal(world.run(["status"]).code, 0);
  const doc = readStatus(world);
  assert.equal((doc.skills as { status: string }[])[0]?.status, "clean");
});

test("lock.json 是上游权威：version / pinned / held_ref 取自 lock", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const files = skillFiles("vendored", {
    scope: "vendor",
    targets: ["codebuddy-global"],
    upstream: "pack",
    pinned: "v1.0.0",
  });
  writeRegistrySkill(world, "vendor/pack/vendored", files);
  writeJson(join(world.registry, "lock.json"), {
    schema_version: 1,
    packs: {
      pack: {
        version: "1.3.1",
        resolved_ref: "v1.3.1",
        hold: { ref: "v1.3.1", since: "2026-11-07" },
      },
    },
  });
  deploySkill(globalDeployDir(world), "vendored", files);
  writeState(world, "global", { vendored: { rendered: files } });

  assert.equal(world.run(["status"]).code, 0);
  // 按 name 取：skills[] 的顺序不是契约。
  const skill = (readStatus(world).skills as Record<string, unknown>[]).find((entry) => entry.name === "vendored");
  assert.equal(skill?.version, "1.3.1");
  assert.equal(skill?.pinned, "v1.3.1");
  assert.equal(skill?.held_ref, "v1.3.1");
});

test("--json 时 stdout 只有 JSON，告警仍走 stderr", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  deploySkill(globalDeployDir(world), "stray", skillFiles("stray"));

  const result = world.run(["status", "--json"]);

  assert.equal(result.code, 0, result.stderr);
  const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.deepEqual(parsed, readStatus(world));
  assert.match(result.stderr, /未纳管的技能（orphan）/);
  assert.doesNotMatch(result.stdout, /警告|全局站点 \//);
});

test("记录文件损坏时降级为 unreadable-record 告警，status 仍退出 0", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const files = skillFiles("broken-state");
  writeRegistrySkill(world, "public/broken-state", files);
  deploySkill(globalDeployDir(world), "broken-state", files);
  writeFileSync(join(globalMetaDir(world), "state.json"), "{ 这不是 JSON\n");
  writeFileSync(join(world.registry, "lock.json"), "{ 这也不是 JSON\n");

  const result = world.run(["status"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /state\.json 无法读取/);
  assert.match(result.stderr, /lock\.json 无法读取/);
  assert.match(result.stderr, /本次按没有该记录计算/);
  assert.doesNotMatch(result.stderr, /内部错误/);

  const doc = readStatus(world);
  const warnings = doc.warnings as { code: string; message: string }[];
  assert.ok(warnings.some((entry) => entry.code === "unreadable-record" && entry.message.includes("state.json")));
  assert.ok(warnings.some((entry) => entry.code === "unreadable-record" && entry.message.includes("lock.json")));

  // 受影响技能按「没有该记录」计算：state 坏了就当未部署。
  const skill = (doc.skills as { name: string; status: string }[]).find((entry) => entry.name === "broken-state");
  assert.equal(skill?.status, "missing");
  assert.equal((doc.summary as Record<string, number>).missing, 1);
});
