import type { Command } from "./types.js";
import { parseFlags, type FlagSpec } from "../lib/args.js";
import { EXIT_OK, UsageError } from "../lib/errors.js";
import { homeDir } from "../lib/home.js";
import { stringifyJson } from "../lib/json.js";
import {
  collectSnapshots,
  gcSnapshots,
  type SnapshotGcDocument,
  type SnapshotListDocument,
} from "../lib/restore.js";

const FLAGS: FlagSpec = {
  strings: ["keep"],
  booleans: ["json"],
};

export const command: Command = {
  name: "snapshots",
  summary: "列举或回收站点快照（list / gc --keep <n>）",
  flags: FLAGS,
  run({ argv, json }) {
    const { flags, positionals } = parseFlags(argv, FLAGS);
    const [sub, ...rest] = positionals;
    if (sub === undefined) throw new UsageError("snapshots 需要子命令：list 或 gc");
    if (rest.length > 0) throw new UsageError(`snapshots ${sub} 不接受位置参数：${rest.join(" ")}`);
    const machine = json || flags.json === true;

    if (sub === "list") {
      if (flags.keep !== undefined) throw new UsageError("snapshots list 不接受 --keep");
      const doc = collectSnapshots({ home: homeDir(), cwd: process.cwd() });
      process.stdout.write(machine ? stringifyJson(doc) : `${humanList(doc)}\n`);
      return EXIT_OK;
    }

    if (sub === "gc") {
      const raw = flags.keep;
      if (raw === undefined) throw new UsageError("snapshots gc 需要 --keep <n>");
      const text = String(raw);
      const keep = Number(text);
      if (!/^\d+$/.test(text) || !Number.isSafeInteger(keep)) {
        throw new UsageError(`--keep 需要非负整数：${text}`);
      }
      const doc = gcSnapshots({ home: homeDir(), cwd: process.cwd(), keep });
      process.stdout.write(machine ? stringifyJson(doc) : `${humanGc(doc)}\n`);
      return EXIT_OK;
    }

    throw new UsageError(`snapshots 未知子命令：${sub}`);
  },
};

function humanList(doc: SnapshotListDocument): string {
  if (doc.snapshots.length === 0) return "没有快照。";
  const header = ["站点", "技能", "原因", "时间", "目录"];
  const rows = doc.snapshots.map((entry) => [
    entry.site,
    entry.name ?? "—",
    entry.reason,
    entry.ts,
    entry.dir,
  ]);
  const widths = header.map((cell, index) =>
    Math.max(cell.length, ...rows.map((row) => (row[index] ?? "").length)));
  return [header, ...rows]
    .map((row) => row.map((cell, index) => cell.padEnd(widths[index] ?? 0)).join("  ").trimEnd())
    .join("\n");
}

function humanGc(doc: SnapshotGcDocument): string {
  if (doc.removed.length === 0) return "没有需要回收的快照。";
  return [
    `已删除 ${doc.removed.length} 份快照（每个（站点, 技能）保留 ${doc.keep} 份）：`,
    ...doc.removed.map((entry) => `  ${entry.site}  ${entry.name ?? "—"}  ${entry.dir}`),
  ].join("\n");
}
