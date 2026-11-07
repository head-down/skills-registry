import type { Command } from "./types.js";
import { parseFlags } from "../lib/args.js";
import { EXIT_OK, UsageError } from "../lib/errors.js";
import { homeDir } from "../lib/home.js";
import { stringifyJson } from "../lib/json.js";
import { runRestore } from "../lib/restore.js";

export const command: Command = {
  name: "restore",
  summary: "用快照恢复部署目录，丢弃本地改动",
  run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, {
      strings: ["from"],
      booleans: ["json"],
    });
    const [name] = positionals;
    if (name === undefined || positionals.length !== 1) {
      throw new UsageError("restore 需要且只需要一个技能名：restore <name> [--from <snapshot>]");
    }

    const run = runRestore({
      home: homeDir(),
      cwd: process.cwd(),
      name,
      from: typeof flags.from === "string" ? flags.from : null,
    });

    process.stdout.write(json || flags.json === true ? stringifyJson(run.doc) : `${run.human}\n`);
    return EXIT_OK;
  },
};
