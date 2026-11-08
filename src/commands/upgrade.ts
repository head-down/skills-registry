import type { Command } from "./types.js";
import { parseFlags, type FlagSpec } from "../lib/args.js";
import { CliError, EXIT_FAILURE, EXIT_OK, UsageError } from "../lib/errors.js";
import { runSync } from "../lib/deploy.js";
import { requireCleanRegistry } from "../lib/git.js";
import { homeDir } from "../lib/home.js";
import { stringifyJson } from "../lib/json.js";
import { applyPackVersion } from "../lib/pack-upgrade.js";
import { expandPath, loadConfig } from "../lib/sites.js";

const FLAGS: FlagSpec = {
  booleans: ["json"],
  strings: ["to"],
};

export const command: Command = {
  name: "upgrade",
  summary: "升级或回滚上游到指定 ref（一次一个 commit，回滚自动写 hold）",
  flags: FLAGS,
  run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, FLAGS);
    const pack = positionals[0];
    if (pack === undefined) throw new UsageError("upgrade 需要一个包名：skills upgrade <pack> [--to <ref>]");
    if (positionals.length > 1) throw new UsageError(`upgrade 只接受一个包名：${positionals.join(" ")}`);

    const home = homeDir();
    const config = loadConfig(home);
    if (config.registry === null) {
      throw new CliError("未配置中心仓：请在 ~/.codebuddy/.skills/config.json 里填写 registry");
    }
    const registryRoot = expandPath(config.registry, home);
    // 前置：工作区不干净就拒绝，且一个字节都不写。
    requireCleanRegistry(registryRoot);

    const to = typeof flags.to === "string" ? flags.to : null;
    const result = applyPackVersion({ home, registryRoot, pack, toRef: to });

    let syncOk = true;
    if (result.direction !== "noop") {
      const run = runSync({ home, dryRun: false, force: false, skipProbe: true });
      syncOk = run.ok;
      for (const line of run.warnings) process.stderr.write(`${line}\n`);
      if (!syncOk) {
        // 升级本身已经提交：单独说清楚，别让人误以为整轮回滚了。
        process.stderr.write(
          `注意：vendor 与 lock 已升级并提交 ${result.commit ?? ""}，只是投射失败；修好后重跑 skills sync\n`,
        );
      }
      if (json || flags.json === true) {
        process.stdout.write(stringifyJson({ ...result, sync: run.doc }));
      } else {
        process.stdout.write(`${result.message}\n`);
        if (result.commit !== null) process.stdout.write(`  提交 ${result.commit}，注记 tag ${result.tag ?? ""}\n`);
        process.stdout.write(`${run.human}\n`);
      }
    } else if (json || flags.json === true) {
      process.stdout.write(stringifyJson(result));
    } else {
      process.stdout.write(`${result.message}\n`);
    }

    if (result.direction === "noop") return EXIT_OK;
    return syncOk ? EXIT_OK : EXIT_FAILURE;
  },
};
