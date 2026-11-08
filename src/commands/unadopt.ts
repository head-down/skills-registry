import { readSync } from "node:fs";
import { parseFlags, type FlagSpec } from "../lib/args.js";
import { EXIT_OK, UsageError } from "../lib/errors.js";
import { homeDir } from "../lib/home.js";
import { stringifyJson } from "../lib/json.js";
import { runUnadopt, type Confirmation } from "../lib/unadopt.js";
import type { Command } from "./types.js";

const FLAGS: FlagSpec = {
  booleans: ["yes", "no-restore", "json"],
  strings: ["why"],
};

export const command: Command = {
  name: "unadopt",
  summary: "撤销一次采纳：还原项目副本、删部署与中心仓目录，一个 commit",
  flags: FLAGS,
  run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, FLAGS);
    const [name] = positionals;
    if (name === undefined || positionals.length !== 1) {
      throw new UsageError("unadopt 需要且只需要一个技能名：unadopt <name> [--yes] [--no-restore]");
    }

    const asJson = json || flags.json === true;
    const yes = flags.yes === true;

    const run = runUnadopt({
      home: homeDir(),
      cwd: process.cwd(),
      name,
      noRestore: flags["no-restore"] === true,
      why: typeof flags.why === "string" ? flags.why : undefined,
      confirm: (plan): Confirmation => {
        // --json 时计划是人类文案，走 stderr，stdout 只留 JSON。
        const stream = asJson ? process.stderr : process.stdout;
        stream.write(plan.endsWith("\n") ? plan : `${plan}\n`);
        if (yes) return "yes";
        if (process.stdin.isTTY !== true) return "unavailable";
        return askYesNo("确认执行？[y/N] ") ? "yes" : "no";
      },
    });

    for (const line of run.warnings) process.stderr.write(`${line}\n`);
    process.stdout.write(asJson ? stringifyJson(run.doc) : `${run.human}\n`);
    return EXIT_OK;
  },
};

/** 一次确认：读一行，只有 y / yes 算同意；EOF 按不同意处理。 */
function askYesNo(question: string): boolean {
  process.stderr.write(question);
  const buffer = Buffer.alloc(1);
  let answer = "";
  for (;;) {
    let read = 0;
    try {
      read = readSync(0, buffer, 0, 1, null);
    } catch {
      // 读不到 stdin 一律当作「非交互」，按拒绝处理，绝不猜用户意图。
      return false;
    }
    if (read === 0) break;
    const char = buffer.toString("utf8");
    if (char === "\n" || char === "\r") break;
    answer += char;
  }
  return /^y(es)?$/iu.test(answer.trim());
}
