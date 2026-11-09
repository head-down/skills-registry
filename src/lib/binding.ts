import { existsSync } from "node:fs";
import { join } from "node:path";
import { hashDirectory } from "./hash.js";
import type { AliasEntry, ProjectManifest, SiteState } from "./local-files.js";
import type { RegistryIndex, RegistrySkill } from "./registry.js";
import type { Site } from "./sites.js";

/**
 * 引用（requires）的解析与校验。
 *
 * 中心仓不存在消费者清单：项目在自己的 .skills.json 里声明需要什么，CLI 只负责把它
 * 解析成「源技能 + 一种模式 + 是否已满足」。状态词与投射共用这里的判定，避免两套口径。
 */

export interface BrokenRef {
  name: string;
  /** aliases.json 里与它相关的名字：它指向的新名，以及指向它的旧名。 */
  alias_candidates: string[];
}

export interface ResolvedRequire {
  name: string;
  mode: "global" | "project";
  /** 解析到的源技能；源不存在时为 null。 */
  skill: RegistrySkill | null;
  /** 源在中心仓里找不到（被删除或改名），也可能只属于别的项目。 */
  broken: boolean;
  /** 该声明是否已经满足：global 看全局站点，project 看项目站点。 */
  resolved: boolean;
  reason: string | null;
}

export interface RequireContext {
  globalSite: Site;
  globalState: SiteState | null;
  projectSite: Site;
  projectState: SiteState | null;
}

/**
 * 逐条解析 requires，同名只保留第一次声明（重复声明不产生两份副本）。
 * mode 缺省在读取 .skills.json 时已归一为 global，这里不再兜底。
 */
export function resolveRequires(
  manifest: ProjectManifest,
  index: RegistryIndex,
  context: RequireContext,
): ResolvedRequire[] {
  const seen = new Set<string>();
  const out: ResolvedRequire[] = [];

  for (const entry of manifest.requires) {
    if (seen.has(entry.name)) continue;
    seen.add(entry.name);

    const skill = entry.mode === "global"
      ? index.byName.get(entry.name) ?? null
      : index.byName.get(entry.name) ?? index.projectSkills.get(entry.name) ?? null;

    if (skill === null) {
      out.push({
        name: entry.name,
        mode: entry.mode,
        skill: null,
        broken: true,
        resolved: false,
        reason: index.allNames.has(entry.name)
          ? "源不在全局或本项目可投射的范围里"
          : "源已被删除或改名",
      });
      continue;
    }

    // project_only 的语义是「只投项目站点」：全局站点永远不会有它，别让人写错模式。
    if (entry.mode === "global" && skill.intent.project_only === true) {
      out.push({
        name: entry.name,
        mode: entry.mode,
        skill: null,
        broken: true,
        resolved: false,
        reason: `${skill.name} 只投项目站点，不铺全局；把引用改成 mode: project`,
      });
      continue;
    }

    // local 是本机独占：只铺全局站点，不允许借引用拷进项目目录。
    if (entry.mode === "project" && skill.scope === "local") {
      out.push({
        name: entry.name,
        mode: entry.mode,
        skill: null,
        broken: true,
        resolved: false,
        reason: `${skill.name} 是 local 技能，本机独占，不投射到项目站点`,
      });
      continue;
    }

    const target = entry.mode === "global" ? context.globalSite : context.projectSite;
    const state = entry.mode === "global" ? context.globalState : context.projectState;
    const resolved = deployedFromSource(skill, target, state);
    out.push({
      name: entry.name,
      mode: entry.mode,
      skill,
      broken: false,
      resolved,
      reason: resolved
        ? null
        : entry.mode === "global"
          ? "全局站点未投射该技能或来源不匹配"
          : "项目站点未投射该技能或来源不匹配",
    });
  }

  // 互斥声明：同一个项目站点上两份只能来一份（例如 teach 与 teach-for-drill）。
  // 双方都判失效：不猜哪份算数，也不悄悄留一份。
  const projectEntries = new Map(
    out.filter((entry) => entry.skill !== null && entry.mode === "project")
      .map((entry) => [entry.name, entry]),
  );
  for (const entry of projectEntries.values()) {
    const excludes = entry.skill?.intent.excludes ?? [];
    for (const other of excludes) {
      const peer = projectEntries.get(other);
      if (peer === undefined || peer === entry) continue;
      const reason = `${entry.name} 与 ${other} 互斥：一个项目只能装其中一个`;
      entry.broken = true;
      entry.skill = null;
      entry.resolved = false;
      entry.reason = reason;
      peer.broken = true;
      peer.skill = null;
      peer.resolved = false;
      peer.reason = reason;
    }
  }

  return out;
}

/**
 * 「已投射且来源匹配」：站点上有目录，state 记着这次部署，且记录的源哈希
 * 等于中心仓当前内容。不把本地 drift 算作来源不匹配——那是另一个状态词。
 */
function deployedFromSource(skill: RegistrySkill, site: Site, state: SiteState | null): boolean {
  if (!existsSync(join(site.deploy_dir, skill.name, "SKILL.md"))) return false;
  const entry = state?.skills[skill.name];
  if (entry === undefined || entry.source_sha256 === undefined) return false;
  const source = hashDirectory(skill.dir);
  const names = new Set([...Object.keys(source), ...Object.keys(entry.source_sha256)]);
  for (const name of names) {
    if (source[name] !== entry.source_sha256[name]) return false;
  }
  return true;
}

/**
 * 别名候选来自 aliases.json 的两个方向：这个坏名当初指向的新名，以及指向这个
 * 坏名的旧名。两个方向都是「人工重链可能的目标」，status 打印出来由人决定。
 */
export function aliasCandidates(aliases: Map<string, AliasEntry>, name: string): string[] {
  const out = new Set<string>();
  const own = aliases.get(name);
  if (own !== undefined && own.deleted !== true && own.to !== undefined) out.add(own.to);
  for (const [old, entry] of aliases) {
    if (old === name || entry.deleted === true) continue;
    if (entry.to === name) out.add(old);
  }
  return [...out].sort();
}

export function brokenRefs(
  requires: readonly ResolvedRequire[],
  aliases: Map<string, AliasEntry>,
): BrokenRef[] {
  return requires
    .filter((entry) => entry.broken)
    .map((entry) => ({ name: entry.name, alias_candidates: aliasCandidates(aliases, entry.name) }))
    .sort((left, right) => left.name.localeCompare(right.name));
}
