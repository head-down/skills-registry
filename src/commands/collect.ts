import type { Command } from "./types.js";
import { parseFlags } from "../lib/args.js";
import { EXIT_OK, UsageError } from "../lib/errors.js";
import { runCollect } from "../lib/collect.js";
import { homeDir } from "../lib/home.js";
import { stringifyJson } from "../lib/json.js";

export const command: Command = {
  name: "collect",
  summary: "把部署目录的改动收回中心仓（只对 fork / project 生效）",
  run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, {
      booleans: ["project", "json"],
    });
    if (positionals.length > 1) {
      throw new UsageError(`collect 最多接受一个技能名：${positionals.join(" ")}`);
    }

    const run = runCollect({
      home: homeDir(),
      cwd: process.cwd(),
      project: flags.project === true,
      name: positionals[0],
    });

    for (const line of run.warnings) process.stderr.write(`${line}\n`);
    process.stdout.write(json || flags.json === true ? stringifyJson(run.doc) : `${run.human}\n`);
    return EXIT_OK;
  },
};
