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
  run(context: CommandContext): number | Promise<number>;
}
