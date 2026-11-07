import { cpSync, lstatSync, mkdirSync, rmSync, type Stats } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { CliError } from "./errors.js";
import { replaceDirectory } from "./fs-move.js";
import { writeJsonFile } from "./json.js";
import {
  readProjectManifest,
  readSnapshots,
  readState,
  type SnapshotRecord,
} from "./local-files.js";
import {
  findProjectRoot,
  globalSite,
  isDirectory,
  loadConfig,
  projectSite,
  type LocalConfig,
  type Site,
} from "./sites.js";
import {
  compactTimestamp,
  createSnapshot,
  pruneSnapshots,
  snapshotDirName,
  trimSnapshots,
} from "./snapshot.js";

/** 覆盖式单值：只在 restore 时写，下一次正常部署即消失。 */
export interface LastRestore {
  snapshot: string;
  at: string;
}

export interface RestoreDocument {
  schema_version: number;
  site: string;
  name: string;
  path: string;
  /** 恢复来源：快照目录名或 --from 给的绝对路径。 */
  snapshot: string;
  snapshot_path: string;
  restored_at: string;
  last_restore: LastRestore;
}

export interface RestoreRun {
  doc: RestoreDocument;
  human: string;
}

export interface SnapshotEntry {
  site: string;
  name: string | null;
  reason: string;
  ts: string;
  dir: string;
  path: string;
}

export interface SnapshotListDocument {
  schema_version: number;
  snapshots: SnapshotEntry[];
}

export interface SnapshotGcDocument {
  schema_version: number;
  keep: number;
  removed: SnapshotEntry[];
}

export interface RestoreOptions {
  home: string;
  cwd: string;
  name: string;
  from: string | null;
  now?: Date;
}

/**
 * 用快照整目录换入部署目录：临时目录 → 校验来源存在 → 既有目标进 restore 快照 →
 * 删目标 → 移入。恢复后只写 last_restore，其余部署记录字段原样保留。
 */
export function runRestore(options: RestoreOptions): RestoreRun {
  const now = options.now ?? new Date();
  const config = loadConfig(options.home);
  const sites = candidateSites(options.home, options.cwd, config);
  const site = sites.find((entry) => readState(entry.meta_dir)?.skills[options.name] !== undefined);
  if (site === undefined) {
    const where = sites.map((entry) => join(entry.meta_dir, "state.json")).join("、");
    throw new CliError(`部署记录里没有 ${options.name}（${where}），无法 restore；请先运行 skills sync`);
  }

  const state = readState(site.meta_dir);
  const entry = state?.skills[options.name];
  if (state === null || entry === undefined) {
    throw new CliError(`部署记录里没有 ${options.name}（${site.meta_dir}），无法 restore；请先运行 skills sync`);
  }

  const source = options.from === null ? latestSnapshot(site, options.name) : namedSnapshot(site, options.from);
  const target = join(site.deploy_dir, options.name);
  const stats = lstatOrNull(target);
  if (stats !== null && stats.isSymbolicLink()) {
    throw new CliError(`目标不是真实目录：${target}（符号链接），不跟随、不替换`);
  }
  if (stats !== null && !stats.isDirectory()) {
    throw new CliError(`目标不是真实目录：${target}`);
  }

  const tmp = join(site.meta_dir, "tmp", `${options.name}-restore-${compactTimestamp(now)}`);
  try {
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    cpSync(source.path, tmp, { recursive: true });
    // 换入前把当前位置也留一份：恢复本身也应可退，换入失败时就用它放回。
    const safety = stats === null
      ? null
      : createSnapshot(site.meta_dir, "restore", options.name, target, now);
    mkdirSync(site.deploy_dir, { recursive: true });
    replaceDirectory({
      tmp,
      target,
      rollbackSource: safety === null ? null : join(site.meta_dir, "snapshots", safety),
    });
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    throw error;
  }

  pruneSnapshots(site.meta_dir, site.id, options.name);

  const restoredAt = now.toISOString();
  const lastRestore: LastRestore = { snapshot: source.label, at: restoredAt };
  writeJsonFile(join(site.meta_dir, "state.json"), {
    schema_version: state.schema_version ?? 1,
    site: state.site ?? site.id,
    last_clean_sync: state.last_clean_sync ?? null,
    skills: { ...state.skills, [options.name]: { ...entry, last_restore: lastRestore } },
  });

  return {
    doc: {
      schema_version: 1,
      site: site.id,
      name: options.name,
      path: target,
      snapshot: source.label,
      snapshot_path: source.path,
      restored_at: restoredAt,
      last_restore: lastRestore,
    },
    human: [`已恢复 ${options.name} ← ${source.label}`, `  ${target}`].join("\n"),
  };
}

/** 列举全局与（cwd 所在）项目站点的快照，按站点 / 技能 / 原因 / 时间排序。 */
export function collectSnapshots(options: { home: string; cwd: string }): SnapshotListDocument {
  const config = loadConfig(options.home);
  const snapshots: SnapshotEntry[] = [];
  for (const site of candidateSites(options.home, options.cwd, config)) {
    for (const record of readSnapshots(site.meta_dir, site.id)) {
      snapshots.push(snapshotEntry(site, record));
    }
  }
  snapshots.sort(compareEntries);
  return { schema_version: 1, snapshots };
}

/** 按 (站点, 技能) 保留最近 keep 份，返回被删掉的条目。 */
export function gcSnapshots(options: { home: string; cwd: string; keep: number }): SnapshotGcDocument {
  const config = loadConfig(options.home);
  const removed: SnapshotEntry[] = [];
  for (const site of candidateSites(options.home, options.cwd, config)) {
    const byDir = new Map(
      readSnapshots(site.meta_dir, site.id).map((record) => [snapshotDirName(record), record]),
    );
    for (const dir of trimSnapshots(site.meta_dir, site.id, options.keep)) {
      const record = byDir.get(dir);
      if (record !== undefined) removed.push(snapshotEntry(site, record));
    }
  }
  removed.sort(compareEntries);
  return { schema_version: 1, keep: options.keep, removed };
}

function latestSnapshot(site: Site, name: string): { label: string; path: string } {
  const mine = readSnapshots(site.meta_dir, site.id)
    .filter((record) => record.name === name)
    .sort((left, right) => left.ts.localeCompare(right.ts)
      || snapshotDirName(left).localeCompare(snapshotDirName(right)));
  const latest = mine[mine.length - 1];
  if (latest === undefined) {
    throw new CliError(
      `没有可用于 ${name} 的快照（${join(site.meta_dir, "snapshots")}）；不会重建，请先运行 skills sync`,
    );
  }
  const label = snapshotDirName(latest);
  return { label, path: join(site.meta_dir, "snapshots", label) };
}

/** --from 接受快照目录名或绝对路径；相对形式一律按快照目录名解析。 */
function namedSnapshot(site: Site, from: string): { label: string; path: string } {
  const path = isAbsolute(from) ? from : join(site.meta_dir, "snapshots", from);
  if (!isDirectory(path)) {
    throw new CliError(`快照不存在：${path}；不会重建，请用 skills snapshots list 查看现有快照`);
  }
  return { label: from, path };
}

/** 项目站点优先于全局：项目副本遮蔽全局，恢复也应落在生效的那一份。 */
function candidateSites(home: string, cwd: string, config: LocalConfig): Site[] {
  const sites: Site[] = [];
  const root = findProjectRoot(cwd);
  if (root !== null) {
    const manifest = readProjectManifest(root);
    sites.push(projectSite(root, manifest?.project ?? basename(root)));
  }
  sites.push(globalSite(home, config));
  return sites;
}

function snapshotEntry(site: Site, record: SnapshotRecord): SnapshotEntry {
  const dir = snapshotDirName(record);
  return {
    site: record.site,
    name: record.name,
    reason: record.reason,
    ts: record.ts,
    dir,
    path: join(site.meta_dir, "snapshots", dir),
  };
}

function compareEntries(left: SnapshotEntry, right: SnapshotEntry): number {
  return left.site.localeCompare(right.site)
    || (left.name ?? "").localeCompare(right.name ?? "")
    || left.reason.localeCompare(right.reason)
    || left.ts.localeCompare(right.ts)
    || left.dir.localeCompare(right.dir);
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    // 目标不存在时无需快照保护：直接换入即可。
    return null;
  }
}
