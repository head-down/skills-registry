import { cpSync, existsSync, lstatSync, rmSync, type Stats } from "node:fs";
import { basename, join, relative as relativePath, resolve, sep } from "node:path";
import { CliError } from "./errors.js";
import { isGitRepository, isWorkingTreeClean, runGit, shortHeadSha } from "./git.js";
import { readJsonFile, writeJsonFile } from "./json.js";
import {
  readProjectManifest,
  readSnapshots,
  readState,
  type SiteState,
  type StateSkill,
} from "./local-files.js";
import { readRegistry, type RegistrySkill } from "./registry.js";
import { resolveRegistryRoot } from "./registry-root.js";
import {
  findProjectRoot,
  globalSite,
  isDirectory,
  loadConfig,
  projectSite,
  type LocalConfig,
} from "./sites.js";
import { snapshotDirName } from "./snapshot.js";

/** 用户对执行计划的一次确认结果。 */
export type Confirmation = "yes" | "no" | "unavailable";

export interface UnadoptOptions {
  home: string;
  cwd: string;
  name: string;
  /** 跳过第①步的项目还原（承认这份技能就此消失）。 */
  noRestore: boolean;
  /** 撤销原因，写进 commit 正文。 */
  why?: string;
  /** 打印执行计划并取一次确认；非交互环境由命令模块返回 unavailable。 */
  confirm: (plan: string) => Confirmation;
}

export interface UnadoptDocument {
  schema_version: number;
  ok: boolean;
  cancelled: boolean;
  name: string;
  scope: string;
  /** 中心仓里的相对目录，例如 public/alpha。 */
  target: string;
  project: string;
  snapshot: string | null;
  restored: boolean;
  requires_removed: boolean;
  deployments_removed: string[];
  state_cleared: string[];
  lock_updated: boolean;
  registry_removed: boolean;
  commit: string | null;
}

export interface UnadoptRun {
  doc: UnadoptDocument;
  human: string;
  warnings: string[];
}

interface AdoptedRecord {
  from: string;
}

interface TargetSite {
  id: string;
  metaDir: string;
  name: string;
  entry: StateSkill;
}

/**
 * 撤销一次采纳：还原项目副本 → 删部署副本并清账 → 删中心仓目录 → 一个 commit。
 * 顺序不可调换：不可逆的 registry 删除永远最后；每步动手前先判断是否已经完成。
 */
export function runUnadopt(options: UnadoptOptions): UnadoptRun {
  const warnings: string[] = [];
  const config = loadConfig(options.home);
  const registryRoot = resolveRegistryRoot(options.home, { requireDirectory: true });
  const projectRoot = resolveProjectRoot(options.cwd);
  const manifest = readProjectManifest(projectRoot);
  if (manifest === null) {
    throw new CliError(`项目根 ${projectRoot} 没有 .skills.json，无法确定要还原到哪个项目`);
  }
  const projectName = manifest.project ?? basename(projectRoot);

  const target = resolveTarget(registryRoot, options.name, projectName);
  const registryRelative = target.relative;
  const vendorPack = target.vendorPack;

  // 前置一：中心仓不能把无关改动卷进这次提交；上次中断留下的本技能改动允许续做。
  requireRegistryReady(registryRoot, registryRelative);

  // 前置二：存在 adopt 快照，否则必须先承认「这份技能就此消失」。文案只在调用处出一次。
  const snapshot = options.noRestore ? null : latestAdoptSnapshot(projectRoot, projectName, options.name);
  if (!options.noRestore && snapshot === null) {
    throw new CliError(
      `没有 adopt-${options.name}-* 快照（${join(projectRoot, ".skills", "snapshots")}），无法把副本还原回项目；`
      + "确认这份技能就此消失，请加 --no-restore",
    );
  }

  const projectTarget = join(projectRoot, options.name);
  const manager = join(projectRoot, ".skills.json");
  const deployments = targetSites(options.home, config, projectRoot, projectName, options.name);

  const plan = renderPlan({
    name: options.name,
    registryRelative,
    projectName,
    manager,
    // 走到这里时 snapshot === null 只可能是 --no-restore：没有快照的路径已经在上面拒绝。
    restoreText: snapshot === null
      ? "跳过（--no-restore：这份技能就此消失），仍摘掉 requires"
      : existsSync(projectTarget)
        ? `${projectTarget} 已存在，保持现状`
        : `${snapshot.label} → ${projectTarget}`,
    deployments,
    registryExists: isDirectory(target.dir),
    vendorPack,
  });

  const confirmation = options.confirm(plan);
  if (confirmation === "unavailable") {
    throw new CliError(
      "unadopt 会删除中心仓目录，需要一次确认：非交互环境请显式加 --yes（计划已打印，未写入任何字节）",
    );
  }
  if (confirmation === "no") {
    return {
      warnings,
      human: "已取消，未写入任何字节。",
      doc: cancelledDocument(options.name, target.scope, registryRelative, projectName, snapshot),
    };
  }

  const notes: string[] = [];

  // 第①步：项目侧还原。副本已存在就保持现状，绝不覆盖。
  let restored = false;
  if (snapshot === null) {
    notes.push("① 未还原项目副本（--no-restore）：这份技能就此消失");
  } else if (existsSync(projectTarget)) {
    notes.push(`① 项目副本已存在，保持现状：${projectTarget}`);
  } else {
    cpSync(snapshot.path, projectTarget, { recursive: true });
    restored = true;
    notes.push(`① 已从 ${snapshot.label} 还原项目副本：${projectTarget}`);
  }

  const requiresRemoved = dropRequire(manager, options.name);
  notes.push(requiresRemoved
    ? "① 已从 .skills.json 的 requires 摘掉该条"
    : "① .skills.json 的 requires 已无该条，跳过");

  // 第②步：删部署副本并清 state 条目（含 last_restore）。
  const removedDeployments: string[] = [];
  const clearedSites: string[] = [];
  for (const site of deployments) {
    const path = site.entry.path;
    if (path !== undefined && isRealDirectory(path)) {
      rmSync(path, { recursive: true, force: true });
      removedDeployments.push(path);
    } else if (path !== undefined && existsSync(path)) {
      warnings.push(`unadopt: 部署目标不是真实目录，未删除：${path}`);
    }
    clearStateEntry(site);
    clearedSites.push(site.id);
  }
  notes.push(clearedSites.length === 0
    ? "② 没有部署记录，跳过"
    : `② 已删部署副本 ${removedDeployments.length} 处，清 ${clearedSites.join("、")} 的 state 条目`);

  // 第③步：中心仓删除（vendor 另删 lock.json 条目）。
  let registryRemoved = false;
  if (isDirectory(target.dir)) {
    try {
      rmSync(target.dir, { recursive: true, force: true });
    } catch (error) {
      throw new CliError(`删除中心仓目录失败：${target.dir}（${(error as Error).message}）`);
    }
    registryRemoved = true;
    notes.push(`③ 已删除中心仓目录：${registryRelative}`);
  } else {
    notes.push(`③ 中心仓目录已不存在，跳过：${registryRelative}`);
  }

  let lockUpdated = false;
  if (vendorPack !== null) {
    lockUpdated = dropLockEntry(registryRoot, vendorPack, options.name);
    notes.push(lockUpdated
      ? `③ 已从 lock.json 摘掉 ${vendorPack} 的 ${options.name} 条目`
      : "③ lock.json 已无该条目，跳过");
  }

  // 第④步：一个 commit。
  const commit = commitUnadopt(registryRoot, options.name, options.why, projectName);
  notes.push(commit === null
    ? "④ 中心仓没有待提交改动，跳过（上次已提交）"
    : `④ 已提交：unadopt: ${options.name}（${commit}）`);

  const doc: UnadoptDocument = {
    schema_version: 1,
    ok: true,
    cancelled: false,
    name: options.name,
    scope: target.scope,
    target: registryRelative,
    project: projectName,
    snapshot: snapshot === null ? null : snapshot.label,
    restored,
    requires_removed: requiresRemoved,
    deployments_removed: removedDeployments,
    state_cleared: clearedSites,
    lock_updated: lockUpdated,
    registry_removed: registryRemoved,
    commit,
  };

  return {
    doc,
    warnings,
    human: [`已撤销 ${options.name}（${registryRelative}，采纳自项目 ${projectName}）`, ...notes
      .map((note) => `  ${note}`)].join("\n"),
  };
}

function cancelledDocument(
  name: string,
  scope: string,
  registryRelative: string,
  projectName: string,
  snapshot: { label: string } | null,
): UnadoptDocument {
  return {
    schema_version: 1,
    ok: false,
    cancelled: true,
    name,
    scope,
    target: registryRelative,
    project: projectName,
    snapshot: snapshot === null ? null : snapshot.label,
    restored: false,
    requires_removed: false,
    deployments_removed: [],
    state_cleared: [],
    lock_updated: false,
    registry_removed: false,
    commit: null,
  };
}

/** 项目根只靠 cwd 向上找 .skills.json；不猜测其它项目的位置。 */
function resolveProjectRoot(cwd: string): string {
  const root = findProjectRoot(cwd);
  if (root === null) {
    throw new CliError(
      `从 ${resolve(cwd)} 向上没有找到 .skills.json：请在项目目录内执行 unadopt，不猜测其它项目位置`,
    );
  }
  return root;
}

interface Target {
  dir: string;
  /** 中心仓里的相对目录，例如 public/alpha。 */
  relative: string;
  scope: string;
  vendorPack: string | null;
}

/**
 * 找到要撤的那一份：有目录时按 skill.json 的 adopted 记录判定；
 * 目录已被上次中断的 unadopt 删掉时，从工作区里本技能的删除痕迹续做。
 */
function resolveTarget(registryRoot: string, name: string, projectName: string): Target {
  const index = readRegistry(registryRoot, { activeForks: {}, project: null });
  const matches = index.skills.filter((skill) => skill.name === name);
  if (matches.length > 1) {
    const where = matches.map((skill) => displayName(registryRoot, skill)).join("、");
    throw new CliError(`${name} 在中心仓出现多次，unadopt 不猜要撤哪一份：${where}`);
  }

  const skill = matches[0];
  if (skill === undefined) {
    const resumed = resumeTarget(registryRoot, name);
    if (resumed === null) {
      throw new CliError(`中心仓里没有 ${name}：请先确认技能名（skills status）`);
    }
    return resumed;
  }

  const relative = displayName(registryRoot, skill);
  const record = adoptedRecord(skill);
  if (record === null) {
    throw new CliError(
      `${relative} 没有 adopted 记录：unadopt 只撤销采纳来的技能；`
      + "自己写的技能要用 git rm 删掉中心仓目录，再 skills sync",
    );
  }
  if (record.from !== projectName) {
    throw new CliError(
      `${relative} 是从项目 ${record.from} 采纳的，当前项目是 ${projectName}：`
      + `请到 ${record.from} 项目里执行 unadopt`,
    );
  }
  return {
    dir: skill.dir,
    relative,
    scope: skill.scope,
    vendorPack: skill.scope === "vendor" ? skill.pack : null,
  };
}

/** 目录已不在：从工作区里 <scope>/.../<name>/ 的删除痕迹认出上次撤到一半的目标。 */
function resumeTarget(registryRoot: string, name: string): Target | null {
  const candidates = new Set<string>();
  for (const path of changedPaths(registryRoot)) {
    const parts = path.split("/");
    const index = parts.indexOf(name);
    if (index <= 0) continue;
    candidates.add(parts.slice(0, index + 1).join("/"));
  }
  if (candidates.size !== 1) return null;

  const relative = [...candidates][0];
  if (relative === undefined) return null;
  const parts = relative.split("/");
  const scope = parts[0] ?? "public";
  const vendorPack = scope === "vendor" && parts.length >= 3 ? parts[1] ?? null : null;
  return {
    dir: join(registryRoot, ...parts),
    relative,
    scope,
    vendorPack,
  };
}

function displayName(registryRoot: string, skill: RegistrySkill): string {
  return relativePath(registryRoot, skill.dir).split(sep).join("/");
}

/**
 * 工作区里所有改动的相对路径（已归一为 /）。
 *
 * 用 --porcelain -z：路径以 NUL 分隔且不做引号转义；重命名会给出「旧路径 \0 新路径」
 * 两段。按行切会把两段拼成一条假路径，从而把不属于本技能的改动当成自己的续做痕迹。
 */
function changedPaths(registryRoot: string): string[] {
  const entries = runGit(["status", "--porcelain", "-z"], registryRoot).stdout.split("\0");
  const paths: string[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === undefined || entry.length < 4) continue;
    const code = entry.slice(0, 2);
    paths.push(entry.slice(3));
    // 重命名 / 复制：紧跟的一段是目标路径，它同样是一次改动。
    if (code.includes("R") || code.includes("C")) {
      const moved = entries[index + 1];
      if (moved !== undefined && moved.length > 0) {
        paths.push(moved);
        index += 1;
      }
    }
  }
  return paths.map((path) => path.replace(/\\/gu, "/"));
}

function adoptedRecord(skill: RegistrySkill): AdoptedRecord | null {
  const value = skill.intent.adopted;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.from !== "string" || record.from.length === 0) {
    throw new CliError(`${skill.name} 的 adopted 记录缺少 from：无法判断它从哪个项目采纳，unadopt 不猜`);
  }
  return { from: record.from };
}

/**
 * 中心仓干净才动手；唯一例外是上次 unadopt 中断留下的改动——只有本技能目录与
 * lock.json 有变化时才允许续做，避免把无关改动卷进这次 commit。
 */
function requireRegistryReady(registryRoot: string, registryRelative: string): void {
  if (!isGitRepository(registryRoot)) {
    throw new CliError(`中心仓不是 git 仓库：${registryRoot}`);
  }
  if (isWorkingTreeClean(registryRoot)) return;

  const ours = changedPaths(registryRoot).every((path) =>
    path === "lock.json"
    || path === registryRelative
    || path.startsWith(`${registryRelative}/`));
  if (!ours) {
    throw new CliError(
      `中心仓工作区不干净，请先提交或丢弃改动：${registryRoot}`
      + "（只有上次 unadopt 中断留下的本技能改动才允许重跑）",
    );
  }
}

function latestAdoptSnapshot(
  projectRoot: string,
  projectName: string,
  name: string,
): { label: string; path: string } | null {
  const metaDir = join(projectRoot, ".skills");
  const mine = readSnapshots(metaDir, projectName)
    .filter((record) => record.reason === "adopt" && record.name === name)
    .sort((left, right) => left.ts.localeCompare(right.ts));
  const latest = mine[mine.length - 1];
  if (latest === undefined) return null;
  const label = snapshotDirName(latest);
  return { label, path: join(metaDir, "snapshots", label) };
}

/** 本项目与全局两个站点：两边 state.json 有账的都算它创建过的部署。 */
function targetSites(
  home: string,
  config: LocalConfig,
  projectRoot: string,
  projectName: string,
  name: string,
): TargetSite[] {
  const out: TargetSite[] = [];
  for (const site of [globalSite(home, config), projectSite(projectRoot, projectName)]) {
    const entry = readState(site.meta_dir)?.skills[name];
    if (entry === undefined) continue;
    out.push({ id: site.id, metaDir: site.meta_dir, name, entry });
  }
  return out;
}

interface PlanInput {
  name: string;
  registryRelative: string;
  projectName: string;
  manager: string;
  restoreText: string;
  deployments: TargetSite[];
  registryExists: boolean;
  vendorPack: string | null;
}

function renderPlan(input: PlanInput): string {
  const deployText = input.deployments.length === 0
    ? "没有部署记录，跳过"
    : input.deployments
      .map((site) => `${site.entry.path ?? site.metaDir}（${site.id} 的 state 条目）`)
      .join("、");
  return [
    `将撤销 ${input.name}（${input.registryRelative}，采纳自项目 ${input.projectName}）`,
    `  ① 项目副本：${input.restoreText}；并从 ${input.manager} 的 requires 摘掉该条`,
    `  ② 部署副本：${deployText}`,
    `  ③ 中心仓：${input.registryExists ? "删除目录 " : "目录已不存在 "}`
      + `${input.registryRelative}${input.vendorPack === null ? "" : "，并删 lock.json 的 skill_subset 条目"}`,
    `  ④ 提交：unadopt: ${input.name}`,
  ].join("\n");
}

/** 摘掉 requires 里该条；没有可摘的返回 false，不写盘。 */
function dropRequire(manifestPath: string, name: string): boolean {
  const raw = readJsonFile<Record<string, unknown>>(manifestPath);
  const requires = Array.isArray(raw.requires) ? raw.requires : [];
  const next = requires.filter((item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return true;
    return (item as Record<string, unknown>).name !== name;
  });
  if (next.length === requires.length) return false;
  writeJsonFile(manifestPath, { ...raw, requires: next });
  return true;
}

function clearStateEntry(site: TargetSite): void {
  const state = readState(site.metaDir);
  if (state === null) return;
  const skills: Record<string, StateSkill> = { ...state.skills };
  delete skills[site.name];
  writeStateFile(site, state, skills);
}

function writeStateFile(site: TargetSite, state: SiteState, skills: Record<string, StateSkill>): void {
  writeJsonFile(join(site.metaDir, "state.json"), {
    schema_version: state.schema_version ?? 1,
    site: state.site ?? site.id,
    last_clean_sync: state.last_clean_sync ?? null,
    skills,
  });
}

/** vendor 的 lock.json：摘掉 skill_subset 条目；条目删空则连 pack 一起删。 */
function dropLockEntry(registryRoot: string, pack: string, name: string): boolean {
  const path = join(registryRoot, "lock.json");
  if (!existsSync(path)) return false;
  let raw: Record<string, unknown>;
  try {
    raw = readJsonFile<Record<string, unknown>>(path);
  } catch (error) {
    throw new CliError(`lock.json 无法读取，无法撤销 ${pack}/${name} 的锁条目：${(error as Error).message}`);
  }
  const packs = raw.packs !== null && typeof raw.packs === "object" && !Array.isArray(raw.packs)
    ? raw.packs as Record<string, Record<string, unknown>>
    : null;
  if (packs === null) return false;
  const entry = packs[pack];
  if (entry === undefined) return false;
  const subset = Array.isArray(entry.skill_subset)
    ? entry.skill_subset.filter((item): item is string => typeof item === "string")
    : [];
  if (!subset.includes(name)) return false;

  const nextSubset = subset.filter((item) => item !== name);
  const nextPacks = { ...packs };
  if (nextSubset.length === 0) {
    delete nextPacks[pack];
  } else {
    nextPacks[pack] = { ...entry, skill_subset: nextSubset.sort() };
  }
  writeJsonFile(path, { ...raw, schema_version: 1, packs: nextPacks });
  return true;
}

/** 提交失败不回滚：告诉人「文件已落盘未提交」，重跑幂等。 */
function commitUnadopt(
  registryRoot: string,
  name: string,
  why: string | undefined,
  projectName: string,
): string | null {
  runGit(["add", "-A"], registryRoot);
  const pending = runGit(["status", "--porcelain"], registryRoot).stdout.trim();
  if (pending.length === 0) return null;

  const subject = `unadopt: ${name}`;
  const body = why !== undefined && why.trim().length > 0
    ? why.trim()
    : `撤销 ${name} 的采纳：从项目 ${projectName} 撤回，这份技能回到项目自己维护。`;
  const commit = runGit(
    ["-c", "commit.gpgsign=false", "commit", "-q", "-m", subject, "-m", body],
    registryRoot,
  );
  if (commit.status !== 0) {
    throw new CliError(
      `unadopt ${name} 的文件已落盘未提交：${(commit.stderr || commit.stdout).trim()}。修复后重跑 unadopt 幂等。`,
    );
  }
  return shortHeadSha(registryRoot);
}

function isRealDirectory(path: string): boolean {
  const stats = lstatOrNull(path);
  return stats !== null && stats.isDirectory() && !stats.isSymbolicLink();
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    // 部署副本已不存在：没有可删的东西，交给 existsSync 分支报「未删除」。
    return null;
  }
}
