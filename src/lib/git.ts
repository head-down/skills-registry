import { spawnSync } from "node:child_process";
import { CliError } from "./errors.js";

export interface GitResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface GitOptions {
  /** 超时后 git 被杀死，返回 error「超时」；网络命令必须带。 */
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface GitAttempt {
  ok: boolean;
  status: number | null;
  stdout: string;
  stderr: string;
  /** 进程没能跑起来或超时时的原因；正常退出为 null。 */
  error: string | null;
}

/**
 * 不抛错的 git 调用：网络命令（ls-remote / clone）要能拿到「查不到」而不是异常。
 * 统一关闭交互式凭据提示，避免在无终端环境卡住。
 */
export function tryGit(args: readonly string[], cwd: string, options: GitOptions = {}): GitAttempt {
  const result = spawnSync("git", [...args], {
    cwd,
    encoding: "utf8",
    timeout: options.timeoutMs,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
      SSH_ASKPASS: "",
      ...options.env,
    },
  });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      status: null,
      stdout: "",
      stderr: "",
      error: code === "ETIMEDOUT" ? "超时" : result.error.message,
    };
  }
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: null,
  };
}

/** 需要原样字节时（例如取出二进制技能文件）用这个。 */
export function runGitBuffer(args: readonly string[], cwd: string): Buffer {
  const result = spawnSync("git", [...args], { cwd });
  if (result.error) throw new CliError(`无法执行 git：${result.error.message}`);
  if (result.status !== 0) {
    throw new CliError(`git ${args.join(" ")} 失败：${result.stderr.toString("utf8").trim()}`);
  }
  return result.stdout;
}

/** 在指定目录跑一条 git 命令，从不抛出非零退出，由调用方判定。 */
export function runGit(args: readonly string[], cwd: string): GitResult {
  const result = tryGit(args, cwd);
  if (result.status === null) {
    throw new CliError(`无法执行 git：${result.error ?? "未知错误"}`);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

export function isGitRepository(cwd: string): boolean {
  const result = runGit(["rev-parse", "--is-inside-work-tree"], cwd);
  return result.status === 0 && result.stdout.trim() === "true";
}

export function isWorkingTreeClean(cwd: string): boolean {
  const result = runGit(["status", "--porcelain"], cwd);
  return result.status === 0 && result.stdout.trim() === "";
}

export function fullHeadSha(cwd: string): string | null {
  const result = runGit(["rev-parse", "HEAD"], cwd);
  return result.status === 0 ? result.stdout.trim() : null;
}

export function shortHeadSha(cwd: string): string | null {
  const result = runGit(["rev-parse", "--short=7", "HEAD"], cwd);
  return result.status === 0 ? result.stdout.trim() : null;
}

/**
 * 会改中心仓的命令（adopt / unadopt / upgrade）的统一前置条件：
 * 是 git 仓库且工作区干净，否则拒绝执行并说明原因。
 */
export function requireCleanRegistry(cwd: string): void {
  if (!isGitRepository(cwd)) {
    throw new CliError(`中心仓不是 git 仓库：${cwd}`);
  }
  if (!isWorkingTreeClean(cwd)) {
    throw new CliError(`中心仓工作区不干净，请先提交或丢弃改动：${cwd}`);
  }
}
