import type { Command } from "./types.js";
import { parseFlags, type FlagSpec } from "../lib/args.js";
import { EXIT_FAILURE, EXIT_OK, UsageError } from "../lib/errors.js";
import { homeDir } from "../lib/home.js";
import { stringifyJson } from "../lib/json.js";
import { runCheck } from "../lib/upstream.js";

const FLAGS: FlagSpec = { booleans: ["offline", "json"] };

export const command: Command = {
  name: "check",
  summary: "手动检查上游是否有更新（只问不改，失败即查不到）",
  flags: FLAGS,
  run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, FLAGS);
    if (positionals.length > 0) {
      throw new UsageError(`check 不接受位置参数：${positionals.join(" ")}`);
    }

    const run = runCheck({
      home: homeDir(),
      offline: flags.offline === true,
    });

    for (const result of run.results) {
      if (result.ok) continue;
      process.stderr.write(`上游检查失败：${result.pack} ${result.message}\n`);
    }

    if (json || flags.json === true) {
      process.stdout.write(stringifyJson(run.doc ?? { schema_version: 1, packs: {} }));
      return run.ok ? EXIT_OK : EXIT_FAILURE;
    }

    const head = flags.offline === true ? "上游检查（--offline，只读已有观测）" : "上游检查";
    const lines = [`${head}（${run.results.length} 个包）：`];
    for (const result of run.results) lines.push(`  ${result.pack.padEnd(20)}${result.message}`);
    process.stdout.write(`${lines.join("\n")}\n`);
    return run.ok ? EXIT_OK : EXIT_FAILURE;
  },
};
