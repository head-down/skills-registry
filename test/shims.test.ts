import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld, REPO_ROOT, SHIM_SCRIPT } from "./helpers/world.js";

function binDir(world: ReturnType<typeof createWorld>): string {
  return join(world.home, ".local", "bin");
}

function posixBash(): string | null {
  const probe = spawnSync("bash", ["-c", "exit 0"], { encoding: "utf8" });
  return probe.status === 0 ? "bash" : null;
}

test("npm run shim 在用户级 bin 目录生成两个薄壳，写死仓库绝对路径", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const result = world.runNode(SHIM_SCRIPT, []);

  assert.equal(result.code, 0, result.stderr);
  const sh = join(binDir(world), "skills");
  const cmd = join(binDir(world), "skills.cmd");
  assert.ok(existsSync(sh), "缺少 POSIX 薄壳");
  assert.ok(existsSync(cmd), "缺少 cmd 薄壳");

  const cli = join(REPO_ROOT, "dist", "cli.js");
  assert.ok(readFileSync(sh, "utf8").includes(cli.replace(/\\/g, "/")));
  assert.ok(readFileSync(cmd, "utf8").includes(cli));
});

test("重复生成启动器字节一致", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  assert.equal(world.runNode(SHIM_SCRIPT, []).code, 0);
  const firstSh = readFileSync(join(binDir(world), "skills"), "utf8");
  const firstCmd = readFileSync(join(binDir(world), "skills.cmd"), "utf8");

  assert.equal(world.runNode(SHIM_SCRIPT, []).code, 0);

  assert.equal(readFileSync(join(binDir(world), "skills"), "utf8"), firstSh);
  assert.equal(readFileSync(join(binDir(world), "skills.cmd"), "utf8"), firstCmd);
});

test("薄壳能代替 CLI 运行", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  const bash = posixBash();
  if (!bash) {
    t.skip("环境里没有可用的 bash");
    return;
  }
  assert.equal(world.runNode(SHIM_SCRIPT, []).code, 0);

  const shim = join(binDir(world), "skills");
  const probe = spawnSync(bash, ["-c", 'test -f "$0"', shim], { encoding: "utf8" });
  if (probe.status !== 0) {
    t.skip("bash 访问不到该路径（例如 WSL）");
    return;
  }

  const result = spawnSync(bash, [shim, "--version"], {
    env: world.env(),
    encoding: "utf8",
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^skills [0-9a-f]{7} /);
});

test("构建产物缺失时薄壳给出可执行的修复提示而不是堆栈", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());
  const bash = posixBash();
  if (!bash) {
    t.skip("环境里没有可用的 bash");
    return;
  }

  const emptyRepo = join(world.root, "repo-without-dist");
  mkdirSync(emptyRepo, { recursive: true });
  const generated = world.runNode(SHIM_SCRIPT, [], {
    env: world.env({ SKILLS_REPO_ROOT: emptyRepo }),
  });
  assert.equal(generated.code, 0, generated.stderr);

  const shim = join(binDir(world), "skills");
  const probe = spawnSync(bash, ["-c", 'test -f "$0"', shim], { encoding: "utf8" });
  if (probe.status !== 0) {
    t.skip("bash 访问不到该路径（例如 WSL）");
    return;
  }

  const result = spawnSync(bash, [shim, "--version"], {
    env: world.env(),
    encoding: "utf8",
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /npm run build/);
  assert.doesNotMatch(result.stderr, /\n\s+at\s/);
});
