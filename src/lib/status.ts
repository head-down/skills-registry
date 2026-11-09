import { existsSync, readdirSync } from "node:fs";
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
import { GLOBAL_TARGET, expandPath, findProjectRoot, globalSite, isDirectory, loadConfig, projectSite, type Site } from "./sites.js";
import { readRegistry, targetsGlobal, type RegistrySkill } from "./registry.js";
import {
  assertOverrideScopes,
  overrideAppliesOn,
  readOverrides,
  renderOverride,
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
  const overrides = readOverrides(registryRoot);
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

  // 遮蔽只算「没被声明过的同名副本」：mode: global 声明之下还留一份才算遮蔽。
  const shadowedNames = project === null
    ? []
    : [...projectNames]
      .filter((name) => globalNames.has(name) && !isDeleted(name) && !declaredProject.has(name))
      .sort();

  const anomalies: OrphanDocument[] = [];

  // zombie 优先：名字已在 aliases.json 标删除，盘上还在就是死名。
  for (const name of [...globalNames].sort()) {
    if (!declinedNames.has(name) && isDeleted(name)) {
      anomalies.push({ kind: "zombie", name, site: "global" });
    }
  }
  if (project !== null) {
    for (const name of [...projectNames].sort()) {
      if (!declinedNames.has(name) && isDeleted(name)) {
        anomalies.push({ kind: "zombie", name, site: project.id });
      }
    }
  }

  // 遮蔽链：全局那份是异常，项目副本是遮蔽者；逐层打印。
  for (const name of shadowedNames) {
    anomalies.push({ kind: "shadowed", name, site: "global" });
    const message = `项目 ${project?.id ?? ""} 的 ${name} 遮蔽全局 ${name}`;
    warnings.push({ code: "shadowed-copy", site: project?.id ?? "global", name, message });
    warningLines.push(`警告：${message}`);
  }

  const zombieSites = new Set(
    anomalies.filter((entry) => entry.kind === "zombie").map((entry) => `${entry.site}|${entry.name}`),
  );

  const expectedGlobal = new Set(
    [...index.byName.values()]
      .filter((skill) => targetsGlobal(skill, GLOBAL_TARGET))
      .map((skill) => skill.name),
  );
  const expectedProject = declaredProject;
  const shadowedSet = new Set(shadowedNames);

  // 普通 orphan：站点上有、没有任何记录管它。按站点一行计数，不逐条点名。
  for (const name of [...globalNames].sort()) {
    if (declinedNames.has(name)) continue;
    if (expectedGlobal.has(name) || shadowedSet.has(name) || zombieSites.has(`global|${name}`)) continue;
    anomalies.push({ kind: "orphan", name, site: "global" });
  }
  if (project !== null) {
    for (const name of [...projectNames].sort()) {
      if (declinedNames.has(name)) continue;
      if (expectedProject.has(name) || shadowedSet.has(name) || zombieSites.has(`${project.id}|${name}`)) continue;
      anomalies.push({ kind: "orphan", name, site: project.id });
    }
  }

  for (const anomaly of anomalies) {
    if (anomaly.kind !== "zombie") continue;
    const label = anomaly.site === "global" ? "全局站点" : `项目 ${anomaly.site} `;
    const message = `${label}的 ${anomaly.name} 已被 aliases.json 标记删除（zombie）`;
    warnings.push({ code: "zombie", site: anomaly.site, name: anomaly.name, message });
    warningLines.push(`警告：${message}`);
  }

  const zombieNames = new Set(
    anomalies.filter((entry) => entry.kind === "zombie").map((entry) => entry.name),
  );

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
    for (const name of [...expectedProject].sort()) {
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
  // 与 deploy.planSkill 同一条规则：覆盖层只套 public / vendor，项目 / fork 的同名技能不被它改写。
  const render = record !== undefined
    && (skill.scope === "public" || skill.scope === "vendor")
    && overrideAppliesOn(record, site.target ?? GLOBAL_TARGET)
    ? renderOverride(skill, record)
    : null;

  // state 是部署事实的唯一权威：没有记录就视为未部署，内容碰巧一样也不算 clean。
  let status: Lifecycle = "missing";
  let driftFiles: string[] = [];
  if (deployed && entry !== undefined) {
    const recorded = entry.rendered_sha256;
    // 无覆盖层时渲染内容就是源内容；有覆盖层时用渲染结果做兜底，避免把定制当成 drift。
    const expected = recorded !== undefined && Object.keys(recorded).length > 0
      ? recorded
      : render !== null && render.ok
        ? render.rendered_sha256
        : hashDirectory(skill.dir);
    driftFiles = diffHashes(expected, hashDirectory(deployedDir));
    status = driftFiles.length === 0 ? "clean" : "drifted";
  }

  const diagnostics: OverrideDiagnostic[] = [];
  if (render !== null && !render.ok) {
    // 失配是阻断信号：不产出渲染内容、不判 clean，保留上一个已部署版本。
    status = "override-stale";
    driftFiles = [];
    diagnostics.push(...render.diagnostics);
  } else if (render !== null && render.ok && deployed && entry !== undefined) {
    if (sameHashes(render.rendered_sha256, hashDirectory(deployedDir))) {
      status = "overridden";
      driftFiles = [];
    }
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

function scanSkillNames(deployDir: string): Set<string> {
  const names = new Set<string>();
  if (!isDirectory(deployDir)) return names;
  for (const entry of readdirSync(deployDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (existsSync(join(deployDir, entry.name, "SKILL.md"))) names.add(entry.name);
  }
  return names;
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
