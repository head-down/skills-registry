import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { CliError } from "./errors.js";
import { diffHashes, hashDirectory } from "./hash.js";
import {
  readAliases,
  readLock,
  readProjectManifest,
  readSnapshots,
  readState,
  type SnapshotRecord,
} from "./local-files.js";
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
  broken_ref: string[];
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

  const projectRoot = findProjectRoot(options.cwd);
  const manifest = projectRoot === null ? null : readProjectManifest(projectRoot);
  const projectName = projectRoot === null ? null : manifest?.project ?? basename(projectRoot);
  const project = projectRoot === null ? null : projectSite(projectRoot, projectName ?? basename(projectRoot));

  const registryRoot = config.registry === null ? null : expandPath(config.registry, options.home);
  const index = readRegistry(registryRoot, {
    activeForks: config.active_forks,
    project: projectName,
  });
  const overrides = readOverrides(registryRoot);
  assertOverrideScopes(overrides, index);
  const lock = readLock(registryRoot);
  const aliases = readAliases(registryRoot);
  // 观测只读：status 永不联网，也不改写这份快照。
  const upstream = readUpstream(global.meta_dir);

  const globalNames = scanSkillNames(global.deploy_dir);
  const projectNames = project === null ? new Set<string>() : scanSkillNames(project.deploy_dir);
  const globalState = readState(global.meta_dir);

  const declined = manifest?.declined ?? [];
  const declinedNames = new Set(declined.map((entry) => entry.name));
  const isDeleted = (name: string): boolean => aliases.get(name)?.deleted === true;

  const shadowedNames = project === null
    ? []
    : [...projectNames]
      .filter((name) => globalNames.has(name) && !isDeleted(name))
      .sort();

  const anomalies: OrphanDocument[] = [];
  const warnings: WarningDocument[] = [];
  const warningLines: string[] = [];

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
  const expectedProject = new Set(index.projectSkills.keys());
  const projectDeclared = manifest?.requires.filter((entry) => entry.mode === "project") ?? [];
  for (const entry of projectDeclared) expectedProject.add(entry.name);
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

  const built: BuiltSkill[] = [];
  const zombieNames = new Set(
    anomalies.filter((entry) => entry.kind === "zombie").map((entry) => entry.name),
  );
  for (const name of [...expectedGlobal].sort()) {
    if (shadowedSet.has(name) || zombieNames.has(name)) continue;
    const skill = index.byName.get(name);
    if (skill === undefined) continue;
    built.push(buildSkillDocument(skill, global, globalState, lock, overrides, upstream));
  }
  const skills = built.map((entry) => entry.doc);

  for (const entry of built) {
    if (entry.behind === null) continue;
    const message = `${entry.doc.name} 落后上游（${entry.behind.pinned} → ${entry.behind.latest}）`;
    warnings.push({ code: "behind", site: "global", name: entry.doc.name, message });
    warningLines.push(`警告：${message}`);
  }

  for (const entry of built) {
    if (entry.doc.status !== "override-stale" || entry.record === null) continue;
    const message = `${entry.doc.name} 的覆盖层失配（${entry.record}），本次不投射、保留已部署版本`;
    warnings.push({ code: "override-stale", site: "global", name: entry.doc.name, message });
    warningLines.push(`警告：${message}`);
  }

  const summary: Record<string, number> = {};
  for (const word of LIFECYCLES) summary[word] = 0;
  for (const skill of skills) summary[skill.status] = (summary[skill.status] ?? 0) + 1;
  summary.orphans = anomalies.length;

  const declinedDocuments: DeclinedDocument[] = project === null
    ? []
    : declined
      .map((entry) => ({ name: entry.name, site: project.id, reason: entry.reason }))
      .sort((left, right) => left.name.localeCompare(right.name));

  const projects: ProjectDocument[] = [];
  if (project !== null) {
    const requires = (manifest?.requires ?? []).map((entry) => ({
      name: entry.name,
      mode: entry.mode,
      resolved: globalNames.has(entry.name),
    }));
    const broken = new Set(
      requires.map((entry) => entry.name).filter((name) => !index.allNames.has(name)),
    );
    projects.push({
      project: project.id,
      requires,
      broken_ref: [...broken].sort(),
      shadowed: shadowedNames,
    });
  }

  const snapshots = [
    ...readSnapshots(global.meta_dir, "global"),
    ...(project === null ? [] : readSnapshots(project.meta_dir, project.id)),
  ].sort((left, right) => `${left.ts}|${left.site}|${left.reason}|${left.name ?? ""}`
    .localeCompare(`${right.ts}|${right.site}|${right.reason}|${right.name ?? ""}`));

  const doc: StatusDocument = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    site: "global",
    build: buildInfo(),
    summary,
    skills,
    orphans: sortAnomalies(anomalies),
    declined: declinedDocuments,
    warnings: warnings.sort((left, right) => `${left.site}|${left.name}|${left.code}`
      .localeCompare(`${right.site}|${right.name}|${right.code}`)),
    snapshots,
    last_clean_sync: globalState?.last_clean_sync ?? null,
    projects,
  };

  const orphanCounts = new Map<string, number>();
  for (const anomaly of anomalies) {
    if (anomaly.kind !== "orphan") continue;
    orphanCounts.set(anomaly.site, (orphanCounts.get(anomaly.site) ?? 0) + 1);
  }
  for (const [site, count] of [...orphanCounts].sort(([left], [right]) => left.localeCompare(right))) {
    const label = site === "global" ? "全局站点" : `项目 ${site} `;
    warningLines.push(`警告：${label}有 ${count} 个未纳管的技能（orphan）`);
  }

  const human = [
    `${global.label} ${global.deploy_dir}：${countsLine(summary)}`,
    ...built.flatMap(skillLines),
    ...(project === null
      ? []
      : [`${project.label} ${project.deploy_dir}：requires ${projects[0]?.requires.length ?? 0}，orphan ${orphanCounts.get(project.id) ?? 0}`]),
  ].join("\n");

  return {
    doc,
    human,
    warnings: warningLines,
    writeDirs: project === null ? [global.meta_dir] : [global.meta_dir, project.meta_dir],
  };
}

function buildSkillDocument(
  skill: RegistrySkill,
  global: Site,
  state: ReturnType<typeof readState>,
  lock: ReturnType<typeof readLock>,
  overrides: Map<string, OverrideRecord>,
  upstream: UpstreamDocument | null,
): BuiltSkill {
  const entry = state?.skills[skill.name];
  const deployedDir = join(global.deploy_dir, skill.name);
  const deployed = existsSync(join(deployedDir, "SKILL.md"));

  const record = overrides.get(skill.name);
  const render = record !== undefined && overrideAppliesOn(record, GLOBAL_TARGET)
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

  // 上游四词只由 lock.json + upstream.json 推出；没有观测就一个都不产生。
  let note: string | null = null;
  let behind: { pinned: string; latest: string } | null = null;
  const observation = pack === null ? undefined : upstream?.packs[pack];
  const pinnedRef = lockPack?.resolved_ref ?? skill.intent.pinned ?? null;
  const heldRef = lockPack?.hold?.ref ?? null;
  if (observation !== undefined && status !== "override-stale") {
    const latest = observation.latest_ref;
    const baseline = baselineCommitOf(skill);
    if (heldRef !== null && heldRef.length > 0) {
      // 刻意的决定：只留一行提示，不告警。
      status = "held";
      note = `held at ${heldRef}（上游已有 ${latest}）`;
    } else if (skill.scope === "fork" && baseline !== null && baseline !== observation.latest_commit) {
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
  return [...entries].sort((left, right) => {
    const bySite = left.site.localeCompare(right.site);
    if (bySite !== 0) return bySite;
    const byKind = left.kind.localeCompare(right.kind);
    if (byKind !== 0) return byKind;
    return left.name.localeCompare(right.name);
  });
}
