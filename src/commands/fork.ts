import type { Command } from "./types.js";
import { parseFlags, type FlagSpec } from "../lib/args.js";
import { EXIT_OK, UsageError } from "../lib/errors.js";
import { runFork } from "../lib/fork.js";
import { homeDir } from "../lib/home.js";
import { stringifyJson } from "../lib/json.js";

const FLAGS: FlagSpec = {
  booleans: ["project", "json"],
  strings: ["as", "from"],
};

export const command: Command = {
  name: "fork",
  summary: "把一份技能升格成自有变体（有覆盖层时一并升格并删除记录）",
  flags: FLAGS,
  run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, FLAGS);
    const name = positionals[0];
    if (name === undefined) {
      throw new UsageError("fork 需要一个技能名：skills fork <name> --as <variant>");
    }
    if (positionals.length > 1) {
      throw new UsageError(`fork 一次只处理一个技能：${positionals.join(" ")}`);
    }
    const variant = flags.as;
    if (typeof variant !== "string" || variant.length === 0) {
      throw new UsageError("fork 需要 --as <variant>：变体名决定 forks/<name>@<variant> 的目录名");
    }

    const run = runFork({
      home: homeDir(),
      cwd: process.cwd(),
      name,
      variant,
      project: flags.project === true,
      from: typeof flags.from === "string" ? flags.from : undefined,
    });

    for (const line of run.warnings) process.stderr.write(`${line}\n`);
    process.stdout.write(json || flags.json === true ? stringifyJson(run.doc) : `${run.human}\n`);
    return EXIT_OK;
  },
};
