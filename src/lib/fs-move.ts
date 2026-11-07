import { cpSync, renameSync, rmSync } from "node:fs";
import { basename } from "node:path";
import { CliError } from "./errors.js";

/**
 * 换入目录的两条平台事实：
 *
 * - 临时目录固定在 `<meta>/tmp`（家目录所在卷），站点目录可以落在任意卷：跨卷 rename 必抛
 *   EXDEV。此时退回复制 + 删除源；复制失败由 replaceDirectory 先清目标再回滚。
 * - 目标被删掉之后任何失败都会让站点空掉，所以调用方要能拿刚落的快照回滚。
 */

/**
 * 同卷 rename；跨卷（EXDEV）退回复制 + 删除源。其它错误原样抛出，由调用方决定回滚。
 *
 * SKILLS_TEST_RENAME_FAIL 只在测试里用：取值是 errno 名（EXDEV 走跨卷回退，
 * 其它值走失败 + 回滚），用来在进程边界稳定复现换入失败。生产不要设置。
 * 旧名 SKILLS_TEST_FAIL_RENAME 继续认，避免照旧文档手工验的人以为注入生效了。
 */
export function moveDirectory(from: string, to: string): void {
  try {
    const injected = process.env.SKILLS_TEST_RENAME_FAIL ?? process.env.SKILLS_TEST_FAIL_RENAME;
    if (injected !== undefined && injected.length > 0) {
      const error = new Error(`由 SKILLS_TEST_RENAME_FAIL=${injected} 注入的换入失败`);
      (error as NodeJS.ErrnoException).code = injected;
      throw error;
    }
    renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    try {
      cpSync(from, to, { recursive: true });
      rmSync(from, { recursive: true, force: true });
    } catch (copyError) {
      // 复制失败时目标可能只写了一半：交给 replaceDirectory 先清再回滚。
      throw new CliError(`跨盘复制失败（${(copyError as Error).message}）`);
    }
  }
}

export interface ReplaceDirectoryInput {
  /** 已渲染好、已校验过的临时目录，可能与 target 不同卷。 */
  tmp: string;
  /** 站点上的目标目录。 */
  target: string;
  /** 换入前刚落好的快照目录；没有既有部署时为 null。 */
  rollbackSource: string | null;
}

/**
 * 用 tmp 换入 target：先删 target，再 moveDirectory。
 *
 * 失败时：有快照就把内容放回 target 再抛 CliError；没有既有部署就如实说「站点保持为空」。
 * 建快照与清理 tmp 由调用方按自己的时机做，这里不代劳。
 */
export function replaceDirectory(input: ReplaceDirectoryInput): void {
  rmSync(input.target, { recursive: true, force: true });
  try {
    moveDirectory(input.tmp, input.target);
    return;
  } catch (error) {
    const reason = (error as Error).message;
    if (input.rollbackSource === null) {
      throw new CliError(`换入 ${input.target} 失败：${reason}；本次没有既有部署，站点保持为空`);
    }
    try {
      // 复制失败可能留下半份目录：先清干净再放回快照。
      rmSync(input.target, { recursive: true, force: true });
      cpSync(input.rollbackSource, input.target, { recursive: true });
    } catch (rollbackError) {
      throw new CliError(
        `换入 ${input.target} 失败：${reason}；从快照恢复也失败：${(rollbackError as Error).message}`,
      );
    }
    throw new CliError(
      `换入 ${input.target} 失败：${reason}；已从快照 ${basename(input.rollbackSource)} 恢复原部署`,
    );
  }
}
