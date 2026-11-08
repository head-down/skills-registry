import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Command } from "./types.js";
import { parseFlags, type FlagSpec } from "../lib/args.js";
import { CliError, EXIT_FAILURE, EXIT_OK, UsageError } from "../lib/errors.js";
import { stringifyJson } from "../lib/json.js";
import { formatViolation, lintSkillDirectory } from "../lib/lint.js";
import { isDirectory } from "../lib/sites.js";

const FLAGS: FlagSpec = { booleans: ["json"] };

export const command: Command = {
  name: "lint",
  summary: "对技能目录跑机械检查（六类硬错，无跳过开关）",
  flags: FLAGS,
  run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, FLAGS);
    const target = positionals[0];
    if (target === undefined) {
      throw new UsageError("lint 需要一个技能目录路径：skills lint <path>");
    }
    if (positionals.length > 1) {
      throw new UsageError(`lint 一次只检查一个路径：${positionals.join(" ")}`);
    }
    const asJson = json || flags.json === true;
    const path = resolve(target);
    if (!existsSync(path)) throw new CliError(`路径不存在：${path}`);
    if (!isDirectory(path)) throw new CliError(`不是目录：${path}`);

    const result = lintSkillDirectory(path);
    if (asJson) {
      process.stdout.write(stringifyJson({
        ok: result.ok,
        path,
        violations: result.violations,
      }));
    } else if (result.ok) {
      process.stdout.write(`lint 通过：${path}\n`);
    } else {
      for (const violation of result.violations) {
        process.stderr.write(`${formatViolation(violation)}\n`);
      }
      process.stderr.write(`lint 未通过：${result.violations.length} 处问题（${path}）\n`);
    }
    return result.ok ? EXIT_OK : EXIT_FAILURE;
  },
};
