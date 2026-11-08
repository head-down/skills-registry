import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import type { Command } from "./types.js";
import { parseFlags, type FlagSpec } from "../lib/args.js";
import { EXIT_FAILURE, EXIT_OK, UsageError } from "../lib/errors.js";
import { homeDir } from "../lib/home.js";
import { stringifyJson } from "../lib/json.js";
import { applyPrune, planPrune, type PruneOutcome, type PrunePlan } from "../lib/prune.js";

interface PruneDocument {
  site: string;
  deploy_dir: string;
  dry_run: boolean;
  purge: boolean;
  applied: boolean;
  items: PrunePlan["items"];
  summary: Record<string, number>;
  snapshot: string | null;
  trash: string | null;
  removed: string[];
}

const FLAGS: FlagSpec = {
  booleans: ["apply", "purge", "yes", "json"],
};

export const command: Command = {
  name: "prune",
  summary: "列出并处置站点上不该存在的技能（默认只列清单）",
  flags: FLAGS,
  async run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, FLAGS);
    if (positionals.length > 0) {
      throw new UsageError(`prune 不接受位置参数：${positionals.join(" ")}`);
    }

    const apply = flags.apply === true;
    const purge = flags.purge === true;
    if (purge && !apply) {
      throw new UsageError("--purge 需与 --apply 一起使用；单独 --purge 不会删除任何东西");
    }

    const machineJson = json || flags.json === true;
    const plan = planPrune({ cwd: process.cwd(), home: homeDir() });

    if (!apply) {
      emit(machineJson, document(plan, { dryRun: true, purge, outcome: null }), [
        ...planLines(plan),
        "dry-run：未写入任何字节。确认后加 --apply 执行（非交互环境还需 --yes）。",
      ]);
      return EXIT_OK;
    }

    if (plan.items.length === 0) {
      emit(machineJson, document(plan, { dryRun: false, purge, outcome: null }), [
        ...planLines(plan),
        "没有需要处置的技能，没有任何写入。",
      ]);
      return EXIT_OK;
    }

    if (flags.yes !== true) {
      if (!interactive()) {
        emit(machineJson, document(plan, { dryRun: false, purge, outcome: null }), planLines(plan));
        process.stderr.write("非交互环境需要显式 --yes，本次未处置任何技能。\n");
        return EXIT_FAILURE;
      }
      if (!(await confirm(plan, purge))) {
        process.stdout.write("已取消，未处置任何技能。\n");
        return EXIT_OK;
      }
    }

    const outcome = applyPrune(plan, { purge });
    emit(machineJson, document(plan, { dryRun: false, purge, outcome }), [
      ...planLines(plan),
      ...outcomeLines(plan, outcome, purge),
    ]);
    return EXIT_OK;
  },
};

function document(
  plan: PrunePlan,
  options: { dryRun: boolean; purge: boolean; outcome: PruneOutcome | null },
): PruneDocument {
  const summary: Record<string, number> = {
    orphan: 0,
    shadowed: 0,
    zombie: 0,
    total: plan.items.length,
  };
  for (const item of plan.items) summary[item.kind] = (summary[item.kind] ?? 0) + 1;

  return {
    site: plan.site,
    deploy_dir: plan.deploy_dir,
    dry_run: options.dryRun,
    purge: options.purge,
    applied: options.outcome?.applied ?? false,
    items: plan.items,
    summary,
    snapshot: options.outcome?.snapshot ?? null,
    trash: options.outcome?.trash ?? null,
    removed: options.outcome?.removed ?? [],
  };
}

function planLines(plan: PrunePlan): string[] {
  const lines = [`站点：${plan.label} ${plan.deploy_dir}`];
  if (plan.items.length === 0) {
    lines.push("没有需要处置的技能。");
    return lines;
  }
  lines.push(`待处置 ${plan.items.length} 项：`);
  for (const item of plan.items) lines.push(`  ${item.kind.padEnd(9)}${item.name}`);
  return lines;
}

function outcomeLines(plan: PrunePlan, outcome: PruneOutcome, purge: boolean): string[] {
  if (!outcome.applied) return ["没有需要处置的技能，没有任何写入。"];

  const lines: string[] = [];
  if (outcome.snapshot !== null) {
    lines.push(`整树快照：${join(plan.meta_dir, "snapshots", outcome.snapshot)}`);
  }
  if (purge) {
    lines.push(`已删除 ${outcome.removed.length} 项。`);
    return lines;
  }
  if (outcome.trash !== null) {
    lines.push(`已移入回收区 ${join(plan.meta_dir, "trash", outcome.trash)}：${outcome.removed.length} 项。`);
  }
  return lines;
}

function emit(machineJson: boolean, doc: PruneDocument, lines: string[]): void {
  if (machineJson) process.stdout.write(stringifyJson(doc));
  else process.stdout.write(`${lines.join("\n")}\n`);
}

/** TTY 下才问；管道里必须靠 --yes。 */
function interactive(): boolean {
  return process.stdin.isTTY === true && process.stdout.isTTY === true;
}

async function confirm(plan: PrunePlan, purge: boolean): Promise<boolean> {
  const readline = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const action = purge ? "删除" : "移入回收区";
    const answer = await readline.question(
      `将把 ${plan.items.length} 项技能${action}（动手前先留整树快照）。继续？[y/N] `,
    );
    return /^y(es)?$/i.test(answer.trim());
  } catch {
    // 输入被关闭（EOF）按「否」处理：用户没有明确同意就不动手。
    return false;
  } finally {
    readline.close();
  }
}
