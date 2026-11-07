import { spawnSync } from "node:child_process";
import { CliError } from "./errors.js";

export interface GitResult {
  status: number;
  stdout: string;
  stderr: string;
}

/** 在指定目录跑一条 git 命令，从不抛出非零退出，由调用方判定。 */
export function runGit(args: readonly string[], cwd: string): GitResult {
  const result = spawnSync("git", [...args], { cwd, encoding: "utf8" });
  if (result.error) {
    throw new CliError(`无法执行 git：${result.error.message}`);
  }
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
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
