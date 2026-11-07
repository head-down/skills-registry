import { readSync } from "node:fs";
import { isWorkingTreeClean } from "./git.js";
import { homeDir } from "./home.js";
import { readLock } from "./local-files.js";
import { applyPackVersion } from "./pack-upgrade.js";
import { expandPath, globalSite, loadConfig } from "./sites.js";
import { readUpstream, runCheck, type UpstreamDocument, type UpstreamObservation } from "./upstream.js";

/**
 * 上游检查的唯一缝隙：sync 开头调用，check 命令共用同一段观测逻辑。
 *
 * 约定：
 * - dry_run 为 true 时不得写任何字节（也不联网，只读已有观测）；
 * - 抛错由 sync 兜住，只提示「上游检查跳过（网络失败），按当前钉的版本继续」并继续投射；
 * - 返回 skipped 表示没有可做的检查（没有 lock、没有包、dry-run 且无观测）。
 */
export interface UpstreamProbeContext {
  registryRoot: string | null;
  dry_run: boolean;
}

export interface UpstreamProbeResult {
  skipped: boolean;
}

export function probeUpstream(context: UpstreamProbeContext): UpstreamProbeResult {
  // 测试缝隙：以进程边界模拟「上游不可达」，验证 sync 不因此阻断。
  if (process.env.SKILLS_UPSTREAM_PROBE === "throw") {
    throw new Error("由 SKILLS_UPSTREAM_PROBE=throw 注入的上游检查失败");
  }

  const home = homeDir();
  const config = loadConfig(home);
  const site = globalSite(home, config);
  const registryRoot = context.registryRoot
    ?? (config.registry === null ? null : expandPath(config.registry, home));
  const lock = readLock(registryRoot);
  if (lock === null || Object.keys(lock.packs).length === 0) return { skipped: true };

  // dry-run 承诺「不写任何字节」：观测也不写，更不联网。
  if (context.dry_run) {
    return { skipped: readUpstream(site.meta_dir) === null };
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
  if (doc === null) return { skipped: true };

  for (const pack of Object.keys(lock.packs).sort()) {
    const entry = lock.packs[pack];
    const observation = doc.packs[pack];
    if (entry === undefined || observation === undefined) continue;
    if (entry.hold !== undefined) continue;
    if (entry.resolved_ref === observation.latest_ref) continue;
    promptForUpdate({ home, registryRoot, pack, observation, pinned: entry.resolved_ref ?? "(未知)" });
  }

  return { skipped: false };
}

interface PromptInput {
  home: string;
  registryRoot: string | null;
  pack: string;
  observation: UpstreamObservation;
  pinned: string;
}

/** 非 TTY 只打印提示并按旧版继续；TTY 下二选一，默认仍用旧版。 */
function promptForUpdate(input: PromptInput): void {
  const head = `上游 ${input.pack} 有更新：${input.pinned} → ${input.observation.latest_ref}`
    + `（新增 ${input.observation.added.length}、删除 ${input.observation.removed.length}、变更 ${input.observation.changed_files}）`;

  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
    process.stderr.write(`${head}；本次仍用 ${input.pinned}\n`);
    return;
  }

  process.stderr.write(`${head}\n  1) 更新中央库到 ${input.observation.latest_ref} 并投射  2) 本次仍用 ${input.pinned}  [1/2] (默认 2) `);
  const answer = readLine();
  if (answer !== "1") {
    process.stderr.write(`本次仍用 ${input.pinned}\n`);
    return;
  }

  if (input.registryRoot === null || !isWorkingTreeClean(input.registryRoot)) {
    process.stderr.write("中心仓工作区不干净，无法升级；本次仍用旧版继续\n");
    return;
  }

  try {
    const result = applyPackVersion({
      home: input.home,
      registryRoot: input.registryRoot,
      pack: input.pack,
      toRef: input.observation.latest_ref,
    });
    process.stderr.write(`${result.message}\n`);
  } catch (error) {
    process.stderr.write(`升级失败：${(error as Error).message}；本次仍用旧版继续\n`);
  }
}

/** 阻塞读一行：TTY 下才会走到这里，非 TTY 已经在上面返回。 */
function readLine(): string {
  const buffer = Buffer.alloc(256);
  let text = "";
  while (!text.includes("\n")) {
    let bytes = 0;
    try {
      bytes = readSync(0, buffer, 0, buffer.length, null);
    } catch {
      // stdin 被关掉就当读完：按默认项（仍用旧版）继续。
      break;
    }
    if (bytes <= 0) break;
    text += buffer.toString("utf8", 0, bytes);
  }
  return text.trim();
}
