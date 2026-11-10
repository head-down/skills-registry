import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { brokenRefs, resolveRequires } from "./binding.js";
import { CliError } from "./errors.js";
import { diffHashes, hashDirectory } from "./hash.js";
import {
  readAliases,
  readLock,
  readProjectManifest,
  readSnapshots,
  readState,
  type AliasEntry,
  type SnapshotRecord,
} from "./local-files.js";
import { compareKeys } from "./order.js";
import { GLOBAL_TARGET, expandPath, findProjectRoot, globalSite, loadConfig, projectSite, type Site } from "./sites.js";
import { readRegistry, skillDirectories, targetsGlobal, type RegistrySkill } from "./registry.js";
import {
  assertOverrideScopes,
  expectedContent,
  readOverrides,
  type OverrideDiagnostic,
  type OverrideRecord,
} from "./override.js";
import { readUpstream, type UpstreamDocument } from "./upstream.js";
import { buildInfo } from "../version.js";

export type Lifecycle =
  | "clean"
  | "drifted"
  | "behind"
  | "held"
  | "diverged"
  | "missing"
  | "overridden"
  | "override-stale"
  | "broken-ref"
  | "baseline-behind";

export const LIFECYCLES: readonly Lifecycle[] = [
  "clean",
  "drifted",
  "behind",
  "held",
  "diverged",
  "missing",
  "overridden",
  "override-stale",
  "broken-ref",
  "baseline-behind",
];

export type AnomalyKind = "orphan" | "shadowed" | "zombie";

export interface SkillDocument {
  name: string;
  /** 这份部署所在站点：global 或项目名。 */
  site: string;
  scope: string;
  status: Lifecycle;
  version: string | null;
  upstream: string | null;
  pinned: string | null;
  held_ref: string | null;
  override: string | null;
  adopted: unknown;
  shadows: unknown;
  last_sync: string | null;
  last_restore: unknown;
  drift_files: string[];
}

export interface OrphanDocument {
  name: string;
  site: string;
  kind: AnomalyKind;
  /** 这条异常的人读解释：分类时就写好，看板直接渲染，不再反查 warnings[]。 */
  message: string;
}

export interface DeclinedDocument {
  name: string;
  site: string;
  reason: string | null;
}

export interface WarningDocument {
  code: string;
  site: string;
  name: string;
  message: string;
}

export interface ProjectDocument {
  project: string;
  requires: { name: string; mode: string; resolved: boolean }[];
  /** 源被删除或改名、解析不到技能来源的引用；别名候选供人工重链。 */
  broken_ref: { name: string; alias_candidates: string[] }[];
  shadowed: string[];
}

export interface StatusDocument {
  schema_version: number;
  generated_at: string;
  site: string;
  build: { sha: string; built_at: string };
  summary: Record<string, number>;
  skills: SkillDocument[];
  orphans: OrphanDocument[];
  declined: DeclinedDocument[];
  warnings: WarningDocument[];
  snapshots: SnapshotRecord[];
  last_clean_sync: unknown;
  projects: ProjectDocument[];
}

interface BuiltSkill {
  doc: SkillDocument;
  /** 覆盖层记录路径；没有覆盖层时为 null。 */
  record: string | null;
  diagnostics: OverrideDiagnostic[];
  /** held 的一行提示；不是 held 时为 null。 */
  note: string | null;
  /** 落后上游时的新旧 ref；没有落后为 null。 */
  behind: { pinned: string; latest: string } | null;
  /** 覆盖层基线写完之后上游动过的文件；没有基于或没动过为 null / 空数组。 */
  baseline: string[] | null;
}

export interface StatusRun {
  doc: StatusDocument;
  /** 人类可读摘要，不含首行版本号。 */
  human: string;
  /** 逐条告警（不含 --json 的 stdout）。 */
  warnings: string[];
  /** status.json 要落到的元数据目录。 */
  writeDirs: string[];
}

/** 只读盘点：读配置、中心仓、站点与记录，落成一份 status 契约，不写中心仓。 */
export function computeStatus(options: { cwd: string; home: string }): StatusRun {
  const config = loadConfig(options.home);
  const global = globalSite(options.home, config);

  // 诊断命令不因一份坏记录整轮失败：容器先备好，读盘一律走 readRecordOrWarn。
  const warnings: WarningDocument[] = [];
  const warningLines: string[] = [];

  const projectRoot = findProjectRoot(options.cwd);
  const manifestPath = projectRoot === null ? null : join(projectRoot, ".skills.json");
  const manifest = projectRoot === null || manifestPath === null
    ? null
    : readRecordOrWarn(manifestPath, "global", () => readProjectManifest(projectRoot), warnings, warningLines);
  const projectName = projectRoot === null ? null : manifest?.project ?? basename(projectRoot);
  const project = projectRoot === null ? null : projectSite(projectRoot, projectName ?? basename(projectRoot));

  // 与 sync 同一口径：本机配置优先，项目声明只在机器上没配时兜底。
  const declaredRegistry = config.registry ?? manifest?.registry ?? null;
  const registryRoot = declaredRegistry === null ? null : expandPath(declaredRegistry, options.home);
  const index = readRegistry(registryRoot, {
    activeForks: config.active_forks,
    project: projectName,
  });
  const overrideIndex = readOverrides(registryRoot);
  const overrides = overrideIndex.records;
  // 坏记录只影响它自己那个技能：记一条告警，按「无覆盖层」继续盘点。
  for (const entry of overrideIndex.broken) {
    const message = `${entry.path} 无法解析（${entry.error}），该技能的覆盖层本次不生效`;
    warnings.push({ code: "unreadable-record", site: "global", name: entry.name, message });
    warningLines.push(`警告：${message}`);
  }
  assertOverrideScopes(overrides, index);
  // 坏掉的 lock / aliases / state 一律降级成告警：受影响技能按「无该记录」计算。
  const lock = registryRoot === null
    ? null
    : readRecordOrWarn(join(registryRoot, "lock.json"), "global", () => readLock(registryRoot), warnings, warningLines);
  const aliases = (registryRoot === null
    ? null
    : readRecordOrWarn<Map<string, AliasEntry>>(
      join(registryRoot, "aliases.json"),
      "global",
      () => readAliases(registryRoot),
      warnings,
      warningLines,
    )) ?? new Map<string, AliasEntry>();
  // 观测只读：status 永不联网，也不改写这份快照。
  const upstream = readUpstream(global.meta_dir);

  const globalNames = scanSkillNames(global.deploy_dir);
  const projectNames = project === null ? new Set<string>() : scanSkillNames(project.deploy_dir);
  const globalState = readRecordOrWarn(
    join(global.meta_dir, "state.json"),
    "global",
    () => readState(global.meta_dir),
    warnings,
    warningLines,
  );
  const projectState = project === null
    ? null
    : readRecordOrWarn(
      join(project.meta_dir, "state.json"),
      project.id,
      () => readState(project.meta_dir),
      warnings,
      warningLines,
    );

  const declined = manifest?.declined ?? [];
  const declinedNames = new Set(declined.map((entry) => entry.name));
  const isDeleted = (name: string): boolean => aliases.get(name)?.deleted === true;

  // 引用解析与 sync 共用同一处判定：mode: global 看全局站点，mode: project 看项目站点。
  const requires = project === null || manifest === null
    ? []
    : resolveRequires(manifest, index, {
      globalSite: global,
      globalState,
      projectSite: project,
      projectState,
    });
  const broken = brokenRefs(requires, aliases);
  const brokenNames = new Set(broken.map((entry) => entry.name));
  // 项目里声明过的名字（自有技能、mode: project 引用、失效引用）都是受管的，不算 orphan。
  const declaredProject = new Set<string>(index.projectSkills.keys());
  for (const entry of requires) {
    if (entry.mode !== "project") continue;
    declaredProject.add(entry.name);
  }
  for (const name of brokenNames) declaredProject.add(name);

  const expectedGlobal = new Set(
    [...index.byName.values()]
      .filter((skill) => targetsGlobal(skill, GLOBAL_TARGET))
      .map((skill) => skill.name),
  );

  // 站点上的每个名字只判一次：结论自带理由与来源，下游全部从这批结论投影。
  const verdicts = classifySites({
    globalId: "global",
    projectId: project?.id ?? null,
    globalNames,
    projectNames,
    expectedGlobal,
    declaredProject,
    declined: declinedNames,
    isDeleted,
  });

  const anomalies: OrphanDocument[] = verdicts
    .filter((entry): entry is SiteVerdict & { kind: AnomalyKind; message: string } => (
      entry.kind === "orphan" || entry.kind === "zombie" || entry.kind === "shadowed"
    ))
    .map((entry) => ({ kind: entry.kind, name: entry.name, site: entry.site, message: entry.message }));

  for (const entry of verdicts) {
    if (entry.code === null || entry.message === null) continue;
    warnings.push({ code: entry.code, site: entry.warningSite, name: entry.name, message: entry.message });
    warningLines.push(`警告：${entry.message}`);
  }

  const zombieNames = new Set(
    verdicts.filter((entry) => entry.kind === "zombie").map((entry) => entry.name),
  );
  const shadowedNames = verdicts
    .filter((entry) => entry.kind === "shadowed")
    .map((entry) => entry.name)
    .sort();
  const shadowedSet = new Set(shadowedNames);

  const globalBuilt: BuiltSkill[] = [];
  for (const name of [...expectedGlobal].sort()) {
    if (shadowedSet.has(name) || zombieNames.has(name)) continue;
    const skill = index.byName.get(name);
    if (skill === undefined) continue;
    globalBuilt.push(buildSkillDocument(skill, global, globalState, lock, overrides, upstream));
  }

  // 项目站点只算受管的名字：自有技能与 mode: project 引用；失效引用单独成 broken-ref。
  const projectBuilt: BuiltSkill[] = [];
  const brokenBuilt: SkillDocument[] = [];
  if (project !== null) {
    for (const name of [...declaredProject].sort()) {
      if (zombieNames.has(name)) continue;
      if (brokenNames.has(name)) {
        brokenBuilt.push(brokenSkillDocument(name, project.id));
        continue;
      }
      const skill = index.projectSkills.get(name) ?? index.byName.get(name);
      if (skill === undefined) continue;
      projectBuilt.push(buildSkillDocument(skill, project, projectState, lock, overrides, upstream));
    }
  }

  const built = [...globalBuilt, ...projectBuilt];
  const skills = [...built.map((entry) => entry.doc), ...brokenBuilt];

  for (const entry of built) {
    if (entry.behind === null) continue;
    const message = `${prefixOf(entry.doc.site)} ${entry.doc.name} 落后上游（${entry.behind.pinned} → ${entry.behind.latest}）`;
    warnings.push({ code: "behind", site: entry.doc.site, name: entry.doc.name, message });
    warningLines.push(`警告：${message}`);
  }

  for (const entry of built) {
    if (entry.baseline === null || entry.baseline.length === 0) continue;
    // 信息面：锚点还能命中不代表补丁还成立，把上游动过的文件摆出来让人判断。
    warningLines.push(
      `提示：${prefixOf(entry.doc.site)} ${entry.doc.name} 的覆盖层基线已过期（上游改过 ${entry.baseline.join("、")}）；`
      + "按当前内容重跑 collect --to override --replace",
    );
  }

  for (const entry of built) {
    if (entry.doc.status !== "override-stale" || entry.record === null) continue;
    const message = `${prefixOf(entry.doc.site)} ${entry.doc.name} 的覆盖层失配（${entry.record}），本次不投射、保留已部署版本`;
    warnings.push({ code: "override-stale", site: entry.doc.site, name: entry.doc.name, message });
    warningLines.push(`警告：${message}`);
  }

  for (const entry of broken) {
    const candidates = entry.alias_candidates;
    const message = `${prefixOf(project?.id ?? "")}${entry.name} 的引用失效（broken-ref）`
      + (candidates.length === 0 ? "，没有别名候选" : `，别名候选：${candidates.join("、")}`);
    warnings.push({ code: "broken-ref", site: project?.id ?? "global", name: entry.name, message });
    warningLines.push(`警告：${message}`);
  }

  const summary = tally(skills, anomalies.length);

  const declinedDocuments: DeclinedDocument[] = project === null
    ? []
    : declined
      .map((entry) => ({ name: entry.name, site: project.id, reason: entry.reason }))
      .sort((left, right) => compareKeys(left.name, right.name));

  const projects: ProjectDocument[] = [];
  if (project !== null) {
    projects.push({
      project: project.id,
      requires: requires.map((entry) => ({
        name: entry.name,
        mode: entry.mode,
        resolved: entry.resolved,
      })),
      broken_ref: broken,
      shadowed: shadowedNames,
    });
  }

  const snapshots = [
    ...readSnapshots(global.meta_dir, "global"),
    ...(project === null ? [] : readSnapshots(project.meta_dir, project.id)),
  ].sort((left, right) => compareKeys(
    `${left.ts}|${left.site}|${left.reason}|${left.name ?? ""}`,
    `${right.ts}|${right.site}|${right.reason}|${right.name ?? ""}`,
  ));

  const doc: StatusDocument = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    site: "global",
    build: buildInfo(),
    summary,
    skills,
    orphans: sortAnomalies(anomalies),
    declined: declinedDocuments,
    warnings: warnings.sort((left, right) => compareKeys(
      `${left.site}|${left.name}|${left.code}`,
      `${right.site}|${right.name}|${right.code}`,
    )),
    snapshots,
    last_clean_sync: globalState?.last_clean_sync ?? null,
    projects,
  };

  const orphanCounts = new Map<string, number>();
  for (const anomaly of anomalies) {
    if (anomaly.kind !== "orphan") continue;
    orphanCounts.set(anomaly.site, (orphanCounts.get(anomaly.site) ?? 0) + 1);
  }
  for (const [site, count] of [...orphanCounts].sort(([left], [right]) => compareKeys(left, right))) {
    const label = site === "global" ? "全局站点" : `项目 ${site} `;
    warningLines.push(`警告：${label}有 ${count} 个未纳管的技能（orphan）`);
  }

  const globalSkills = globalBuilt.map((entry) => entry.doc);
  const humanParts = [
    `${global.label} ${global.deploy_dir}：${countsLine(tally(globalSkills, 0))}`,
    ...globalBuilt.flatMap(skillLines),
  ];
  if (project !== null) {
    humanParts.push(
      `${project.label} ${project.deploy_dir}：requires ${requires.length}，orphan ${orphanCounts.get(project.id) ?? 0}`,
      ...projectBuilt.flatMap(skillLines),
      ...brokenBuilt.map((doc) => `  ${doc.name}  ${doc.status}`),
    );
  }
  const human = humanParts.join("\n");

  return {
    doc,
    human,
    warnings: warningLines,
    writeDirs: project === null ? [global.meta_dir] : [global.meta_dir, project.meta_dir],
  };
}

function buildSkillDocument(
  skill: RegistrySkill,
  site: Site,
  state: ReturnType<typeof readState>,
  lock: ReturnType<typeof readLock>,
  overrides: Map<string, OverrideRecord>,
  upstream: UpstreamDocument | null,
): BuiltSkill {
  const entry = state?.skills[skill.name];
  const deployedDir = join(site.deploy_dir, skill.name);
  const deployed = existsSync(join(deployedDir, "SKILL.md"));

  const record = overrides.get(skill.name);
  // 覆盖层适用判断与期望哈希只在 expectedContent 里算一次，与 deploy.planSkill 同一口径。
  const expected = expectedContent(skill, site.target, overrides);
  // 基线差异只做信息面：补丁写完以后上游动过哪些文件。不改任何判定词。
  const baseline = expected.applied && record?.based_on != null
    ? diffHashes(record.based_on, hashDirectory(skill.dir)).sort()
    : null;

  // state 是部署事实的唯一权威：没有记录就视为未部署，内容碰巧一样也不算 clean。
  let status: Lifecycle = "missing";
  let driftFiles: string[] = [];
  if (deployed && entry !== undefined) {
    const actual = hashDirectory(deployedDir);
    const recorded = entry.rendered_sha256;
    // clean 的基准是「上次部署记录」：只回答本地有没有改过。
    // 记录缺哈希时才退回当前期望；中心仓是否有新内容由 sync 判，不在状态词里表达。
    const baseline = recorded !== undefined && Object.keys(recorded).length > 0
      ? recorded
      : expected.rendered_sha256;
    driftFiles = diffHashes(baseline, actual);
    status = driftFiles.length === 0 ? "clean" : "drifted";

    if (expected.diagnostics.length === 0 && expected.applied
      && sameHashes(expected.rendered_sha256, actual)) {
      status = "overridden";
      driftFiles = [];
    }
  }

  const diagnostics: OverrideDiagnostic[] = [];
  if (expected.diagnostics.length > 0) {
    // 失配是阻断信号：不产出渲染内容、不判 clean，保留上一个已部署版本。
    status = "override-stale";
    driftFiles = [];
    diagnostics.push(...expected.diagnostics);
  }

  const pack = skill.pack ?? skill.intent.upstream ?? null;
  const lockPack = pack === null ? undefined : lock?.packs[pack];

  // held 只看 lock.hold 是否存在：有意停留不需要观测，有观测时补一句上游已到哪。
  // 其余三词（behind / diverged / baseline-behind）都是相对观测的判断，没有观测不产生。
  let note: string | null = null;
  let behind: { pinned: string; latest: string } | null = null;
  const observation = pack === null ? undefined : upstream?.packs[pack];
  const pinnedRef = lockPack?.resolved_ref ?? skill.intent.pinned ?? null;
  const heldRef = lockPack?.hold?.ref ?? null;
  if (status !== "override-stale" && heldRef !== null && heldRef.length > 0) {
    // 刻意的决定：只留一行提示，不告警。
    status = "held";
    const latest = observation?.latest_ref ?? null;
    note = latest === null ? `held at ${heldRef}` : `held at ${heldRef}（上游已有 ${latest}）`;
  } else if (observation !== undefined && status !== "override-stale") {
    const latest = observation.latest_ref;
    const baseline = baselineCommitOf(skill);
    if (skill.scope === "fork" && baseline !== null && baseline !== observation.latest_commit) {
      // 自有变体可以长期停在旧基线上：只提示，不阻断。
      status = "baseline-behind";
      note = `基线 ${baseline.slice(0, 7)} 落后上游 ${observation.latest_commit.slice(0, 7)}`;
    } else if (status !== "missing" && pinnedRef !== null && pinnedRef !== latest) {
      status = status === "drifted" ? "diverged" : "behind";
      behind = { pinned: pinnedRef, latest };
    }
  }

  return {
    doc: {
      name: skill.name,
      site: site.id,
      scope: skill.scope,
      status,
      version: lockPack?.version ?? null,
      upstream: skill.intent.upstream ?? skill.pack,
      pinned: lockPack?.resolved_ref ?? skill.intent.pinned ?? null,
      held_ref: lockPack?.hold?.ref ?? null,
      override: record?.path ?? null,
      adopted: skill.intent.adopted ?? null,
      shadows: skill.intent.shadows ?? null,
      last_sync: entry?.deployed_at ?? null,
      last_restore: entry?.last_restore ?? null,
      drift_files: driftFiles,
    },
    record: record?.path ?? null,
    diagnostics,
    note,
    behind,
    baseline,
  };
}

/** 引用失效：源不在中心仓里，项目里的旧副本照旧存在，状态词只报这一件事。 */
function brokenSkillDocument(name: string, site: string): SkillDocument {
  return {
    name,
    site,
    scope: "unknown",
    status: "broken-ref",
    version: null,
    upstream: null,
    pinned: null,
    held_ref: null,
    override: null,
    adopted: null,
    shadows: null,
    last_sync: null,
    last_restore: null,
    drift_files: [],
  };
}

/**
 * 诊断型读盘：status 不得因为一份坏记录整轮失败。
 * 坏文件降级成一条 unreadable-record 告警，并按「没有该记录」继续盘点，整体仍退出 0。
 */
function readRecordOrWarn<T>(
  path: string,
  site: string,
  read: () => T | null,
  warnings: WarningDocument[],
  warningLines: string[],
): T | null {
  try {
    return read();
  } catch (error) {
    // 底层读取错误通常已带路径；没带就补上，保证告警点名文件，然后再补「怎么继续」。
    const detail = (error as Error).message;
    const message = `${detail.includes(path) ? detail : `${path} 无法读取：${detail}`}；本次按没有该记录计算`;
    warnings.push({ code: "unreadable-record", site, name: "", message });
    warningLines.push(`警告：${message}`);
    return null;
  }
}

function tally(skills: readonly SkillDocument[], orphans: number): Record<string, number> {
  const summary: Record<string, number> = {};
  for (const word of LIFECYCLES) summary[word] = 0;
  for (const skill of skills) summary[skill.status] = (summary[skill.status] ?? 0) + 1;
  summary.orphans = orphans;
  return summary;
}

function prefixOf(site: string): string {
  return site === "global" || site === "" ? "全局站点的" : `项目 ${site} 的`;
}

/** fork 的基线记录是对象：commit 权威，ref 只供人读。 */
function baselineCommitOf(skill: RegistrySkill): string | null {
  const derived = skill.intent.derived_from;
  if (derived === null || typeof derived !== "object" || Array.isArray(derived)) return null;
  const commit = (derived as Record<string, unknown>).commit;
  return typeof commit === "string" && commit.length > 0 ? commit : null;
}

function sameHashes(left: Record<string, string>, right: Record<string, string>): boolean {
  const names = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const name of names) {
    if (left[name] !== right[name]) return false;
  }
  return true;
}

/** 覆盖层失配的诊断：给文件名、行号与关键子串，人据此决定 re-anchor / drop / fork。 */
function skillLines(entry: BuiltSkill): string[] {
  const head = `  ${entry.doc.name}  ${entry.doc.status}`;
  const lines = [entry.note === null ? head : `${head}  ${entry.note}`];
  if (entry.diagnostics.length === 0) return lines;

  lines.push(`    覆盖层 ${entry.record ?? ""} 失配：该技能本次不投射，保留已部署版本`);
  for (const diagnostic of entry.diagnostics) {
    lines.push(`    ${diagnostic.message}`);
    for (const hit of diagnostic.hits) {
      lines.push(`      ${diagnostic.file}:${hit.line}`);
      for (const context of hit.context) lines.push(`        ${context}`);
    }
  }
  return lines;
}


/** 一个（站点, 名字）的最终结论：先命中先定，不靠集合残差。 */
type VerdictKind = AnomalyKind | "managed" | "declined";

interface SiteVerdict {
  kind: VerdictKind;
  name: string;
  site: string;
  /** 人读的一句话；managed / declined 不需要解释，为 null。 */
  message: string | null;
  /** 同时在 warnings[] 里出现的代号；不需要告警时为 null。 */
  code: string | null;
  /** 告警记在哪个站点：遮蔽记在遮蔽者（项目）上，其余记在结论自身站点。 */
  warningSite: string;
}

interface ClassifyInput {
  globalId: string;
  projectId: string | null;
  globalNames: ReadonlySet<string>;
  projectNames: ReadonlySet<string>;
  /** 中心仓里声明投到全局站点的名字。 */
  expectedGlobal: ReadonlySet<string>;
  /** 项目里声明过的名字：自有技能、mode: project 引用、失效引用。 */
  declaredProject: ReadonlySet<string>;
  declined: ReadonlySet<string>;
  isDeleted: (name: string) => boolean;
}

/**
 * 站点上的每个名字判一次，返回封闭结论表。
 *
 * 优先级固定：declined → zombie → shadowed → managed → orphan。
 * orphans[] / warnings[] / 计数 / 人读告警都从这里投影；改优先级只改这个函数。
 */
function classifySites(input: ClassifyInput): SiteVerdict[] {
  const verdicts: SiteVerdict[] = [];
  const { globalId, projectId, projectNames, expectedGlobal, declaredProject, declined, isDeleted } = input;

  for (const name of [...input.globalNames].sort()) {
    if (declined.has(name)) {
      verdicts.push({ kind: "declined", name, site: globalId, message: null, code: null, warningSite: globalId });
      continue;
    }
    if (isDeleted(name)) {
      verdicts.push({
        kind: "zombie",
        name,
        site: globalId,
        message: `全局站点的 ${name} 已被 aliases.json 标记删除（zombie）`,
        code: "zombie",
        warningSite: globalId,
      });
      continue;
    }
    // 遮蔽：项目留着同名副本又没声明它，全局这份就不生效——异常记在全局，遮蔽者是项目。
    if (projectId !== null && projectNames.has(name) && !declaredProject.has(name)) {
      verdicts.push({
        kind: "shadowed",
        name,
        site: globalId,
        message: `项目 ${projectId} 的 ${name} 遮蔽全局 ${name}`,
        code: "shadowed-copy",
        warningSite: projectId,
      });
      continue;
    }
    if (expectedGlobal.has(name)) {
      verdicts.push({ kind: "managed", name, site: globalId, message: null, code: null, warningSite: globalId });
      continue;
    }
    verdicts.push({
      kind: "orphan",
      name,
      site: globalId,
      message: `全局站点的 ${name} 未纳管（orphan）`,
      code: null,
      warningSite: globalId,
    });
  }

  if (projectId === null) return verdicts;

  for (const name of [...projectNames].sort()) {
    if (declined.has(name)) {
      verdicts.push({ kind: "declined", name, site: projectId, message: null, code: null, warningSite: projectId });
      continue;
    }
    if (isDeleted(name)) {
      verdicts.push({
        kind: "zombie",
        name,
        site: projectId,
        message: `项目 ${projectId} 的 ${name} 已被 aliases.json 标记删除（zombie）`,
        code: "zombie",
        warningSite: projectId,
      });
      continue;
    }
    if (declaredProject.has(name)) {
      verdicts.push({ kind: "managed", name, site: projectId, message: null, code: null, warningSite: projectId });
      continue;
    }
    // 同名副本遮蔽了全局那份：它自己不是异常，异常记在上面全局那条结论上。
    if (input.globalNames.has(name)) continue;
    verdicts.push({
      kind: "orphan",
      name,
      site: projectId,
      message: `项目 ${projectId} 的 ${name} 未纳管（orphan）`,
      code: null,
      warningSite: projectId,
    });
  }

  return verdicts;
}

function scanSkillNames(deployDir: string): Set<string> {
  return new Set(skillDirectories(deployDir));
}

function countsLine(summary: Record<string, number>): string {
  const base = ["clean", "drifted", "missing"];
  const words = [...base, ...LIFECYCLES.filter((word) => !base.includes(word) && (summary[word] ?? 0) > 0)];
  return words.map((word) => `${word} ${summary[word] ?? 0}`).join("，");
}

function sortAnomalies(entries: OrphanDocument[]): OrphanDocument[] {
  return [...entries].sort((left, right) => compareKeys(left.site, right.site)
    || compareKeys(left.kind, right.kind)
    || compareKeys(left.name, right.name));
}