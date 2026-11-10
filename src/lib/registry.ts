import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "./errors.js";
import { readJsonFile } from "./json.js";
import { compareKeys } from "./order.js";
import { GLOBAL_TARGET, isDirectory } from "./sites.js";

export type Scope = "public" | "vendor" | "fork" | "project" | "local";

export interface SkillIntent {
  scope?: string;
  targets?: string[];
  /** 只投项目站点，永不进全局。与 targets 含全局站点同时出现是硬错。 */
  project_only?: boolean;
  /** 与本技能互斥的技能名：同一项目站点上只允许出现其中一个。 */
  excludes?: string[];
  upstream?: string;
  pinned?: string;
  derived_from?: unknown;
  only_on?: string[];
  adopted?: unknown;
  shadows?: unknown;
}

export interface RegistrySkill {
  name: string;
  scope: Scope;
  dir: string;
  intent: SkillIntent;
  /** vendor 包名或 fork 的上游包名；其它来源为 null。 */
  pack: string | null;
  /** fork 的变体名；其它来源为 null。 */
  variant: string | null;
  /** project scope 所属的项目；其它来源为 null。 */
  project: string | null;
}

export interface RegistryIndex {
  root: string | null;
  skills: RegistrySkill[];
  /** 全局站点要铺的技能，已按 active_forks 选好变体，同名 fork 优先。 */
  byName: Map<string, RegistrySkill>;
  /** 当前项目在 projects/<name>/ 下的技能。 */
  projectSkills: Map<string, RegistrySkill>;
  /** 中心仓里出现过的所有 name（含所有项目），用于引用失效判定。 */
  allNames: Set<string>;
}

export interface RegistryOptions {
  activeForks: Record<string, string>;
  project: string | null;
}

/**
 * 读五类来源并按 name 建索引。同一 scope 内撞名是配置错误，直接抛错；
 * 跨 scope 只在「项目遮蔽全局」与「活跃 fork 替换上游同名技能」两处合法。
 */
export function readRegistry(root: string | null, options: RegistryOptions): RegistryIndex {
  const empty: RegistryIndex = {
    root,
    skills: [],
    byName: new Map(),
    projectSkills: new Map(),
    allNames: new Set(),
  };
  if (root === null || !isDirectory(root)) return empty;

  const skills: RegistrySkill[] = [];
  const buckets = new Map<string, RegistrySkill[]>();

  const add = (skill: RegistrySkill): void => {
    skills.push(skill);
    const key = skill.scope === "project"
      ? `project:${skill.project}:${skill.name}`
      : skill.scope === "fork"
        ? `fork:${skill.name}:${skill.variant ?? ""}`
        : `${skill.scope}:${skill.name}`;
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [skill]);
    else bucket.push(skill);
  };

  for (const name of skillDirectories(join(root, "public"))) {
    add(makeSkill(join(root, "public", name), name, "public", null, null, null));
  }

  for (const pack of subdirectories(join(root, "vendor"))) {
    const packDir = join(root, "vendor", pack);
    for (const name of skillDirectories(packDir)) {
      add(makeSkill(join(packDir, name), name, "vendor", pack, null, null));
    }
  }

  for (const dirName of subdirectories(join(root, "forks"))) {
    const split = dirName.lastIndexOf("@");
    if (split <= 0 || split === dirName.length - 1) continue;
    const name = dirName.slice(0, split);
    const variant = dirName.slice(split + 1);
    add(makeSkill(join(root, "forks", dirName), name, "fork", null, variant, null));
  }

  for (const project of subdirectories(join(root, "projects"))) {
    const projectDir = join(root, "projects", project);
    for (const name of skillDirectories(projectDir)) {
      add(makeSkill(join(projectDir, name), name, "project", null, null, project));
    }
  }

  for (const name of skillDirectories(join(root, "local"))) {
    add(makeSkill(join(root, "local", name), name, "local", null, null, null));
  }

  // project_only 与「铺全局」是互斥声明：同时写出来时不能猜哪个算数。
  for (const skill of skills) {
    if (skill.intent.project_only !== true) continue;
    if ((skill.intent.targets ?? []).includes(GLOBAL_TARGET)) {
      throw new CliError(
        `${skill.name} 声明了 project_only，却把 ${GLOBAL_TARGET} 列进 targets：`
        + `二者互斥，删掉全局 target 或去掉 project_only（${skill.dir}）`,
      );
    }
  }

  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;
    const first = bucket[0];
    if (first === undefined) continue;
    const where = first.scope === "project" ? `项目 ${first.project ?? ""}` : first.scope;
    throw new CliError(
      `同 scope 撞名：${where} 下的 ${first.name} 出现 ${bucket.length} 次：${paths(bucket)}`,
    );
  }

  const globalSkills = skills.filter((skill) => skill.scope !== "project");
  const deployable = globalSkills.filter(
    (skill) => skill.scope !== "fork" || options.activeForks[skill.name] === skill.variant,
  );
  const forkNames = new Set(
    deployable.filter((skill) => skill.scope === "fork").map((skill) => skill.name),
  );
  const candidates = new Map<string, RegistrySkill[]>();
  for (const skill of deployable) {
    if (skill.scope !== "fork" && forkNames.has(skill.name)) continue;
    const bucket = candidates.get(skill.name);
    if (bucket === undefined) candidates.set(skill.name, [skill]);
    else bucket.push(skill);
  }

  const byName = new Map<string, RegistrySkill>();
  for (const [name, bucket] of candidates) {
    if (bucket.length > 1) {
      const scopes = bucket.map((skill) => skill.scope).join("、");
      throw new CliError(`跨 scope 撞名且没有 fork 变体可裁决：${name}（${scopes}）：${paths(bucket)}`);
    }
    const only = bucket[0];
    if (only !== undefined) byName.set(name, only);
  }

  const projectSkills = new Map<string, RegistrySkill>();
  for (const skill of skills) {
    if (skill.scope === "project" && skill.project === options.project) {
      projectSkills.set(skill.name, skill);
    }
  }

  return {
    root,
    skills,
    byName,
    projectSkills,
    allNames: new Set(skills.map((skill) => skill.name)),
  };
}

/** skill.json 的 targets 缺省视为铺全局；[] 表示不铺；project_only 一律不铺。 */
export function targetsGlobal(skill: RegistrySkill, target: string): boolean {
  if (skill.scope === "project") return false;
  if (skill.intent.project_only === true) return false;
  const targets = skill.intent.targets;
  if (targets === undefined) return true;
  return targets.includes(target);
}

function makeSkill(
  dir: string,
  name: string,
  scope: Scope,
  pack: string | null,
  variant: string | null,
  project: string | null,
): RegistrySkill {
  return { name, scope, dir, intent: readIntent(dir, name), pack, variant, project };
}

function readIntent(dir: string, name: string): SkillIntent {
  const path = join(dir, "skill.json");
  if (!existsSync(path)) return {};
  let raw: Record<string, unknown>;
  try {
    raw = readJsonFile<Record<string, unknown>>(path);
  } catch (error) {
    throw new CliError(`技能 ${name} 的 skill.json 无法读取：${(error as Error).message}`);
  }

  const intent: SkillIntent = {};
  if (typeof raw.scope === "string") intent.scope = raw.scope;
  if (Array.isArray(raw.targets)) {
    intent.targets = raw.targets.filter((item): item is string => typeof item === "string");
  }
  if (raw.project_only !== undefined) {
    if (typeof raw.project_only !== "boolean") {
      throw new CliError(`技能 ${name} 的 skill.json project_only 必须是布尔值`);
    }
    intent.project_only = raw.project_only;
  }
  if (Array.isArray(raw.excludes)) {
    intent.excludes = raw.excludes.filter((item): item is string => typeof item === "string");
  }
  if (typeof raw.upstream === "string") intent.upstream = raw.upstream;
  if (typeof raw.pinned === "string") intent.pinned = raw.pinned;
  if (Array.isArray(raw.only_on)) {
    intent.only_on = raw.only_on.filter((item): item is string => typeof item === "string");
  }
  if (raw.derived_from !== undefined) intent.derived_from = raw.derived_from;
  if (raw.adopted !== undefined) intent.adopted = raw.adopted;
  if (raw.shadows !== undefined) intent.shadows = raw.shadows;
  return intent;
}

function subdirectories(dir: string): string[] {
  if (!isDirectory(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(compareKeys);
}

/** 只有含 SKILL.md 的目录才是技能。中心仓与站点两侧共用这一份判据。 */
export function skillDirectories(dir: string): string[] {
  return subdirectories(dir).filter((name) => existsSync(join(dir, name, "SKILL.md")));
}

function paths(skills: readonly RegistrySkill[]): string {
  return skills.map((skill) => skill.dir).sort().join("、");
}
