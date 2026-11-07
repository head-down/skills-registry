import { EXIT_FAILURE } from "../lib/errors.js";
import type { Command } from "./types.js";

/** 已进入命令面但尚未实现的占位：明确提示并以 1 退出，不打印堆栈。 */
export function placeholderCommand(name: string, summary: string, ticket: string): Command {
  return {
    name,
    summary,
    run() {
      process.stderr.write(`skills: 命令 "${name}" 尚未实现（计划于 ${ticket}）。\n`);
      return EXIT_FAILURE;
    },
  };
}
