import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "./errors.js";
import { readSnapshots, type SnapshotRecord } from "./local-files.js";

/** 每个 (站点, 技能) 保留的最近快照份数。 */
export const SNAPSHOT_KEEP = 3;

/** 快照目录名里的时间戳：YYYYMMDDTHHMMSSZ，可被 status 的解析器识别。 */
export function compactTimestamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export interface SnapshotName {
  reason: string;
  name: string;
  ts: string;
}

/**
 * 同一 (站点, 技能) 在同一秒内可能连续快照两次：时间戳顺延到未被占用的秒，
 * 保持目录名可被 <reason>-<name>-<ts> 解析，不引入第二套命名。
 */
export function uniqueSnapshotTimestamp(
  metaDir: string,
  reason: string,
  name: string,
  now: Date = new Date(),
): string {
  for (let offset = 0; offset < 120; offset += 1) {
    const ts = compactTimestamp(new Date(now.getTime() + offset * 1000));
    if (!existsSync(snapshotDir(metaDir, reason, name, ts))) return ts;
  }
  throw new CliError(`无法为 ${name} 找到可用的快照时间戳（同一秒内快照过多）`);
}

export function snapshotDir(metaDir: string, reason: string, name: string, ts: string): string {
  return join(metaDir, "snapshots", `${reason}-${name}-${ts}`);
}

/**
 * 整树快照：站点上全部技能目录一份拷贝，命名 `prune-<ts>`（没有 name）。
 * 时间戳由调用方选好，保证同一个 ts 同时用于整树快照与回收区批次。
 */
export function createTreeSnapshot(
  metaDir: string,
  reason: string,
  ts: string,
  sourceDir: string,
): string {
  const target = join(metaDir, "snapshots", `${reason}-${ts}`);
  mkdirSync(join(metaDir, "snapshots"), { recursive: true });
  cpSync(sourceDir, target, { recursive: true });
  return `${reason}-${ts}`;
}

/** 整目录拷贝一份快照；不做 diff，技能目录本身很小。 */
export function createSnapshot(
  metaDir: string,
  reason: string,
  name: string,
  sourceDir: string,
  now: Date = new Date(),
): string {
  const ts = uniqueSnapshotTimestamp(metaDir, reason, name, now);
  const target = snapshotDir(metaDir, reason, name, ts);
  mkdirSync(join(metaDir, "snapshots"), { recursive: true });
  cpSync(sourceDir, target, { recursive: true });
  return `${reason}-${name}-${ts}`;
}

/** 按目录名时间序保留最近 keep 份，更旧的删掉；返回被删掉的目录名。 */
export function pruneSnapshots(
  metaDir: string,
  site: string,
  name: string,
  keep: number = SNAPSHOT_KEEP,
): string[] {
  const dir = join(metaDir, "snapshots");
  if (!existsSync(dir)) return [];
  const mine = readSnapshots(metaDir, site)
    .filter((record) => record.name === name)
    .sort((left, right) => left.ts.localeCompare(right.ts));
  const extra = mine.slice(0, Math.max(0, mine.length - keep));
  const removed: string[] = [];
  for (const record of extra) {
    const path = snapshotDir(metaDir, record.reason, name, record.ts);
    rmSync(path, { recursive: true, force: true });
    removed.push(`${record.reason}-${name}-${record.ts}`);
  }
  return removed;
}

/** 列出一个技能的全部快照目录名（测试与 snapshots list 共用同一口径）。 */
export function listSnapshotDirs(metaDir: string): string[] {
  const dir = join(metaDir, "snapshots");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** 目录名还原：<reason>-<name>-<ts>；整树快照没有 name（prune-<ts>）。 */
export function snapshotDirName(record: SnapshotRecord): string {
  return record.name === null
    ? `${record.reason}-${record.ts}`
    : `${record.reason}-${record.name}-${record.ts}`;
}

/**
 * 按 (站点, 技能) 保留最近 keep 份；整树快照（name 为 null）按站点单独成组。
 * 与 pruneSnapshots 的区别：这里按目录名时间序组内裁剪，供 snapshots gc 显式调用。
 */
export function trimSnapshots(metaDir: string, site: string, keep: number): string[] {
  const groups = new Map<string, SnapshotRecord[]>();
  for (const record of readSnapshots(metaDir, site)) {
    const key = record.name ?? "";
    const group = groups.get(key) ?? [];
    group.push(record);
    groups.set(key, group);
  }

  const removed: string[] = [];
  for (const group of groups.values()) {
    group.sort((left, right) => left.ts.localeCompare(right.ts)
      || snapshotDirName(left).localeCompare(snapshotDirName(right)));
    for (const record of group.slice(0, Math.max(0, group.length - keep))) {
      rmSync(join(metaDir, "snapshots", snapshotDirName(record)), { recursive: true, force: true });
      removed.push(snapshotDirName(record));
    }
  }
  return removed.sort();
}
