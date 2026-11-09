import type { Command } from "./types.js";
import { parseFlags, type FlagSpec } from "../lib/args.js";
import { EXIT_OK, UsageError } from "../lib/errors.js";
import { runCollect } from "../lib/collect.js";
import { homeDir } from "../lib/home.js";
import { stringifyJson } from "../lib/json.js";

const FLAGS: FlagSpec = {
  booleans: ["project", "json", "dry-run", "replace", "all-sites"],
  strings: ["to", "reason"],
};

export const command: Command = {
  name: "collect",
  summary: "把部署目录的改动收回中心仓（fork / project，或收成覆盖层）",
  flags: FLAGS,
  run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, FLAGS);
    if (positionals.length > 1) {
      throw new UsageError(`collect 最多接受一个技能名：${positionals.join(" ")}`);
    }

    const to = flags.to;
    if (to !== undefined && to !== "override") {
      throw new UsageError(`--to 只接受 override（当前：${String(to)}）`);
    }
    const reason = typeof flags.reason === "string" ? flags.reason : undefined;
    if (to !== "override"
      && (reason !== undefined || flags["dry-run"] === true || flags.replace === true
        || flags["all-sites"] === true)) {
      throw new UsageError("--reason / --dry-run / --replace / --all-sites 只和 --to override 一起用");
    }
    if (to === "override" && positionals.length === 0) {
      throw new UsageError("collect --to override 需要技能名：skills collect <name> --to override --reason <理由>");
    }

    const run = runCollect({
      home: homeDir(),
      cwd: process.cwd(),
      project: flags.project === true,
      name: positionals[0],
      to: to === "override" ? "override" : undefined,
      reason,
      replace: flags.replace === true,
      dryRun: flags["dry-run"] === true,
      allSites: flags["all-sites"] === true,
    });

    for (const line of run.warnings) process.stderr.write(`${line}\n`);
    process.stdout.write(json || flags.json === true ? stringifyJson(run.doc) : `${run.human}\n`);
    return EXIT_OK;
  },
};
