import { cpSync, existsSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync, type Stats } from "node:fs";
import { basename, dirname, join } from "node:path";
import { brokenRefs, resolveRequires, type BrokenRef } from "./binding.js";
import { CliError } from "./errors.js";
import { shortHeadSha } from "./git.js";
import { diffHashes, hashDirectory } from "./hash.js";
import { stringifyJson } from "./json.js";
import { compareKeys } from "./order.js";
import {
  readAliases,
  readProjectManifest,
  readState,
  writeStateFile,
  type ProjectManifest,
  type SiteState,
  type StateSkill,
} from "./local-files.js";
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
  findProjectRoot,
  globalSite,
  isDirectory,
  loadConfig,
  projectSite,
  type LocalConfig,
  type Site,
} from "./sites.js";
import { createSnapshot, pruneSnapshots } from "./snapshot.js";
import { probeUpstream } from "./upstream-probe.js";

/** 差异分类是封闭四类：站点上没有、内容不同、内容一致、被阻断。 */
export type DiffKind = "missing" | "updated" | "identical" | "blocked";

export type SkillOrigin =
  | { type: "public" | "vendor" | "fork" | "project" | "local" }
  | { type: "override"; override: string }
  /** 只出现在 sync 报告的引用校验行上：表示「这一行是引用声明，不是部署来源」。 */
  | { type: "reference" };

export interface SyncOutcome {
  name: string;
  /** 引用失效时源技能不存在，scope 只能是 unknown。 */
  scope: Scope | "unknown";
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

export interface ProjectSyncDocument {
  project: string;
  deploy_dir: string;
  dry_run: boolean;
  ok: boolean;
  summary: Record<string, number>;
  skills: SyncOutcome[];
  broken_ref: BrokenRef[];
  /** 项目内同名硬冲突：项目自有技能与 mode: project 引用撞名。 */
  conflicts: string[];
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
  /** cwd 落在项目内时的项目站点投射结果；不在项目内为空数组。 */
  projects: ProjectSyncDocument[];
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
  /** 用来发现项目根：向上找 .skills.json。 */
  cwd?: string;
  dryRun: boolean;
  force: boolean;
  /** upgrade 已经把上游检查做过了，不必再问一次网络。 */
  skipProbe?: boolean;
  now?: Date;
}

export interface SkillPlan {
  skill: RegistrySkill;
  kind: DiffKind;
  reason: string | null;
  origin: SkillOrigin;
  sourceSha: Record<string, string>;
  renderedSha: Record<string, string>;
  /** 覆盖层渲染结果（相对路径 → 字节）；无覆盖层时为 null，表示直接复制源目录。 */
  rendered: Map<string, Buffer> | null;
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
    const probeNote = tryProbe(registryRoot, options.dryRun);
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
    .sort((left, right) => compareKeys(left.name, right.name))
    .map((skill) => planSkill(skill, site, GLOBAL_TARGET, overrides, state, options.force));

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
        GLOBAL_TARGET,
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

  // dry-run 不写盘，但下游（项目引用校验）要看到「本轮打算铺成什么样」。
  if (options.dryRun) {
    for (const plan of plans) {
      if (plan.kind === "blocked") continue;
      nextSkills[plan.skill.name] = stateEntry(
        plan,
        site,
        GLOBAL_TARGET,
        state?.skills[plan.skill.name]?.deployed_at ?? deployedAt,
        state?.skills[plan.skill.name]?.resolved_commit ?? resolvedCommit,
        state?.skills[plan.skill.name]?.last_restore ?? null,
      );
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
    writeStateFile(site.meta_dir, next);
  }

  const summary: Record<string, number> = summarize(outcomes);

  // 项目站点：cwd 落在项目内（向上找到 .skills.json）才处理，全局站点恒同步。
  const projectRoot = options.cwd === undefined ? null : findProjectRoot(options.cwd);
  const manifest = projectRoot === null ? null : readProjectManifest(projectRoot);
  const projectRun = projectRoot === null || manifest === null
    ? null
    : runProjectSync({
      projectRoot,
      manifest,
      config,
      home: options.home,
      globalSite: site,
      globalState: {
        schema_version: state?.schema_version ?? 1,
        site: site.id,
        last_clean_sync: lastCleanSync,
        skills: nextSkills,
      },
      dryRun: options.dryRun,
      force: options.force,
      now,
    });

  const allOk = ok && (projectRun === null || projectRun.doc.ok);

  const doc: SyncDocument = {
    schema_version: 1,
    site: site.id,
    dry_run: options.dryRun,
    ok: allOk,
    generated_at: deployedAt,
    summary,
    skills: outcomes,
    last_clean_sync: lastCleanSync,
    projects: projectRun === null ? [] : [projectRun.doc],
  };

  for (const outcome of outcomes) {
    if (outcome.kind === "identical") continue;
    const detail = outcome.error ?? outcome.reason;
    warnings.push(`sync: ${outcome.name}  ${labelOf(outcome)}${detail === null ? "" : `  ${detail}`}`);
  }
  // 项目告警排在全局之后：先看全局，再看 cwd 所在的项目站点。
  if (projectRun !== null) warnings.push(...projectRun.warnings);

  const globalHuman = humanSummary(site, outcomes, summary, options.dryRun);
  const human = projectRun === null ? globalHuman : `${globalHuman}\n${projectRun.human}`;

  return { doc, human, warnings, ok: allOk };
}

function summarize(outcomes: readonly SyncOutcome[]): Record<string, number> {
  const summary: Record<string, number> = { missing: 0, updated: 0, identical: 0, blocked: 0, failed: 0 };
  for (const outcome of outcomes) {
    // 执行期失败在计划分类之上另记一笔：汇总里两种数都要能看见。
    if (outcome.error !== null) continue;
    summary[outcome.kind] = (summary[outcome.kind] ?? 0) + 1;
  }
  summary.failed = outcomes.filter((outcome) => outcome.error !== null).length;
  return summary;
}

/** target 是站点的 target 名（codebuddy-global / project:<name>），覆盖层只对它生效。 */
export function planSkill(
  skill: RegistrySkill,
  site: Site,
  targetName: string,
  overrides: Map<string, OverrideRecord>,
  state: SiteState | null,
  force: boolean,
): SkillPlan {
  const record = overrides.get(skill.name);
  const origin = originOf(skill, record, targetName);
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

  const applies = record !== undefined && overrideAppliesOn(record, targetName);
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
export function deploySkill(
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
    try {
      moveIntoPlace(tmp, target);
    } catch (error) {
      // 既有部署已随上面的删除消失：先从快照原样放回，再报错，绝不留下「部署没了」的现场。
      const kept = snapshot === null ? null : join(site.meta_dir, "snapshots", snapshot);
      if (kept !== null) cpSync(kept, target, { recursive: true });
      throw new CliError(
        `换入 ${target} 失败（${(error as Error).message}）`
        + (kept === null ? "；本次没有既有部署需要放回" : `；已从快照 ${snapshot ?? ""} 放回原部署`),
      );
    }
  } catch (error) {
    rmSync(tmp, { recursive: true, force: true });
    throw error;
  }

  pruneSnapshots(site.meta_dir, site.id, plan.skill.name);
  return {
    snapshot,
    entry: stateEntry(plan, site, site.target ?? GLOBAL_TARGET, now.toISOString(), resolvedCommit),
  };
}

/**
 * 同盘用 rename；跨盘（自定义站点目录）退回复制再删临时目录。
 *
 * SKILLS_TEST_FAIL_RENAME 只在测试里用：把它设成 errno 名（如 EXDEV / EACCES）
 * 即可在同一进程边界稳定复现换入失败，生产环境不要设置。
 */
function moveIntoPlace(from: string, to: string): void {
  try {
    const injected = process.env.SKILLS_TEST_FAIL_RENAME;
    if (injected !== undefined && injected.length > 0) {
      const error = new Error(`由 SKILLS_TEST_FAIL_RENAME=${injected} 注入的换入失败`);
      (error as NodeJS.ErrnoException).code = injected;
      throw error;
    }
    renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true, force: true });
  }
}

function writeRendered(root: string, files: Map<string, Buffer>): void {
  for (const [relative, bytes] of files) {
    const target = join(root, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
}

export function stateEntry(
  plan: SkillPlan,
  site: Site,
  targetName: string,
  deployedAt: string,
  resolvedCommit: string | null,
  lastRestore: unknown = null,
): StateSkill {
  return {
    target: targetName,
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

function originOf(skill: RegistrySkill, record: OverrideRecord | undefined, targetName: string): SkillOrigin {
  if (record !== undefined && overrideAppliesOn(record, targetName)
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

function tryProbe(registryRoot: string, dryRun: boolean): string | null {
  try {
    probeUpstream({ registryRoot, dry_run: dryRun });
    return null;
  } catch {
    // 网络不可达只降级成一句提示，同步继续按当前钉的版本投射。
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
    // 路径不存在就是「没有目标」：后续按 missing 处理，不是错误。
    return null;
  }
}

function compact(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

interface ProjectSyncOptions {
  projectRoot: string;
  manifest: ProjectManifest;
  config: LocalConfig;
  home: string;
  globalSite: Site;
  globalState: SiteState;
  dryRun: boolean;
  force: boolean;
  now: Date;
}

interface ProjectSyncRun {
  doc: ProjectSyncDocument;
  human: string;
  warnings: string[];
}

/**
 * 项目站点投射：项目自有技能（projects/<p>/）+ requires 的 mode: project 引用。
 * mode: global 只校验全局站点，不写项目目录；源失效只报错，不删项目里的旧副本。
 */
function runProjectSync(options: ProjectSyncOptions): ProjectSyncRun {
  const manifest = options.manifest;
  const project = manifest.project ?? basename(options.projectRoot);
  const site = projectSite(options.projectRoot, project);
  // 本机配置是中心仓位置的权威；项目声明只在机器上没配时兜底，避免两个索引各说一套。
  const registryRoot = resolveRegistry(options.config.registry ?? manifest.registry, options.home);
  const index = readRegistry(registryRoot, { activeForks: options.config.active_forks, project });
  const overrides = readOverrides(registryRoot);
  // 覆盖层只对 public / vendor 生效：同一技能上与 fork 互斥的规则在项目站点同样适用。
  assertOverrideScopes(overrides, index);
  const aliases = readAliases(registryRoot);
  const state = readState(site.meta_dir);
  const resolvedCommit = shortHeadSha(registryRoot);
  const deployedAt = options.now.toISOString();
  const targetName = site.target ?? `project:${project}`;

  const requires = resolveRequires(manifest, index, {
    globalSite: options.globalSite,
    globalState: options.globalState,
    projectSite: site,
    projectState: state,
  });
  const broken = brokenRefs(requires, aliases);

  // 项目内同名只允许一份：项目自有技能留下，撞名的 mode: project 引用拒绝投射。
  const owned = new Set<string>(index.projectSkills.keys());
  for (const [existing, entry] of Object.entries(state?.skills ?? {})) {
    if (originTypeOf(entry) === "project") owned.add(existing);
  }
  const refused = new Set<string>();
  const conflicts: string[] = [];
  for (const entry of requires) {
    if (entry.mode !== "project" || !owned.has(entry.name)) continue;
    refused.add(entry.name);
    conflicts.push(entry.name);
  }

  const outcomes: SyncOutcome[] = [];
  for (const conflict of conflicts) {
    outcomes.push({
      name: conflict,
      scope: "project",
      path: join(site.deploy_dir, conflict),
      kind: "blocked",
      origin: { type: "project" },
      written: false,
      snapshot: null,
      reason: "项目内同名硬冲突：项目自有技能与 mode: project 引用撞名，拒绝投射",
      error: null,
    });
  }

  for (const entry of requires) {
    if (!entry.broken) continue;
    const candidates = broken.find((record) => record.name === entry.name)?.alias_candidates ?? [];
    outcomes.push({
      name: entry.name,
      scope: "unknown",
      path: join(site.deploy_dir, entry.name),
      kind: "blocked",
      origin: { type: "reference" },
      written: false,
      snapshot: null,
      reason: `引用失效（broken-ref）：${entry.reason ?? "源不存在"}`
        + (candidates.length === 0 ? "" : `；别名候选：${candidates.join("、")}`)
        + "；项目里的旧副本不删除",
      error: null,
    });
  }

  const work: RegistrySkill[] = [];
  const seen = new Set<string>();
  const add = (skill: RegistrySkill): void => {
    if (seen.has(skill.name)) return;
    seen.add(skill.name);
    work.push(skill);
  };
  // 项目自有技能永远归它自己：冲突时只拒绝那条引用，不回退到「谁后投谁赢」。
  for (const skill of [...index.projectSkills.values()].sort((left, right) => compareKeys(left.name, right.name))) {
    add(skill);
  }
  for (const entry of requires) {
    if (entry.mode !== "project" || entry.skill === null || refused.has(entry.name)) continue;
    add(entry.skill);
  }

  const plans = work.map((skill) => planSkill(skill, site, targetName, overrides, state, options.force));
  let stateDirty = false;
  const nextSkills: Record<string, StateSkill> = { ...(state?.skills ?? {}) };

  for (const plan of plans) {
    const outcome: SyncOutcome = {
      name: plan.skill.name,
      scope: plan.skill.scope,
      path: join(site.deploy_dir, plan.skill.name),
      kind: plan.kind,
      origin: plan.origin,
      written: false,
      snapshot: null,
      reason: plan.reason,
      error: null,
    };
    outcomes.push(outcome);

    if (options.dryRun) {
      if (plan.kind !== "blocked") {
        nextSkills[plan.skill.name] = stateEntry(
          plan,
          site,
          targetName,
          state?.skills[plan.skill.name]?.deployed_at ?? deployedAt,
          state?.skills[plan.skill.name]?.resolved_commit ?? resolvedCommit,
          state?.skills[plan.skill.name]?.last_restore ?? null,
        );
      }
      continue;
    }
    if (plan.kind === "blocked") continue;

    if (plan.kind === "identical") {
      const previous = state?.skills[plan.skill.name];
      const entry = stateEntry(
        plan,
        site,
        targetName,
        previous?.deployed_at ?? deployedAt,
        previous?.resolved_commit ?? resolvedCommit,
        previous?.last_restore ?? null,
      );
      if (!sameEntry(previous, entry)) {
        nextSkills[plan.skill.name] = entry;
        stateDirty = true;
      }
      continue;
    }

    try {
      const result = deploySkill(plan, site, options.now, resolvedCommit);
      outcome.written = true;
      outcome.snapshot = result.snapshot;
      nextSkills[plan.skill.name] = result.entry;
      stateDirty = true;
    } catch (error) {
      outcome.error = (error as Error).message;
    }
  }

  // mode: global 只校验：全局站点已投射且来源匹配，绝不在项目目录里补一份。
  for (const entry of requires) {
    if (entry.mode !== "global") continue;
    outcomes.push({
      name: entry.name,
      scope: entry.skill?.scope ?? "unknown",
      path: join(options.globalSite.deploy_dir, entry.name),
      kind: entry.resolved ? "identical" : "blocked",
      origin: { type: "reference" },
      written: false,
      snapshot: null,
      reason: entry.resolved ? null : `${entry.reason}：mode: global 只校验，不写项目目录`,
      error: null,
    });
  }

  const summary = summarize(outcomes);
  const ok = outcomes.every((outcome) => outcome.kind !== "blocked" && outcome.error === null);
  const written = outcomes.filter((outcome) => outcome.written).length;

  // 项目站点只为真实部署建元数据：只有 mode: global 引用的项目不该被写出一份空 state。
  let lastCleanSync = state?.last_clean_sync ?? null;
  if (!options.dryRun && ok && written > 0) {
    lastCleanSync = { at: deployedAt, commit: resolvedCommit };
    stateDirty = true;
  }

  if (!options.dryRun && stateDirty) {
    writeStateFile(site.meta_dir, {
      schema_version: state?.schema_version ?? 1,
      site: site.id,
      last_clean_sync: lastCleanSync,
      skills: nextSkills,
    });
  }

  const warnings: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.kind === "identical") continue;
    const detail = outcome.error ?? outcome.reason;
    warnings.push(
      `sync: 项目 ${project} 的 ${outcome.name}  ${labelOf(outcome)}${detail === null ? "" : `  ${detail}`}`,
    );
  }

  const lines = [
    `${site.label} ${site.deploy_dir}${options.dryRun ? "（--dry-run，未写盘）" : ""}`,
    ...outcomes.map((outcome) => {
      const detail = outcome.error ?? outcome.reason;
      return `  ${outcome.name.padEnd(20)}${labelOf(outcome)}${detail === null ? "" : `  ${detail}`}`;
    }),
    `汇总：新增 ${summary.missing ?? 0}，更新 ${summary.updated ?? 0}，一致 ${summary.identical ?? 0}，阻断 ${summary.blocked ?? 0}`
      + (options.dryRun ? "" : `，失败 ${summary.failed ?? 0}`),
  ];

  return {
    doc: {
      project,
      deploy_dir: site.deploy_dir,
      dry_run: options.dryRun,
      ok,
      summary,
      skills: outcomes,
      broken_ref: broken,
      conflicts,
    },
    human: lines.join("\n"),
    warnings,
  };
}

function originTypeOf(entry: StateSkill): string | null {
  const origin = entry.origin;
  if (origin === null || typeof origin !== "object" || Array.isArray(origin)) return null;
  const type = (origin as Record<string, unknown>).type;
  return typeof type === "string" ? type : null;
}
