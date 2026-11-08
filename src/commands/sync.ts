import type { Command } from "./types.js";
import { parseFlags, type FlagSpec } from "../lib/args.js";
import { EXIT_FAILURE, EXIT_OK, UsageError } from "../lib/errors.js";
import { runSync } from "../lib/deploy.js";
import { homeDir } from "../lib/home.js";
import { stringifyJson } from "../lib/json.js";

const FLAGS: FlagSpec = {
  booleans: ["dry-run", "force", "json"],
};

export const command: Command = {
  name: "sync",
  summary: "把中心仓内容投射到站点（逐技能原子，覆盖前留快照）",
  flags: FLAGS,
  run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, FLAGS);
    if (positionals.length > 0) {
      throw new UsageError(`sync 不接受位置参数：${positionals.join(" ")}`);
    }

    const run = runSync({
      home: homeDir(),
      cwd: process.cwd(),
      dryRun: flags["dry-run"] === true,
      force: flags.force === true,
    });

    for (const line of run.warnings) process.stderr.write(`${line}\n`);

    if (json || flags.json === true) {
      process.stdout.write(stringifyJson(run.doc));
    } else {
      process.stdout.write(`${run.human}\n`);
    }
    return run.ok ? EXIT_OK : EXIT_FAILURE;
  },
};
