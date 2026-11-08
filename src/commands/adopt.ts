import type { Command } from "./types.js";
import { parseFlags, type FlagSpec } from "../lib/args.js";
import { runAdopt } from "../lib/adopt.js";
import { EXIT_OK, UsageError } from "../lib/errors.js";
import { homeDir } from "../lib/home.js";
import { stringifyJson } from "../lib/json.js";

const FLAGS: FlagSpec = {
  booleans: ["shadow", "no-bind", "json"],
  strings: ["to", "as", "upstream", "pinned", "why"],
};

export const command: Command = {
  name: "adopt",
  summary: "把项目技能升格为中心仓资产（先过 lint，再入库并改写项目声明）",
  flags: FLAGS,
  run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, FLAGS);
    const source = positionals[0];
    if (source === undefined) throw new UsageError("adopt 需要一个技能目录：skills adopt <path> --to <去处>");
    if (positionals.length > 1) throw new UsageError(`adopt 一次只采纳一个技能：${positionals.join(" ")}`);
    const to = flags.to;
    if (typeof to !== "string") {
      throw new UsageError("adopt 需要 --to public | projects/<name> | vendor/<pack>");
    }

    const asJson = json || flags.json === true;
    const run = runAdopt({
      home: homeDir(),
      cwd: process.cwd(),
      source,
      to,
      as: typeof flags.as === "string" ? flags.as : undefined,
      shadow: flags.shadow === true,
      noBind: flags["no-bind"] === true,
      upstream: typeof flags.upstream === "string" ? flags.upstream : undefined,
      pinned: typeof flags.pinned === "string" ? flags.pinned : undefined,
      why: typeof flags.why === "string" ? flags.why : undefined,
    });

    for (const line of run.warnings) process.stderr.write(`${line}\n`);
    if (asJson) {
      process.stdout.write(stringifyJson(run.doc));
    } else {
      if (run.diff.trim().length > 0) process.stdout.write(run.diff.endsWith("\n") ? run.diff : `${run.diff}\n`);
      process.stdout.write(`${run.human}\n`);
    }
    return EXIT_OK;
  },
};
