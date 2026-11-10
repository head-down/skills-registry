import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deploySkill,
  globalDeployDir,
  projectDeployDir,
  readStatus,
  skillFiles,
  writeConfig,
  writeJson,
  writeProjectManifest,
  writeRegistrySkill,
  writeState,
} from "./helpers/fixtures.js";
import { createWorld } from "./helpers/world.js";

const ANCHOR = "Once done, use /code-review to review the work.";

function writeOverride(
  world: ReturnType<typeof createWorld>,
  name: string,
  record: Record<string, unknown>,
): void {
  writeJson(join(world.registry, "overrides", name, "override.json"), {
    for: null,
    reason: null,
    only_on: [],
    ...record,
  });
}

function skillEntry(doc: Record<string, unknown>, name: string): Record<string, unknown> | undefined {
  return (doc.skills as Record<string, unknown>[]).find((entry) => entry.name === name);
}

test("单条 edit：渲染结果与部署内容一致时状态为 overridden", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const source = skillFiles(
    "implement",
    { scope: "vendor", targets: ["codebuddy-global"], upstream: "matt-pocock", pinned: "v1.3.2" },
    `收尾步骤如下。\n\n${ANCHOR}\n`,
  );
  writeRegistrySkill(world, "vendor/matt-pocock/implement", source);
  writeOverride(world, "implement", {
    for: "vendor/matt-pocock/implement",
    reason: "收尾审查走个人规范版",
    edits: [{ file: "SKILL.md", find: "/code-review", replace: "/my-code-review" }],
  });

  const rendered = {
    ...source,
    "SKILL.md": (source["SKILL.md"] ?? "").replace("/code-review", "/my-code-review"),
  };
  deploySkill(globalDeployDir(world), "implement", rendered);
  writeState(world, "global", { implement: { rendered } });

  const result = world.run(["status"]);

  assert.equal(result.code, 0, result.stderr);
  const doc = readStatus(world);
  const skill = skillEntry(doc, "implement");
  assert.equal(skill?.status, "overridden");
  assert.equal(skill?.override, "overrides/implement/override.json");
  assert.deepEqual(skill?.drift_files, []);
  assert.equal((doc.summary as Record<string, number>).overridden, 1);
});

test("渲染成功但部署仍是原文：沿用 drifted/clean 口径", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const source = skillFiles(
    "implement",
    { scope: "vendor", targets: ["codebuddy-global"] },
    `收尾步骤如下。\n\n${ANCHOR}\n`,
  );
  writeRegistrySkill(world, "vendor/pack/implement", source);
  writeOverride(world, "implement", {
    edits: [{ file: "SKILL.md", find: "/code-review", replace: "/my-code-review" }],
  });
  deploySkill(globalDeployDir(world), "implement", source);
  writeState(world, "global", { implement: { rendered: source } });

  const result = world.run(["status"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(skillEntry(readStatus(world), "implement")?.status, "clean");
});

test("多条 edits 跨两个文件仍逐条命中后渲染为 overridden", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const source: Record<string, string> = {
    "SKILL.md": `---\nname: multi\ndescription: 多编辑\n---\n\n先看 use /alpha。\n再看 use /beta。\n`,
    "NOTES.md": "备注：/gamma 在此。\n",
    "skill.json": `${JSON.stringify({ scope: "public", targets: ["codebuddy-global"] }, null, 2)}\n`,
  };
  writeRegistrySkill(world, "public/multi", source);
  writeOverride(world, "multi", {
    edits: [
      { file: "SKILL.md", find: "use /alpha", replace: "use /alpha-v2" },
      { file: "SKILL.md", find: "use /beta", replace: "use /beta-v2" },
      { file: "NOTES.md", find: "/gamma", replace: "/gamma-v2" },
    ],
  });

  const rendered: Record<string, string> = {
    ...source,
    "SKILL.md": (source["SKILL.md"] ?? "").replace("use /alpha", "use /alpha-v2").replace("use /beta", "use /beta-v2"),
    "NOTES.md": (source["NOTES.md"] ?? "").replace("/gamma", "/gamma-v2"),
  };
  deploySkill(globalDeployDir(world), "multi", rendered);
  writeState(world, "global", { multi: { rendered } });

  const result = world.run(["status"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(skillEntry(readStatus(world), "multi")?.status, "overridden");
});

test("锚点未命中：该技能 override-stale 并给出文件、行号与近似锚点，其它技能照常", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const source = skillFiles(
    "implement",
    { scope: "vendor", targets: ["codebuddy-global"] },
    "## 收尾\n\nOnce done, run the review command to check the work.\n\n## 其它\n\n无关内容。\n",
  );
  writeRegistrySkill(world, "vendor/pack/implement", source);
  writeOverride(world, "implement", {
    edits: [{ file: "SKILL.md", find: ANCHOR, replace: "Once done, use /my-code-review to review the work." }],
  });

  const other = skillFiles("alpha", { scope: "public", targets: ["codebuddy-global"] });
  writeRegistrySkill(world, "public/alpha", other);
  deploySkill(globalDeployDir(world), "alpha", other);
  deploySkill(globalDeployDir(world), "implement", source);
  writeState(world, "global", {
    implement: { rendered: source },
    alpha: { rendered: other },
  });

  const result = world.run(["status"]);

  assert.equal(result.code, 0, result.stderr);
  const doc = readStatus(world);
  assert.equal(skillEntry(doc, "implement")?.status, "override-stale");
  assert.equal(skillEntry(doc, "alpha")?.status, "clean", "失配不污染其它技能");
  assert.equal((doc.summary as Record<string, number>)["override-stale"], 1);
  assert.equal((doc.summary as Record<string, number>).clean, 1);

  assert.match(result.stdout, /SKILL\.md:\d+/, "诊断要给出行号");
  assert.match(result.stdout, /Once done, run the review command/, "诊断要给出最接近锚点的上下文");
  assert.match(result.stderr, /覆盖层/);
});

test("锚点命中多次：override-stale 并逐处给出行号", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const source = skillFiles(
    "dup",
    { scope: "public", targets: ["codebuddy-global"] },
    `第一次：${ANCHOR}\n\n中间段落。\n\n第二次：${ANCHOR}\n`,
  );
  writeRegistrySkill(world, "public/dup", source);
  writeOverride(world, "dup", {
    edits: [{ file: "SKILL.md", find: ANCHOR, replace: "Once done, use /my-code-review to review the work." }],
  });
  deploySkill(globalDeployDir(world), "dup", source);
  writeState(world, "global", { dup: { rendered: source } });

  const result = world.run(["status"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(skillEntry(readStatus(world), "dup")?.status, "override-stale");

  const lines = new Set(
    (result.stdout.match(/SKILL\.md:\d+/g) ?? []).map((hit) => hit.split(":")[1]),
  );
  assert.ok(lines.size >= 2, `命中多次要逐处给行号，实际：${[...lines].join(",")}`);
});

test("only_on 不含当前站点：不套用、不判 stale", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const source = skillFiles(
    "home-only",
    { scope: "public", targets: ["codebuddy-global"] },
    "这一行里没有旧锚点。\n",
  );
  writeRegistrySkill(world, "public/home-only", source);
  writeOverride(world, "home-only", {
    only_on: ["project:work"],
    edits: [{ file: "SKILL.md", find: ANCHOR, replace: "替换后。" }],
  });
  deploySkill(globalDeployDir(world), "home-only", source);
  writeState(world, "global", { "home-only": { rendered: source } });

  const result = world.run(["status"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(skillEntry(readStatus(world), "home-only")?.status, "clean");
  assert.doesNotMatch(result.stdout, /override-stale/);
});

test("同一技能同时有覆盖层与 fork：硬错退出 1", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const source = skillFiles("implement", { scope: "public", targets: ["codebuddy-global"] }, `${ANCHOR}\n`);
  writeRegistrySkill(world, "public/implement", source);
  writeRegistrySkill(
    world,
    "forks/implement@mine",
    skillFiles("implement", { scope: "fork", targets: ["codebuddy-global"] }, "自有变体。\n"),
  );
  writeOverride(world, "implement", {
    edits: [{ file: "SKILL.md", find: "/code-review", replace: "/my-code-review" }],
  });
  deploySkill(globalDeployDir(world), "implement", source);
  writeState(world, "global", { implement: { rendered: source } });

  const result = world.run(["status"]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /覆盖层/);
  assert.match(result.stderr, /fork/);
});

test("项目技能上存在覆盖层：配置错误退出 1", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeProjectManifest(world, { project: "mine", requires: [{ name: "onlyproj", mode: "project" }], declined: [] });
  writeRegistrySkill(
    world,
    "projects/mine/onlyproj",
    skillFiles("onlyproj", { scope: "project", targets: [] }, "项目技能。\n"),
  );
  writeOverride(world, "onlyproj", {
    edits: [{ file: "SKILL.md", find: "项目技能", replace: "改过" }],
  });

  const result = world.run(["status"], { cwd: world.project });

  assert.equal(result.code, 1);
  assert.match(result.stderr, /public \/ vendor/);
});

test("覆盖层记录不是合法 JSON：明确报错退出 1", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  const source = skillFiles("broken", { scope: "public", targets: ["codebuddy-global"] });
  writeRegistrySkill(world, "public/broken", source);
  const recordPath = join(world.registry, "overrides", "broken", "override.json");
  writeJson(recordPath, { note: "占位" });
  writeFileSync(recordPath, "{ 坏掉的 json");

  // 坏记录只影响它自己那个技能：status 记告警并继续盘点，sync 只阻断该技能。
  const result = world.run(["status"]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /overrides\/broken\/override\.json/);
  assert.match(result.stderr, /该技能的覆盖层本次不生效/);

  const sync = world.run(["sync"]);
  assert.equal(sync.code, 1, "被阻断的技能让 sync 退出 1");
  assert.match(sync.stderr, /覆盖层记录损坏（overrides\/broken\/override\.json）/);
  assert.equal(existsSync(join(globalDeployDir(world), "broken", "SKILL.md")), false, "坏记录不按原文静默铺下去");
});

test("覆盖层只改写命中的文件：二进制附件按原字节投射", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  const source = skillFiles("binskill", { scope: "public", targets: ["codebuddy-global"] }, `${ANCHOR}\n`);
  const dir = writeRegistrySkill(world, "public/binskill", source);
  // 单字节 0xff / 0xfe 不是合法 UTF-8：任何「读成字符串再写回」都会改写它。
  const binary = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80]);
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "assets", "logo.png"), binary);

  writeOverride(world, "binskill", {
    edits: [{ file: "SKILL.md", find: "/code-review", replace: "/my-code-review" }],
  });

  const sync = world.run(["sync"]);
  assert.equal(sync.code, 0, sync.stderr);
  const deployed = join(globalDeployDir(world), "binskill", "assets", "logo.png");
  assert.deepEqual(readFileSync(deployed), binary, "二进制附件必须逐字节不变");
  assert.match(
    readFileSync(join(globalDeployDir(world), "binskill", "SKILL.md"), "utf8"),
    /\/my-code-review/,
    "命中的文本文件照常改写",
  );

  const status = world.run(["status"]);
  assert.equal(status.code, 0, status.stderr);
  assert.equal(skillEntry(readStatus(world), "binskill")?.status, "overridden");
});

test("覆盖层不作用于项目技能：项目自有同名技能原样投射", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);

  writeRegistrySkill(world, "vendor/matt-pocock/implement", skillFiles(
    "implement",
    { scope: "vendor", targets: ["codebuddy-global"], upstream: "matt-pocock", pinned: "v1.3.2" },
    `收尾：${ANCHOR}\n`,
  ));
  writeOverride(world, "implement", {
    for: "vendor/matt-pocock/implement",
    edits: [{ file: "SKILL.md", find: "/code-review", replace: "/my-code-review" }],
  });

  // 项目自有的同名技能是另一份正文，里面没有那句上游锚点。
  writeRegistrySkill(world, "projects/mine/implement", skillFiles(
    "implement",
    { scope: "project", shadows: [{ name: "implement", scope: "vendor" }] },
    "本仓定制的收尾步骤，锚点与上游不同。\n",
  ));
  writeProjectManifest(world, { project: "mine", requires: [], declined: [] });

  const result = world.run(["sync"], { cwd: world.project });
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const deployed = readFileSync(join(projectDeployDir(world), "implement", "SKILL.md"), "utf8");
  assert.match(deployed, /本仓定制的收尾步骤/);
  assert.doesNotMatch(deployed, /my-code-review/);
});

test("only_on 写成字符串：status 告警；sync 阻断该技能，不静默变成全站点", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeRegistrySkill(world, "public/implement", skillFiles("implement", {
    scope: "public",
    targets: ["codebuddy-global"],
  }, `收尾。\n\n${ANCHOR}\n`));
  writeOverride(world, "implement", {
    only_on: "project:mine",
    edits: [{ file: "SKILL.md", find: "/code-review", replace: "/my-code-review" }],
  });

  // 仍然报错，只是降级成单技能：status 告警不退出 1，sync 阻断该技能且不铺上游原文。
  const result = world.run(["status"]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /only_on 必须是 target 名数组/u);

  const sync = world.run(["sync"]);
  assert.equal(sync.code, 1);
  assert.match(sync.stderr, /覆盖层记录损坏/u);
});

test("only_on 里有未知 target：status 告警；sync 阻断该技能，不静默失效", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeConfig(world);
  writeRegistrySkill(world, "public/implement", skillFiles("implement", {
    scope: "public",
    targets: ["codebuddy-global"],
  }, `收尾。\n\n${ANCHOR}\n`));
  writeOverride(world, "implement", {
    only_on: ["codebuddy-global", "work-laptop"],
    edits: [{ file: "SKILL.md", find: "/code-review", replace: "/my-code-review" }],
  });

  const result = world.run(["status"]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /不是已知 target：work-laptop/u);

  const sync = world.run(["sync"]);
  assert.equal(sync.code, 1);
  assert.match(sync.stderr, /覆盖层记录损坏/u);
});
