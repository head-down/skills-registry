import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { globalMetaDir, writeJson } from "./helpers/fixtures.js";
import { createWorld } from "./helpers/world.js";

const LIFECYCLES = [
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

/** 独立造一份 status.json：不跑 status，直接喂契约，覆盖全部枚举与三类库存异常。 */
function contractDoc(): Record<string, unknown> {
  const summary: Record<string, number> = {};
  for (const word of LIFECYCLES) summary[word] = 1;
  summary.orphans = 4;

  return {
    schema_version: 1,
    generated_at: "2026-11-07T02:03:04.000Z",
    site: "global",
    build: { sha: "abc1234", built_at: "2026-11-07T01:00:00.000Z" },
    summary,
    skills: LIFECYCLES.map((word, index) => ({
      name: "skill-" + word,
      scope: index % 2 === 0 ? "public" : "vendor",
      status: word,
      version: "1.0." + index,
      upstream: "pack-" + word,
      pinned: "v1.0." + index,
      held_ref: null,
      override: null,
      adopted: null,
      shadows: null,
      last_sync: "2026-11-07T10:15:00+08:00",
      last_restore: null,
      drift_files: word === "drifted" ? ["SKILL.md", "NOTES.md"] : [],
    })),
    orphans: [
      { name: "stray-a", site: "global", kind: "orphan", message: "全局站点的 stray-a 未纳管（orphan）" },
      { name: "stray-b", site: "mine", kind: "orphan", message: "项目 mine 的 stray-b 未纳管（orphan）" },
      { name: "grilling", site: "global", kind: "shadowed", message: "项目 mine 的 grilling 遮蔽全局 grilling" },
      {
        name: "caveman",
        site: "global",
        kind: "zombie",
        message: "全局站点的 caveman 已被 aliases.json 标记删除（zombie）",
      },
    ],
    declined: [{ name: "legacy-x", site: "mine", reason: "作废旧名" }],
    warnings: [
      { code: "shadowed-copy", site: "mine", name: "grilling", message: "项目 mine 的 grilling 遮蔽全局 grilling" },
      { code: "zombie", site: "global", name: "caveman", message: "全局站点的 caveman 已被 aliases.json 标记删除（zombie）" },
      { code: "override-stale", site: "global", name: "skill-override-stale", message: "skill-override-stale 的覆盖层失配（overrides/skill-override-stale/override.json），本次不投射、保留已部署版本" },
    ],
    snapshots: [],
    last_clean_sync: null,
    projects: [],
  };
}

function writeContract(world: ReturnType<typeof createWorld>, doc: Record<string, unknown> = contractDoc()): void {
  writeJson(join(globalMetaDir(world), "status.json"), doc);
}

function render(world: ReturnType<typeof createWorld>, doc?: Record<string, unknown>) {
  writeContract(world, doc);
  const output = join(world.root, "board.html");
  const result = world.run(["dashboard", "-o", output]);
  return {
    code: result.code,
    stdout: result.stdout,
    stderr: result.stderr,
    output,
    html: existsSync(output) ? readFileSync(output, "utf8") : "",
  };
}

test("dashboard 缺少 -o 是用法错误，退出 2", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const result = world.run(["dashboard"]);

  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, /-o/);
  assert.equal(result.stdout, "");
});

test("dashboard 在 status.json 缺失时提示先运行 skills status，退出 1 且不吐堆栈", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  const output = join(world.root, "board.html");

  const result = world.run(["dashboard", "-o", output]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /请先运行 skills status/);
  assert.doesNotMatch(result.stderr, /内部错误/);
  assert.equal(existsSync(output), false, "缺契约文件时不应产出半成品");
});

test("dashboard 从 status.json 渲染全部生命周期、异常与 declined", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const board = render(world);

  assert.equal(board.code, 0, board.stderr);
  assert.match(board.stdout, /看板已生成/);

  // 顶部：构建 sha 与生成时间都来自契约文件。
  assert.match(board.html, /abc1234/);
  assert.match(board.html, /2026-11-07T02:03:04\.000Z/);

  // 十个生命周期词都出现。
  for (const word of LIFECYCLES) {
    assert.ok(board.html.includes(word), "看板缺少生命周期词 " + word);
  }

  // 技能行的字段齐全。
  assert.match(board.html, /skill-drifted/);
  assert.match(board.html, /NOTES\.md/);
  assert.match(board.html, /pack-behind/);
  assert.match(board.html, /v1\.0\.2/);

  // 库存异常三类都在单独的表里。
  for (const kind of ["orphan", "shadowed", "zombie"]) {
    assert.ok(board.html.includes(kind), "库存异常缺少 " + kind);
  }
  assert.match(board.html, /stray-a/);
  assert.match(board.html, /caveman/);

  // declined 单独成表，原因可读。
  assert.match(board.html, /legacy-x/);
  assert.match(board.html, /作废旧名/);

  // 告警三档：普通 orphan 按站点一行计数；shadowed / zombie 逐条点名。
  const warningsBlock = board.html.slice(board.html.indexOf('id="warnings"'));
  assert.match(warningsBlock, /全局站点有 1 个未纳管的技能（orphan）/);
  assert.match(warningsBlock, /项目 mine 有 1 个未纳管的技能（orphan）/);
  assert.match(warningsBlock, /项目 mine 的 grilling 遮蔽全局 grilling/);
  assert.match(warningsBlock, /caveman 已被 aliases\.json 标记删除/);
  // T03 新增的 override-stale 告警码按「其它告警」逐条呈现，不需要特判文案。
  assert.match(warningsBlock, /覆盖层失配/);
  assert.match(warningsBlock, /skill-override-stale/);

  // declined 不进告警区。
  assert.doesNotMatch(warningsBlock, /legacy-x/);
  assert.doesNotMatch(warningsBlock, /作废旧名/);
});

test("dashboard 的输出不含任何外部资源，断网可看", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const board = render(world);

  assert.equal(board.code, 0, board.stderr);
  assert.match(board.html, /<style>/);
  assert.doesNotMatch(board.html, /https?:\/\//i, "不得出现 http(s) 外链");
  assert.doesNotMatch(board.html, /<script/i, "不得引用脚本");
  assert.doesNotMatch(board.html, /<link/i, "不得引用外部样式");
  assert.doesNotMatch(board.html, /@import/i, "不得导入外部样式表");
  assert.doesNotMatch(board.html, /\bsrc=/i, "不得加载外部资源");
});

test("dashboard 转义技能名、原因与告警里的尖括号", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const doc = contractDoc();
  const skills = doc.skills as Record<string, unknown>[];
  skills[0]!.name = "<img src=x onerror=alert(1)>";
  doc.declined = [{ name: "legacy-x", site: "mine", reason: "<script>bad()</script>" }];
  (doc.warnings as Record<string, unknown>[]).push({
    code: "extra",
    site: "global",
    name: "<b>粗</b>",
    message: '原因 "引号" & <script>alert(2)</script>',
  });

  const board = render(world, doc);

  assert.equal(board.code, 0, board.stderr);
  assert.ok(board.html.includes("&lt;img src=x onerror=alert(1)&gt;"), "技能名应被转义");
  assert.ok(board.html.includes("&lt;script&gt;bad()&lt;/script&gt;"), "declined 原因应被转义");
  assert.ok(board.html.includes("&quot;引号&quot; &amp; &lt;script&gt;alert(2)&lt;/script&gt;"), "告警原因应被转义");
  assert.doesNotMatch(board.html, /<img src/, "不得出现未转义标签");
  assert.doesNotMatch(board.html, /<b>粗<\/b>/);
});

test("dashboard 对同一输入重复生成字节一致，且不改契约文件与中心仓", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeContract(world);

  const statusPath = join(globalMetaDir(world), "status.json");
  const beforeStatus = readFileSync(statusPath, "utf8");
  const first = join(world.root, "first.html");
  const second = join(world.root, "second.html");

  assert.equal(world.run(["dashboard", "-o", first]).code, 0);
  assert.equal(world.run(["dashboard", "-o", second]).code, 0);

  const firstHtml = readFileSync(first, "utf8");
  assert.equal(firstHtml, readFileSync(second, "utf8"), "重复生成必须字节一致");
  assert.ok(firstHtml.includes("2026-11-07T02:03:04.000Z"), "生成时间取自 status.json");
  assert.equal(readFileSync(statusPath, "utf8"), beforeStatus, "不得改写 status.json");

  const porcelain = spawnSync("git", ["status", "--porcelain"], { cwd: world.registry, encoding: "utf8" });
  assert.equal(porcelain.stdout.trim(), "", "dashboard 不得改动中心仓");
});

test("dashboard 对缺失的可选字段容错，输出空态而不是崩溃", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const board = render(world, { schema_version: 1, skills: [{ name: "half" }] });

  assert.equal(board.code, 0, board.stderr);
  assert.ok(board.html.includes("half"), "半份技能记录仍应列出");
  assert.match(board.html, /库存异常/);
  assert.match(board.html, /已声明不管（declined）/);
  assert.match(board.html, /无/);
  assert.doesNotMatch(board.stderr, /内部错误/);
});

test("dashboard 按 (name, site) 去重：同名技能在全局与项目各列一条", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const doc = contractDoc();
  doc.skills = [
    { name: "grilling", site: "global", scope: "vendor", status: "clean", version: "1.0.0", upstream: "pack", pinned: "v1.0.0", drift_files: [] },
    { name: "grilling", site: "mine", scope: "project", status: "drifted", version: null, upstream: null, pinned: null, drift_files: ["SKILL.md"] },
    { name: "grilling", site: "global", scope: "vendor", status: "clean", version: "1.0.0", upstream: "pack", pinned: "v1.0.0", drift_files: [] },
    { name: "gone", site: "mine", scope: "unknown", status: "broken-ref", version: null, upstream: null, pinned: null, drift_files: [] },
  ];
  doc.summary = { clean: 1, drifted: 1, "broken-ref": 1, orphans: 0 };

  const board = render(world, doc);

  assert.equal(board.code, 0, board.stderr);
  const globalRows = board.html.match(/<tr><td><code>grilling<\/code><\/td><td>global<\/td><td>vendor<\/td>/g) ?? [];
  const mineRows = board.html.match(/<tr><td><code>grilling<\/code><\/td><td>mine<\/td><td>project<\/td>/g) ?? [];
  assert.equal(globalRows.length, 1, "重复的同站条目应折叠为一条");
  assert.equal(mineRows.length, 1, "项目站点的那条要单独列出");
  assert.match(board.html, /<td>global<\/td><td>vendor<\/td>/, "site 列在 scope 之前");
  assert.match(board.html, /<td>unknown<\/td>/, "broken-ref 的 scope 原样渲染");
});

test("dashboard 接受全局 --json：退出 0 且 stdout 不混入人类文案", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeContract(world);
  const output = join(world.root, "board.html");

  const result = world.run(["dashboard", "-o", output, "--json"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.trim(), "", "看板没有 JSON 产出时 stdout 必须留空");
  assert.doesNotMatch(result.stdout, /看板已生成/);
  assert.match(result.stderr, /看板已生成/);
  assert.ok(existsSync(output), "看板文件照常落盘");
});

test("dashboard 直接渲染异常自带文案：同名跨站点各用各的", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const doc = contractDoc();
  // 文案写在 orphans[] 上，看板不再按 (code, name, site) 反查 warnings[]。
  doc.orphans = [
    { name: "caveman", site: "global", kind: "zombie", message: "全局站点的 caveman 已被标记删除" },
    { name: "caveman", site: "mine", kind: "zombie", message: "项目 mine 的 caveman 已被标记删除" },
  ];
  doc.warnings = [];

  const board = render(world, doc);

  assert.equal(board.code, 0, board.stderr);
  const block = board.html.slice(board.html.indexOf('id="warnings"'));
  assert.match(block, /全局站点的 caveman 已被标记删除/);
  assert.match(block, /项目 mine 的 caveman 已被标记删除/);
  assert.equal(
    (block.match(/全局站点的 caveman 已被标记删除/g) ?? []).length,
    1,
    "全局那条不能同时出现在项目行上",
  );
});
