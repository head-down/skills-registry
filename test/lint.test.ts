import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld } from "./helpers/world.js";

/** 在项目里写一个技能目录，files 原样落盘。 */
function writeSkill(world: ReturnType<typeof createWorld>, dir: string, files: Record<string, string>): string {
  const root = join(world.project, dir);
  mkdirSync(root, { recursive: true });
  for (const [relative, content] of Object.entries(files)) {
    const path = join(root, relative);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}

function skill(body: string, name = "alpha"): Record<string, string> {
  return { "SKILL.md": `---\nname: ${name}\ndescription: 测试技能\n---\n\n${body}` };
}

test("lint 对合法技能退出 0，斜杠命令不误报为绝对路径", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeSkill(world, "alpha", skill("收尾审查一律走 /my-code-review，上游写的是 /code-review。\n"));

  const result = world.run(["lint", join(world.project, "alpha")]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /通过/);
});

test("lint 命中绝对路径：退出 1 并给出文件与行号", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeSkill(world, "alpha", skill("第一行。\n脚本在 D:\\DevelopTools\\mine\\foo.py\n"));

  const result = world.run(["lint", join(world.project, "alpha")]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /SKILL.md:7/);
  assert.match(result.stderr, /绝对路径/);
});

test("lint 命中本机专属路径", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeSkill(world, "alpha", skill("把规则放到 ~/.codebuddy/rules/ 下。\n"));

  const result = world.run(["lint", join(world.project, "alpha")]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /SKILL.md:6/);
  assert.match(result.stderr, /本机专属/);
});

test("lint 命中用户名与内网地址", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeSkill(world, "alpha", skill("仓库在 https://gitlab.internal/team/repo.git 。\n"));

  const result = world.run(["lint", join(world.project, "alpha")]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /SKILL.md:6/);
  assert.match(result.stderr, /内网|用户名/);
});

test("lint 命中密钥模式", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeSkill(world, "alpha", skill("OPENAI_API_KEY=sk-abcdef0123456789abcdef\n"));

  const result = world.run(["lint", join(world.project, "alpha")]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /SKILL.md:6/);
  assert.match(result.stderr, /密钥/);
});

test("lint 命中缺 frontmatter", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeSkill(world, "alpha", { "SKILL.md": "没有 frontmatter 的技能。\n" });

  const result = world.run(["lint", join(world.project, "alpha")]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /SKILL\.md:1/);
  assert.match(result.stderr, /frontmatter/);
});

test("lint 命中 frontmatter 缺 description", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeSkill(world, "alpha", { "SKILL.md": "---\nname: alpha\n---\n\n正文。\n" });

  const result = world.run(["lint", join(world.project, "alpha")]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /description/);
});

test("lint 命中 name 与目录名不一致", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeSkill(world, "alpha", skill("正文。\n", "beta"));

  const result = world.run(["lint", join(world.project, "alpha")]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /SKILL\.md:2/);
  assert.match(result.stderr, /name/);
});

test("lint 目录里没有 SKILL.md 也算失败", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeSkill(world, "alpha", { "notes.txt": "只有笔记。\n" });

  const result = world.run(["lint", join(world.project, "alpha")]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /SKILL\.md/);
});

test("lint 未知参数是用法错误 2，缺少路径也是 2", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeSkill(world, "alpha", skill("正文。\n"));

  const flag = world.run(["lint", join(world.project, "alpha"), "--force"]);
  const missing = world.run(["lint"]);

  assert.equal(flag.code, 2);
  assert.equal(missing.code, 2);
});

test("lint --json 把违规写成结构化输出", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeSkill(world, "alpha", skill("脚本在 D:\\DevelopTools\\mine\\foo.py\n"));

  const result = world.run(["--json", "lint", join(world.project, "alpha")]);

  assert.equal(result.code, 1);
  const doc = JSON.parse(result.stdout) as {
    ok: boolean;
    violations: Array<{ rule: string; file: string; line: number }>;
  };
  assert.equal(doc.ok, false);
  assert.equal(doc.violations.length, 1);
  assert.equal(doc.violations[0]?.file, "SKILL.md");
  assert.equal(doc.violations[0]?.line, 6);
  assert.equal(typeof doc.violations[0]?.rule, "string");
});

test("lint 按 forks/<name>@<variant> 的 @ 前那截校验 name", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  writeSkill(world, "teach@custom", skill("教与学。\n", "teach"));

  const result = world.run(["lint", join(world.project, "teach@custom")]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /通过/);
});
