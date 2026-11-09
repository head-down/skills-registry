import type { StateSkill, SiteState } from "./local-files.js";
import type { RegistryIndex } from "./registry.js";

/**
 * 站点上的这个名字是否归项目自己。
 *
 * 项目站点同时住着项目自有技能与引用副本，两者投放后同名同形，只能靠来源区分。
 * 先看中心仓的 projects/<p>/ —— 旧记录的 origin 缺失也能认出；
 * 再看记录里的 origin.type = project —— 中心仓条目已删，但部署与记录还在。
 */
export function projectOwned(index: RegistryIndex, name: string, entry: StateSkill): boolean {
  if (index.projectSkills.has(name)) return true;
  return originTypeOf(entry) === "project";
}

/** 项目站点上归项目自己的全部名字：sync 判断同名硬冲突时用。 */
export function projectOwnedNames(index: RegistryIndex, state: SiteState | null): Set<string> {
  const owned = new Set<string>(index.projectSkills.keys());
  for (const [name, entry] of Object.entries(state?.skills ?? {})) {
    if (originTypeOf(entry) === "project") owned.add(name);
  }
  return owned;
}

function originTypeOf(entry: StateSkill): string | null {
  const origin = entry.origin;
  if (origin === null || typeof origin !== "object" || Array.isArray(origin)) return null;
  const type = (origin as Record<string, unknown>).type;
  return typeof type === "string" ? type : null;
}
