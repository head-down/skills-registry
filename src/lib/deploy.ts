import { cpSync, existsSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync, type Stats } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "./errors.js";
import { shortHeadSha } from "./git.js";
import { diffHashes, hashDirectory } from "./hash.js";
import { stringifyJson, writeJsonFile } from "./json.js";
import { readState, type SiteState, type StateSkill } from "./local-files.js";
import {
  assertOverrideScopes,
  overrideAppliesOn,
  readOverrides,
  renderOverride,
  type OverrideRecord,
} from "./override.js";
import {
  readRegistry,
  targetsGlobal,
  type RegistrySkill,
  type Scope,
} from "./registry.js";
import {
  GLOBAL_TARGET,
  expandPath,
  globalSite,
  isDirectory,
  loadConfig,
  type Site,
} from "./sites.js";
import { createSnapshot, pruneSnapshots } from "./snapshot.js";
import { probeUpstream } from "./upstream-probe.js";

/** 差异分类是封闭四类：站点上没有、内容不同、内容一致、被阻断。 */
export type DiffKind = "missing" | "updated" | "identical" | "blocked";

export type SkillOrigin =
  | { type: "public" | "vendor" | "fork" | "project" | "local" }
  | { type: "override"; override: string };

export interface SyncOutcome {
  name: string;
  scope: Scope;
  path: string;
  kind: DiffKind;
  origin: SkillOrigin;
  /** 本次是否真的写入了部署目录。 */
  written: boolean;
  /** 被写入前留下的快照目录名；没有快照时为 null。 */
  snapshot: string | null;
  /** blocked 的原因（覆盖层失配、配置冲突、目标不是真实目录、只读改动）。 */
  reason: string | null;
  /** 执行期错误；成功或未执行时为 null。 */
  error: string | null;
}

export interface SyncDocument {
  schema_version: number;
  site: string;
  dry_run: boolean;
  ok: boolean;
  generated_at: string;
  summary: Record<string, number>;
  skills: SyncOutcome[];
  last_clean_sync: unknown;
}

export interface SyncRun {
  doc: SyncDocument;
  /** 人类可读摘要（stdout）。 */
  human: string;
  /** 逐技能结果与告警（stderr）。 */
  warnings: string[];
  ok: boolean;
}

export interface SyncOptions {
  home: string;
  dryRun: boolean;
  force: boolean;
  /** upgrade 已经把上游检查做过了，不必再问一次网络。 */
  skipProbe?: boolean;
  now?: Date;
}

interface SkillPlan {
  skill: RegistrySkill;
  kind: DiffKind;
  reason: string | null;
  origin: SkillOrigin;
  sourceSha: Record<string, string>;
  renderedSha: Record<string, string>;
  /** 覆盖层渲染结果；无覆盖层时为 null，表示直接复制源目录。 */
  rendered: Record<string, string> | null;
}

const READ_ONLY_SCOPES: readonly Scope[] = ["public", "vendor"];

/**
 * 全局站点投射：先算逐技能差异（dry-run 到此为止），再逐技能原子换入。
 * 一个技能失败不中断其它技能；整轮不回退。
 */
export function runSync(options: SyncOptions): SyncRun {
  const now = options.now ?? new Date();
  const config = loadConfig(options.home);
  const site = globalSite(options.home, config);
  const registryRoot = resolveRegistry(config.registry, options.home);
  const warnings: string[] = [];

  if (options.skipProbe !== true) {
    const probeNote = tryProbe(registryRoot, site, options.dryRun);
    if (probeNote !== null) warnings.push(probeNote);
  }

  const index = readRegistry(registryRoot, { activeForks: config.active_forks, project: null });
  const overrides = readOverrides(registryRoot);
  // 配置错误在规划前直接拒绝：同一技能上覆盖层与 fork/项目互斥，不猜优先级。
  assertOverrideScopes(overrides, index);
  const state = readState(site.meta_dir);
  const deployedAt = now.toISOString();

  const resolvedCommit = shortHeadSha(registryRoot);
  const plans = [...index.byName.values()]
    .filter((skill) => targetsGlobal(skill, GLOBAL_TARGET))
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((skill) => planSkill(skill, site, overrides, state, options.force));

  const outcomes: SyncOutcome[] = [];
  let stateDirty = false;
  const nextSkills: Record<string, StateSkill> = { ...(state?.skills ?? {}) };

  for (const plan of plans) {
    const target = join(site.deploy_dir, plan.skill.name);
    const outcome: SyncOutcome = {
      name: plan.skill.name,
      scope: plan.skill.scope,
      path: target,
      kind: plan.kind,
      origin: plan.origin,
      written: false,
      snapshot: null,
      reason: plan.reason,
      error: null,
    };
    outcomes.push(outcome);

    if (options.dryRun) continue;
    if (plan.kind === "blocked") continue;
    if (plan.kind === "identical") {
      // 内容一致：不建快照、不改 deployed_at；只在记录缺失或过期时补记账。
      const previous = state?.skills[plan.skill.name];
      const entry = stateEntry(
        plan,
        site,
        previous?.deployed_at ?? deployedAt,
        // 内容一致时不追新 commit：纯记账修补不得因为中心仓有了新提交就改写 state。
        previous?.resolved_commit ?? resolvedCommit,
        previous?.last_restore ?? null,
      );
      if (!sameEntry(state?.skills[plan.skill.name], entry)) {
        nextSkills[plan.skill.name] = entry;
        stateDirty = true;
      }
      continue;
    }

    try {
      const result = deploySkill(plan, site, now, resolvedCommit);
      outcome.written = true;
      outcome.snapshot = result.snapshot;
      nextSkills[plan.skill.name] = result.entry;
      stateDirty = true;
    } catch (error) {
      outcome.error = (error as Error).message;
    }
  }

  const blocked = outcomes.filter((entry) => entry.kind === "blocked").length;
  const failed = outcomes.filter((entry) => entry.error !== null).length;
  const ok = blocked === 0 && failed === 0;
  const written = outcomes.filter((entry) => entry.written).length;

  let lastCleanSync = state?.last_clean_sync ?? null;
  if (!options.dryRun && ok && (written > 0 || lastCleanSync === null)) {
    lastCleanSync = { at: deployedAt, commit: resolvedCommit };
    stateDirty = true;
  }

  if (!options.dryRun && stateDirty) {
    const next: SiteState = {
      schema_version: state?.schema_version ?? 1,
      site: site.id,
      last_clean_sync: lastCleanSync,
      skills: nextSkills,
    };
    writeStateFile(site, next);
  }

  const summary: Record<string, number> = { missing: 0, updated: 0, identical: 0, blocked: 0, failed };
  for (const outcome of outcomes) {
    if (outcome.kind === "blocked" || outcome.error !== null) continue;
    summary[outcome.kind] = (summary[outcome.kind] ?? 0) + 1;
  }

  const doc: SyncDocument = {
    schema_version: 1,
    site: site.id,
    dry_run: options.dryRun,
    ok,
    generated_at: deployedAt,
    summary,
    skills: outcomes,
    last_clean_sync: lastCleanSync,
  };

  for (const outcome of outcomes) {
    if (outcome.kind === "identical") continue;
    const detail = outcome.error ?? outcome.reason;
    warnings.push(`sync: ${outcome.name}  ${labelOf(outcome)}${detail === null ? "" : `  ${detail}`}`);
  }

  return { doc, human: humanSummary(site, outcomes, summary, options.dryRun), warnings, ok };
}

function planSkill(
  skill: RegistrySkill,
  site: Site,
  overrides: Map<string, OverrideRecord>,
  state: SiteState | null,
  force: boolean,
): SkillPlan {
  const record = overrides.get(skill.name);
  const origin = originOf(skill, record);
  const target = join(site.deploy_dir, skill.name);
  const blocked = (reason: string, sourceSha: Record<string, string>): SkillPlan => ({
    skill,
    kind: "blocked",
    reason,
    origin,
    sourceSha,
    renderedSha: sourceSha,
    rendered: null,
  });

  const applies = record !== undefined && overrideAppliesOn(record, GLOBAL_TARGET);
  const render = record !== undefined && applies ? renderOverride(skill, record) : null;
  if (render !== null && !render.ok) {
    const detail = render.diagnostics.map((entry) => entry.message).join("；");
    return blocked(`覆盖层失配（${record?.path ?? ""}）：${detail}`, hashDirectory(skill.dir));
  }

  const sourceSha = render !== null && render.ok ? render.source_sha256 : hashDirectory(skill.dir);
  const renderedSha = render !== null && render.ok ? render.rendered_sha256 : sourceSha;
  const rendered = render !== null && render.ok ? render.files : null;

  const stats = lstatOrNull(target);
  if (stats !== null && stats.isSymbolicLink()) {
    return blocked(`目标不是真实目录：${target}（符号链接），不跟随、不删除`, sourceSha);
  }
  if (stats !== null && !stats.isDirectory()) {
    return blocked(`目标不是真实目录：${target}`, sourceSha);
  }
  if (stats === null) {
    return { skill, kind: "missing", reason: null, origin, sourceSha, renderedSha, rendered };
  }

  const actual = hashDirectory(target);
  if (diffHashes(renderedSha, actual).length === 0) {
    return { skill, kind: "identical", reason: null, origin, sourceSha, renderedSha, rendered };
  }

  // 只读 scope 的本地改动默认拒绝覆盖；fork / project / local 属于正常收集流程，可直接覆盖。
  const recorded = state?.skills[skill.name]?.rendered_sha256;
  const localChanges = recorded === undefined ? [] : diffHashes(recorded, actual);
  if (READ_ONLY_SCOPES.includes(skill.scope) && localChanges.length > 0 && !force) {
    return blocked(
      `部署内容已被本地改动（${localChanges.join("、")}）；如需丢弃本地改动请加 --force`,
      sourceSha,
    );
  }

  return { skill, kind: "updated", reason: null, origin, sourceSha, renderedSha, rendered };
}

/** 渲染到临时目录 → 校验渲染后哈希 → 既有目标进快照 → 删除目标 → 移入临时目录。 */
function deploySkill(
  plan: SkillPlan,
  site: Site,
  now: Date,
  resolvedCommit: string | null,
): { snapshot: string | null; entry: StateSkill } {
  const target = join(site.deploy_dir, plan.skill.name);
  const tmp = join(site.meta_dir, "tmp", `${plan.skill.name}-${compact(now)}`);
  let snapshot: string | null = null;

  try {
    // 1. 渲染到临时目录。
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    if (plan.rendered === null) {
      cpSync(plan.skill.dir, tmp, { recursive: true });
    } else {
      writeRendered(tmp, plan.rendered);
    }

    // 2. 校验渲染后哈希：渲染不出预期内容就不碰既有部署。
    const drift = diffHashes(plan.renderedSha, hashDirectory(tmp));
    if (drift.length > 0) {
      throw new Error(`渲染后哈希校验失败：${drift.join("、")}`);
    }

    // 3. 既有目标进快照，再删目标、移入临时目录。
    if (existsSync(target)) {
      snapshot = createSnapshot(site.meta_dir, "deploy", plan.skill.name, target, now);
    }
    mkdirSync(site.deploy_dir, { recursive: true });
    rmSync(target, { recursive: true, force: true });
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    throw error;
  }

  pruneSnapshots(site.meta_dir, site.id, plan.skill.name);
  return {
    snapshot,
    entry: stateEntry(plan, site, now.toISOString(), resolvedCommit),
  };
}

function writeRendered(root: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    const target = join(root, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

function stateEntry(
  plan: SkillPlan,
  site: Site,
  deployedAt: string,
  resolvedCommit: string | null,
  lastRestore: unknown = null,
): StateSkill {
  return {
    target: GLOBAL_TARGET,
    path: join(site.deploy_dir, plan.skill.name),
    owner: ownerOf(plan.skill),
    origin: plan.origin,
    resolved_commit: resolvedCommit,
    deployed_at: deployedAt,
    deployed_files: Object.keys(plan.renderedSha).sort(),
    source_sha256: plan.sourceSha,
    rendered_sha256: plan.renderedSha,
    // last_restore 是覆盖式单值：正常部署把它清掉，纯记账修补时保留。
    last_restore: lastRestore,
  };
}

function sameEntry(left: StateSkill | undefined, right: StateSkill): boolean {
  if (left === undefined) return false;
  // 键顺序无关的比较：state.json 落盘时键已排序，构造顺序不能影响判定。
  return stringifyJson(left) === stringifyJson(right);
}

function originOf(skill: RegistrySkill, record: OverrideRecord | undefined): SkillOrigin {
  if (record !== undefined && overrideAppliesOn(record, GLOBAL_TARGET)
    && (skill.scope === "public" || skill.scope === "vendor")) {
    // 与 T03 定稿的形状一致：只记「来自覆盖层」与记录路径，scope 由中心仓现状提供。
    return { type: "override", override: record.path };
  }
  if (skill.scope === "public" || skill.scope === "vendor" || skill.scope === "fork"
    || skill.scope === "project" || skill.scope === "local") {
    return { type: skill.scope };
  }
  return { type: "public" };
}

function ownerOf(skill: RegistrySkill): string | null {
  if (skill.scope === "vendor" && skill.pack !== null) return `${skill.pack}/${skill.name}`;
  if (skill.scope === "fork") {
    const upstream = skill.intent.upstream;
    return upstream === undefined ? null : `${upstream}/${skill.name}`;
  }
  return null;
}

function resolveRegistry(configured: string | null, home: string): string {
  if (configured === null) {
    throw new CliError("未配置中心仓：请在 ~/.codebuddy/.skills/config.json 里填写 registry");
  }
  const root = expandPath(configured, home);
  if (!isDirectory(root)) throw new CliError(`中心仓不存在或不是目录：${root}`);
  return root;
}

function tryProbe(registryRoot: string, site: Site, dryRun: boolean): string | null {
  try {
    probeUpstream({ registryRoot, site: site.id, dry_run: dryRun });
    return null;
  } catch {
    return "上游检查跳过（网络失败），按当前钉的版本继续";
  }
}

function humanSummary(
  site: Site,
  outcomes: readonly SyncOutcome[],
  summary: Record<string, number>,
  dryRun: boolean,
): string {
  const counts = `新增 ${summary.missing ?? 0}，更新 ${summary.updated ?? 0}，一致 ${summary.identical ?? 0}，阻断 ${summary.blocked ?? 0}`
    + (dryRun ? "" : `，失败 ${summary.failed ?? 0}`);
  const head = dryRun
    ? `${site.label} ${site.deploy_dir}（--dry-run，未写盘）`
    : `${site.label} ${site.deploy_dir}`;
  const lines = [head];
  for (const outcome of outcomes) {
    const detail = outcome.error ?? outcome.reason;
    lines.push(`  ${outcome.name.padEnd(20)}${labelOf(outcome)}${detail === null ? "" : `  ${detail}`}`);
  }
  lines.push(`汇总：${counts}`);
  return lines.join("\n");
}

/** 执行期失败盖过计划里的差异分类：人说「失败」，JSON 里保留计划分类。 */
function labelOf(outcome: SyncOutcome): string {
  return outcome.error === null ? outcome.kind : "failed";
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function compact(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function writeStateFile(site: Site, state: SiteState): void {
  // 走 lib/json 的写盘约定：键排序、两空格、末尾换行、无 CRLF。
  writeJsonFile(join(site.meta_dir, "state.json"), state);
}

