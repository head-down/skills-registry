import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { CliError } from "./errors.js";
import { moveDirectory } from "./fs-move.js";
import { readProjectManifest } from "./local-files.js";
import {
  findProjectRoot,
  globalSite,
  isDirectory,
  loadConfig,
  projectSite,
  type Site,
} from "./sites.js";
import { compactTimestamp, createTreeSnapshot } from "./snapshot.js";
import { computeStatus, type AnomalyKind } from "./status.js";

/** 回收区保留的批次数：按目录名（时间戳）排序，超出即删最旧批次。 */
export const TRASH_KEEP = 3;

const BATCH_PATTERN = /^\d{8}T\d{6}Z$/;

export interface PruneItem {
  kind: AnomalyKind;
  name: string;
  path: string;
}

export interface PrunePlan {
  site: string;
  label: string;
  deploy_dir: string;
  meta_dir: string;
  items: PruneItem[];
}

export interface PruneOutcome {
  plan: PrunePlan;
  /** 是否真的动过盘：无可处置项时为 false，什么都没写。 */
  applied: boolean;
  /** 整树快照目录名（prune-<ts>）；没动手时为 null。 */
  snapshot: string | null;
  /** 回收区批次名（<ts>）；--purge 或没动手时为 null。 */
  trash: string | null;
  removed: string[];
}

/**
 * 清单来自 T02 的库存盘点：orphan / shadowed / zombie 三类异常，declined 已在盘点里静默。
 * 站点按 cwd 判定：项目内只处置项目站点，否则处置全局站点。
 */
export function planPrune(options: { cwd: string; home: string }): PrunePlan {
  const run = computeStatus(options);
  const site = activeSite(options.cwd, options.home);
  const items: PruneItem[] = [];
  for (const anomaly of run.doc.orphans) {
    if (anomaly.kind === "shadowed") {
      // 遮蔽链记的是被遮蔽的那一份（site: "global"），要删的却是项目里那份副本。
      // 只有站在项目站点上才知道副本在哪；站在全局站点上无从下手，跳过。
      if (site.project_root === undefined) continue;
      items.push({ kind: "shadowed", name: anomaly.name, path: join(site.deploy_dir, anomaly.name) });
      continue;
    }
    if (anomaly.site !== site.id) continue;
    items.push({ kind: anomaly.kind, name: anomaly.name, path: join(site.deploy_dir, anomaly.name) });
  }
  return {
    site: site.id,
    label: site.label,
    deploy_dir: site.deploy_dir,
    meta_dir: site.meta_dir,
    items,
  };
}

/**
 * 硬前置：整棵树先落一份 prune-<ts> 快照，再逐个处置。
 * 默认移入 <meta>/trash/<ts>/<name>/（可捞回），purge 时直接删除。
 */
export function applyPrune(
  plan: PrunePlan,
  options: { purge: boolean; now?: Date },
): PruneOutcome {
  const outcome: PruneOutcome = { plan, applied: false, snapshot: null, trash: null, removed: [] };
  // 盘点与动手之间目录可能被挪走；只处置仍是真实目录的条目，绝不跟随链接。
  const targets = plan.items.filter((item) => isRealDirectory(item.path));
  if (targets.length === 0) return outcome;

  const ts = uniqueBatchTimestamp(plan.meta_dir, options.now ?? new Date());

  try {
    outcome.snapshot = createTreeSnapshot(plan.meta_dir, "prune", ts, plan.deploy_dir);
  } catch (error) {
    throw new CliError(`整树快照失败，未处置任何技能：${(error as Error).message}`);
  }

  if (options.purge) {
    for (const item of targets) {
      rmSync(item.path, { recursive: true, force: true });
      outcome.removed.push(item.name);
    }
    outcome.applied = true;
    return outcome;
  }

  const batch = join(plan.meta_dir, "trash", ts);
  try {
    mkdirSync(batch, { recursive: true });
    for (const item of targets) {
      moveDirectory(item.path, join(batch, item.name));
      outcome.removed.push(item.name);
    }
  } catch (error) {
    throw new CliError(`移入回收区失败：${(error as Error).message}（整树快照见 snapshots/prune-${ts}）`);
  }

  pruneTrash(plan.meta_dir);
  outcome.trash = ts;
  outcome.applied = true;
  return outcome;
}

/** 回收区只保留最近 keep 批；返回被删掉的批次名。 */
export function pruneTrash(metaDir: string, keep: number = TRASH_KEEP): string[] {
  const dir = join(metaDir, "trash");
  if (!isDirectory(dir)) return [];
  const batches = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && BATCH_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  const extra = batches.slice(0, Math.max(0, batches.length - keep));
  for (const name of extra) rmSync(join(dir, name), { recursive: true, force: true });
  return extra;
}

function activeSite(cwd: string, home: string): Site {
  const config = loadConfig(home);
  const global = globalSite(home, config);
  const root = findProjectRoot(cwd);
  if (root === null) return global;
  const manifest = readProjectManifest(root);
  return projectSite(root, manifest?.project ?? basename(root));
}

/** 同一秒内连续 prune 时顺延秒数，保证快照与回收区批次名都不撞。 */
function uniqueBatchTimestamp(metaDir: string, now: Date): string {
  for (let offset = 0; offset < 120; offset += 1) {
    const ts = compactTimestamp(new Date(now.getTime() + offset * 1000));
    const taken = existsSync(join(metaDir, "snapshots", `prune-${ts}`))
      || existsSync(join(metaDir, "trash", ts));
    if (!taken) return ts;
  }
  throw new CliError("无法为 prune 找到可用的时间戳");
}

function isRealDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    // 盘点与动手之间目录可能被挪走：不存在就当作不可处置，跳过即可。
    return false;
  }
}
