import type { FlagSpec } from "../lib/args.js";

export interface CommandContext {
  /** 去掉命令名之后的参数。 */
  argv: string[];
  /** --json：stdout 只允许输出 JSON。 */
  json: boolean;
}

export interface Command {
  name: string;
  /** 帮助里的一行说明。 */
  summary: string;
  /** 本命令接受的选项：`--help` 与用法提示都由它渲染，不另写一份。 */
  flags: FlagSpec;
  run(context: CommandContext): number | Promise<number>;
}
