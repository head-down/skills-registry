#!/usr/bin/env node
import { COMMANDS } from "./commands/index.js";
import type { Command } from "./commands/types.js";
import { describeFlags, type FlagSpec } from "./lib/args.js";
import { CliError, EXIT_FAILURE, EXIT_OK, EXIT_USAGE, UsageError } from "./lib/errors.js";
import { stringifyJson } from "./lib/json.js";
import { buildInfo, versionLine } from "./version.js";

const HELP = `skills — CodeBuddy 技能资产库 CLI

用法：skills <命令> [选项]

命令：
${COMMANDS.map((command) => `  ${command.name.padEnd(12)}${command.summary}`).join("\n")}

全局选项：
  -h, --help     显示本帮助
  -V, --version  打印构建号与构建时间
      --json     机器可读输出（stdout 只含 JSON）

单个命令的选项：skills <命令> --help

退出码：0 成功或用户主动中止；1 失败或阻断；2 用法错误。
`;

/** 单个命令的帮助：用法、说明、选项。选项全部取自命令的 flags 规格。 */
function commandHelp(command: Command): string {
  const lines = [
    `skills ${command.name} [选项]`,
    `  ${command.summary}`,
    "",
    "选项：",
    ...describeFlags(command.flags).map((line) => `  ${line}`),
    "  -h, --help    显示本命令帮助",
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * `-h` / `--help` 出现在任何位置都算要帮助，除非它是某个取值选项的值
 * （`--reason --help` 里的 --help 是理由文本）。
 */
function wantsHelp(argv: readonly string[], spec: FlagSpec): boolean {
  const aliases = spec.aliases ?? {};
  const strings = new Set(spec.strings ?? []);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) break;
    if (token === "-h" || token === "--help") return true;
    if (!token.startsWith("-") || token === "-") continue;
    const bare = token.startsWith("--") ? token.slice(2) : token.slice(1);
    const separator = bare.indexOf("=");
    const rawName = separator === -1 ? bare : bare.slice(0, separator);
    if (strings.has(aliases[rawName] ?? rawName)) index += 1;
  }
  return false;
}

interface GlobalFlags {
  help: boolean;
  version: boolean;
  json: boolean;
}

function parseGlobalFlags(argv: readonly string[]): { flags: GlobalFlags; rest: string[] } {
  const flags: GlobalFlags = { help: false, version: false, json: false };
  let index = 0;

  while (index < argv.length) {
    const token = argv[index];
    if (token === undefined || !token.startsWith("-") || token === "-") break;
    if (token === "--json") {
      flags.json = true;
    } else if (token === "--help" || token === "-h") {
      flags.help = true;
    } else if (token === "--version" || token === "-V") {
      flags.version = true;
    } else {
      throw new UsageError(`未知全局选项 ${token}`);
    }
    index += 1;
  }

  return { flags, rest: argv.slice(index) };
}

async function main(argv: string[]): Promise<number> {
  const { flags, rest } = parseGlobalFlags(argv);

  if (flags.help) {
    process.stdout.write(HELP);
    return EXIT_OK;
  }

  if (flags.version) {
    process.stdout.write(flags.json ? stringifyJson(buildInfo()) : `${versionLine()}\n`);
    return EXIT_OK;
  }

  const name = rest[0];
  if (name === undefined) {
    process.stderr.write(HELP);
    return EXIT_USAGE;
  }

  const command = COMMANDS.find((candidate) => candidate.name === name);
  if (command === undefined) {
    process.stderr.write(`skills: 未知命令 "${name}"。可用命令见 skills --help。\n`);
    return EXIT_USAGE;
  }

  const commandArgv = rest.slice(1);
  if (wantsHelp(commandArgv, command.flags)) {
    process.stdout.write(commandHelp(command));
    return EXIT_OK;
  }

  try {
    return await command.run({ argv: commandArgv, json: flags.json });
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`skills: ${error.message}\n\n${commandHelp(command)}`);
    return error.exitCode;
  }
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    if (error instanceof CliError) {
      process.stderr.write(`skills: ${error.message}\n`);
      process.exitCode = error.exitCode;
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`skills: 内部错误：${message}\n`);
    process.exitCode = EXIT_FAILURE;
  });
