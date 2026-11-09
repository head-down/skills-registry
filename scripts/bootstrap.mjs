import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "用法：node scripts/bootstrap.mjs [--dry-run] [--force] [--no-sync]";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(process.env.SKILLS_REPO_ROOT ?? join(scriptDir, ".."));
const home = process.env.HOME || process.env.USERPROFILE || homedir();
const configPath = join(home, ".codebuddy", ".skills", "config.json");
const binDir = join(home, ".local", "bin");
const cliPath = join(repoRoot, "dist", "cli.js");
const scriptsDir = join(repoRoot, "scripts");

const KNOWN = new Set(["--dry-run", "--force", "--no-sync"]);
const argv = process.argv.slice(2);
const unknown = argv.filter((arg) => !KNOWN.has(arg));
if (unknown.length > 0) {
  process.stderr.write(`bootstrap: 未知参数 ${unknown.join(" ")}\n${USAGE}\n`);
  process.exit(2);
}
const dryRun = argv.includes("--dry-run");
const force = argv.includes("--force");
const noSync = argv.includes("--no-sync");

const say = (line = "") => process.stdout.write(`${line}\n`);

function fail(message, hint) {
  process.stderr.write(`bootstrap: ${message}\n`);
  if (hint) process.stderr.write(`${hint}\n`);
  process.exit(1);
}

function normalize(path) {
  const abs = resolve(path);
  return process.platform === "win32" ? abs.replace(/\\/g, "/").toLowerCase() : abs;
}

function toPosix(path) {
  return path.replace(/\\/g, "/");
}

const major = Number(process.versions.node.split(".")[0]);
if (!(major >= 22)) {
  fail(`需要 Node ≥ 22，当前 ${process.versions.node}`, "升级 Node 后重跑本命令。");
}

if (!existsSync(join(repoRoot, "package.json"))) {
  fail(
    `找不到中心仓：${toPosix(repoRoot)}`,
    "在克隆下来的 skills-registry 仓库里运行，或用 SKILLS_REPO_ROOT 指向它。",
  );
}

// 本机配置是全机唯一指针：绝不静默改指向，改指向要 --force。
let existing = null;
let malformed = false;
if (existsSync(configPath)) {
  try {
    existing = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    malformed = true;
  }
}
const existingRegistry =
  existing !== null && typeof existing === "object" && typeof existing.registry === "string"
    ? existing.registry
    : null;
const sameRegistry = existingRegistry !== null && normalize(existingRegistry) === normalize(repoRoot);

if (malformed && !force) {
  fail(`本机配置无法解析：${toPosix(configPath)}`, "修好 JSON，或加 --force 覆盖（坏文件里的内容读不回来）。");
}
if (existingRegistry !== null && !sameRegistry && !force) {
  fail(
    `本机配置已指向另一个中心仓：${existingRegistry}`,
    `这次要接的是 ${toPosix(repoRoot)}。确认改指向就加 --force（其它字段保留）。`,
  );
}

const needInstall = force || !existsSync(join(repoRoot, "node_modules"));
const hasHooks = existsSync(join(repoRoot, ".githooks"));
const installArgs = existsSync(join(repoRoot, "package-lock.json")) ? ["ci"] : ["install"];

const steps = [
  { text: needInstall ? `依赖   npm ${installArgs.join(" ")}` : "依赖   已安装，跳过", run: needInstall },
  { text: "构建   node scripts/build.mjs", run: true },
  { text: "启动器 node scripts/install-shims.mjs", run: true },
  { text: "钩子   git config core.hooksPath .githooks", run: hasHooks },
  {
    text: sameRegistry ? `配置   已指向本仓库，跳过（${toPosix(configPath)}）` : `配置   写入 ${toPosix(configPath)}`,
    run: !sameRegistry,
  },
  { text: "盘点   status --json", run: true },
  { text: noSync ? "投射   跳过（--no-sync）" : "投射   sync（有 drifted 时自动跳过）", run: !noSync },
];

say(`中心仓 ${toPosix(repoRoot)}`);
say(`本机   ${toPosix(home)}`);
say("");

if (dryRun) {
  steps.forEach((step, index) => say(`${index + 1}. ${step.text}`));
  say("");
  say("--dry-run：未写盘、未装依赖、未投射。");
  process.exit(0);
}

function run(command, args, label, options = {}) {
  const isWin = process.platform === "win32";
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    stdio: "inherit",
    shell: isWin && command === "npm.cmd",
    ...options,
  });
  if (result.error) fail(`${label}失败：${result.error.message}`);
  if ((result.status ?? 1) !== 0) {
    fail(`${label}失败（退出码 ${result.status ?? `信号 ${result.signal}`}）`, "修掉上面的报错后重跑本命令。");
  }
}

function writeConfig() {
  const next = existing !== null && typeof existing === "object" && !Array.isArray(existing) ? { ...existing } : {};
  next.registry = toPosix(repoRoot);
  if (typeof next.targets !== "object" || next.targets === null || Array.isArray(next.targets)) {
    next.targets = { "codebuddy-global": "~/.codebuddy/skills" };
  }
  if (typeof next.active_forks !== "object" || next.active_forks === null || Array.isArray(next.active_forks)) {
    next.active_forks = {};
  }
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`);
}

function readStatus() {
  const result = spawnSync(process.execPath, [cliPath, "status", "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if ((result.status ?? 1) !== 0) {
    fail(`status 失败：${(result.stderr ?? "").trim()}`);
  }
  return JSON.parse(result.stdout);
}

// git bash 的 HOME 是 /c/Users/x，注册表与 homedir() 给的是 C:/Users/x。
function winHome(path) {
  const mounted = /^\/([a-z])\/(.*)$/i.exec(path);
  return mounted ? mounted[1].toUpperCase() + ":/" + mounted[2] : path;
}

/** 把目录写进 Windows 用户 PATH：幂等，不用 setx（它会展开系统 PATH 并被 1024 字符截断）。 */
function ensureUserPath(dir) {
  const quoted = dir.replace(/'/g, "''");
  const script = [
    "$bin = '" + quoted + "'",
    "$cur = [Environment]::GetEnvironmentVariable('Path', 'User')",
    "if ($cur -notlike \"*$bin*\") { [Environment]::SetEnvironmentVariable('Path', \"$bin;$cur\", 'User') }",
    "[Environment]::GetEnvironmentVariable('Path', 'User') -like \"*$bin*\"",
  ].join("; ");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" });
  return (result.stdout ?? "").trim().toLowerCase() === "true";
}

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

for (const step of steps) {
  say(`→ ${step.text}`);
  if (!step.run) continue;
  if (step.text.startsWith("依赖")) run(npmCmd, installArgs, "安装依赖");
  if (step.text.startsWith("构建")) run(process.execPath, [join(scriptsDir, "build.mjs")], "构建");
  if (step.text.startsWith("启动器")) run(process.execPath, [join(scriptsDir, "install-shims.mjs")], "生成启动器");
  if (step.text.startsWith("钩子")) run("git", ["config", "core.hooksPath", ".githooks"], "启用仓钩子");
  if (step.text.startsWith("配置")) writeConfig();
  if (step.text.startsWith("盘点")) {
    const summary = readStatus().summary ?? {};
    say(
      `  clean ${summary.clean ?? 0}，drifted ${summary.drifted ?? 0}，missing ${summary.missing ?? 0}，orphans ${summary.orphans ?? 0}`,
    );
    if (!noSync) {
      const drifted = summary.drifted ?? 0;
      if (drifted > 0) {
        say(`  跳过投射：${drifted} 个技能的部署副本有本地改动。先定留哪份（collect 收回 / restore 丢弃），再手动 skills sync。`);
      }
    }
  }
}

const summary = noSync ? null : readStatus().summary ?? {};
if (!noSync && (summary?.drifted ?? 0) === 0) {
  say("→ 投射   sync");
  run(process.execPath, [cliPath, "sync"], "sync");
}

say("");
say("接入完成。日常两条命令：");
say("  skills status   盘点（只读，不联网）");
say("  skills sync     对齐站点");

const pathParts = (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":");
const onPath = pathParts.some((part) => part.length > 0 && normalize(part) === normalize(binDir));
if (!onPath) {
  say("");
  say(`${toPosix(binDir)} 还不在 PATH 上。`);
  if (process.platform === "win32") {
    // 只在真实主目录下改用户 PATH：测试与 --dry-run 用的是临时 HOME，不能碰真机设置。
    if (normalize(winHome(home)) === normalize(homedir()) && ensureUserPath(binDir)) {
      say("  已写入用户 PATH，新开终端生效。");
    } else {
      say("  没有自动写入，手工执行这三行（PowerShell）：");
      say('    $bin = "$env:USERPROFILE\\.local\\bin"');
      say("    $cur = [Environment]::GetEnvironmentVariable('Path', 'User')");
      say('    if ($cur -notlike "*$bin*") { [Environment]::SetEnvironmentVariable(\'Path\', "$bin;$cur", \'User\') }');
    }
  }
  say("  本终端立刻可用（当前进程读不到刚写入的值）：");
  say('    export PATH="' + toPosix(binDir) + ':$PATH"');
}
