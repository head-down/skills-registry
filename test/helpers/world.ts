import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SUPPORT_DIR = dirname(fileURLToPath(import.meta.url));

/** 编译后的 CLI 入口；测试只通过它观察行为。 */
export const REPO_ROOT = resolve(SUPPORT_DIR, "../../..");
export const CLI_PATH = join(REPO_ROOT, "dist", "cli.js");
export const SHIM_SCRIPT = join(REPO_ROOT, "scripts", "install-shims.mjs");

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface World {
  /** 本次测试独占的临时根目录。 */
  root: string;
  /** 临时用户主目录：全局站点、元数据目录、取件缓存、bin 目录都在其中。 */
  home: string;
  /** 临时中心仓，已 git init 且有干净基线提交。 */
  registry: string;
  /** 临时项目目录。 */
  project: string;
  /** 本地 git 仓库充当上游，带 v1.0.0 / v1.1.0 两个 tag。 */
  upstream: string;
  /** 以子进程方式运行编译后的 CLI。 */
  run(args: string[], options?: RunOptions): RunResult;
  /** 运行 CLI 并把 stdout 直接写进文件，用于断言落盘字节。 */
  runToFile(args: string[], filePath: string, options?: RunOptions): RunResult;
  /** 运行任意 node 脚本（构建期脚本同样按进程边界对待）。 */
  runNode(script: string, args: string[], options?: RunOptions): RunResult;
  /** 子进程环境变量：HOME 与 USERPROFILE 都指向临时主目录。 */
  env(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  /** 删除整个临时世界。 */
  dispose(): void;
}

function git(cwd: string, args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (result.error) throw new Error(`无法执行 git：${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} 失败（${cwd}）：${result.stderr}`);
  }
  return result.stdout ?? "";
}

function initGitRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.invalid"]);
  git(dir, ["config", "user.name", "skills-cli test"]);
}

function commitAll(dir: string, message: string): void {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message]);
}

/**
 * Windows 上子进程（git / CLI）刚退出时，目录句柄可能还没完全释放，
 * 紧接着 rmdir 会短暂 EBUSY。这里只对 EBUSY 多等一会儿，超过预算仍抛错，
 * 不掩盖真正的文件泄漏。
 */
function removeTree(dir: string): void {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      return;
    } catch (error) {
      const busy = (error as NodeJS.ErrnoException).code === "EBUSY";
      if (!busy || Date.now() > deadline) throw error;
      // 同步 sleep：测试清理是同步流程，不值得为此改成异步。
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}

/** 建一个完全隔离的世界：临时 HOME、临时中心仓、临时项目、本地 git 上游。 */
export function createWorld(): World {
  const root = mkdtempSync(join(tmpdir(), "skills-cli-test-"));
  const home = join(root, "home");
  const registry = join(root, "registry");
  const project = join(root, "project");
  const upstream = join(root, "upstream");

  mkdirSync(home, { recursive: true });
  mkdirSync(project, { recursive: true });

  initGitRepo(registry);
  writeFileSync(join(registry, "README.md"), "# registry\n");
  commitAll(registry, "chore: baseline");

  initGitRepo(upstream);
  mkdirSync(join(upstream, "skills", "demo"), { recursive: true });
  writeFileSync(
    join(upstream, "skills", "demo", "SKILL.md"),
    "---\nname: demo\ndescription: 演示技能\n---\n\n第一版。\n",
  );
  commitAll(upstream, "feat: demo v1.0.0");
  git(upstream, ["tag", "v1.0.0"]);
  writeFileSync(
    join(upstream, "skills", "demo", "SKILL.md"),
    "---\nname: demo\ndescription: 演示技能\n---\n\n第二版。\n",
  );
  commitAll(upstream, "feat: demo v1.1.0");
  git(upstream, ["tag", "v1.1.0"]);

  // 测试里绝不能弹凭据窗口：夹具用 https://github.com/acme/skills 这个不存在的仓，
  // 系统级 credential.helper（Git Credential Manager）会为它反复弹 GUI，且弹了也永远成功不了。
  // GIT_CONFIG_* 的优先级最高，把 credential.helper 置空即清空 helper 列表；
  // 再叠加 GIT_TERMINAL_PROMPT=0 与 GCM_INTERACTIVE=never，git 只能立即失败。
  const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    SKILLS_REPO_ROOT: REPO_ROOT,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    // 夹具上游的 https://github.com/... 一律改写成不存在的本地路径：不走网络、立即失败，
    // 也就不会留下挂住的孙进程把临时目录钉住（Windows 上表现为 dispose 的 EPERM）。
    GIT_CONFIG_KEY_1: "url.file:///nonexistent-skills-fixture.insteadOf",
    GIT_CONFIG_VALUE_1: "https://github.com/",
    // 兜底：万一还有别的 URL 形式漏网，超时压到 1.5s，别让一条测试挂几十秒。
    SKILLS_UPSTREAM_TIMEOUT_MS: "1500",
    ...extra,
  });

  const spawn = (script: string, args: string[], options: RunOptions = {}) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd: options.cwd ?? registry,
      env: options.env ?? env(),
      encoding: "utf8",
    });

  return {
    root,
    home,
    registry,
    project,
    upstream,
    env,
    run(args, options = {}) {
      const result = spawn(CLI_PATH, args, options);
      return {
        code: result.status ?? 1,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
      };
    },
    runToFile(args, filePath, options = {}) {
      const fd = openSync(filePath, "w");
      try {
        const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
          cwd: options.cwd ?? registry,
          env: options.env ?? env(),
          stdio: ["ignore", fd, "pipe"],
          encoding: "utf8",
        });
        return {
          code: result.status ?? 1,
          stdout: "",
          stderr: result.stderr ?? "",
        };
      } finally {
        closeSync(fd);
      }
    },
    runNode(script, args, options = {}) {
      const result = spawn(script, args, options);
      return {
        code: result.status ?? 1,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
      };
    },
    dispose() {
      removeTree(root);
    },
  };
}
