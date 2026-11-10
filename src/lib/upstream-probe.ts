import { homeDir } from "./home.js";
import { readLock } from "./local-files.js";
import { expandPath, globalSite, loadConfig } from "./sites.js";
import { readUpstream, runCheck, type UpstreamDocument } from "./upstream.js";

/**
 * 上游检查：只观测，不写盘、不提交、不问人。
 *
 * 约定：
 * - dry_run 为 true 时不得写任何字节（也不联网，只读已有观测）；
 * - 抛错由 sync 兜住，只提示「上游检查跳过（网络失败），按当前钉的版本继续」并继续投射；
 * - 返回 skipped 表示没有可做的检查（没有 lock、没有包、dry-run 且无观测）。
 *
 * 升级是另一件事：由能问人的那一层显式调用 `upgrade`，本函数绝不改 lock。
 */
export interface UpstreamProbeContext {
  registryRoot: string | null;
  dry_run: boolean;
}

/** 一条「上游有更新」的观测：只描述差异，不含任何动作。 */
export interface UpstreamUpdate {
  pack: string;
  pinned: string;
  latest_ref: string;
  added: number;
  removed: number;
  changed_files: number;
}

export interface UpstreamProbeResult {
  skipped: boolean;
  updates: UpstreamUpdate[];
}

export function probeUpstream(context: UpstreamProbeContext): UpstreamProbeResult {
  // 测试缝隙：以进程边界模拟「上游不可达」与「上游有新版本」，两种都不该阻断投射。
  if (process.env.SKILLS_UPSTREAM_PROBE === "throw") {
    throw new Error("由 SKILLS_UPSTREAM_PROBE=throw 注入的上游检查失败");
  }
  if (process.env.SKILLS_UPSTREAM_PROBE === "stale") {
    return {
      skipped: false,
      updates: [{ pack: "demo", pinned: "v1.0.0", latest_ref: "v1.1.0", added: 0, removed: 0, changed_files: 1 }],
    };
  }

  const home = homeDir();
  const config = loadConfig(home);
  const site = globalSite(home, config);
  const registryRoot = context.registryRoot
    ?? (config.registry === null ? null : expandPath(config.registry, home));
  const lock = readLock(registryRoot);
  if (lock === null || Object.keys(lock.packs).length === 0) return { skipped: true, updates: [] };

  // dry-run 承诺「不写任何字节」：观测也不写，更不联网。
  if (context.dry_run) {
    return { skipped: readUpstream(site.meta_dir) === null, updates: [] };
  }

  const check = runCheck({ home, offline: false });
  if (!check.ok) {
    // 联网失败：抛给 sync 兜住，明确打印「按当前钉的版本继续」，绝不静默当作已是最新。
    const detail = check.results
      .filter((result) => !result.ok)
      .map((result) => `${result.pack} ${result.message}`)
      .join("；");
    throw new Error(detail);
  }
  const doc: UpstreamDocument | null = check.doc;
  if (doc === null) return { skipped: true, updates: [] };

  const updates: UpstreamUpdate[] = [];
  for (const pack of Object.keys(lock.packs).sort()) {
    const entry = lock.packs[pack];
    const observation = doc.packs[pack];
    if (entry === undefined || observation === undefined) continue;
    if (entry.hold !== undefined) continue;
    if (entry.resolved_ref === observation.latest_ref) continue;
    updates.push({
      pack,
      pinned: entry.resolved_ref ?? "(未知)",
      latest_ref: observation.latest_ref,
      added: observation.added.length,
      removed: observation.removed.length,
      changed_files: observation.changed_files,
    });
  }

  return { skipped: false, updates };
}
