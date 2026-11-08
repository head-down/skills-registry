import { join } from "node:path";
import type { Command } from "./types.js";
import { parseFlags, type FlagSpec } from "../lib/args.js";
import { EXIT_OK, UsageError } from "../lib/errors.js";
import { homeDir } from "../lib/home.js";
import { stringifyJson, writeJsonFile } from "../lib/json.js";
import { computeStatus } from "../lib/status.js";
import { versionLine } from "../version.js";

const FLAGS: FlagSpec = { booleans: ["json"] };

export const command: Command = {
  name: "status",
  summary: "只读盘点本机技能状态并落盘 status.json",
  flags: FLAGS,
  run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, FLAGS);
    if (positionals.length > 0) {
      throw new UsageError(`status 不接受位置参数：${positionals.join(" ")}`);
    }

    const run = computeStatus({ cwd: process.cwd(), home: homeDir() });
    const text = stringifyJson(run.doc);
    for (const dir of run.writeDirs) writeJsonFile(join(dir, "status.json"), run.doc);

    for (const line of run.warnings) process.stderr.write(`${line}\n`);

    if (json || flags.json === true) {
      process.stdout.write(text);
    } else {
      process.stdout.write(`${versionLine()}\n${run.human}\n`);
    }
    return EXIT_OK;
  },
};
