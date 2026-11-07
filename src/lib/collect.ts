import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { CliError } from "./errors.js";
import { requireCleanRegistry, runGit, shortHeadSha } from "./git.js";
import { diffHashes, hashDirectory } from "./hash.js";
import { writeJsonFile } from "./json.js";
import { readProjectManifest, readState, type SiteState, type StateSkill } from "./local-files.js";
import { readRegistry, type RegistryIndex, type RegistrySkill } from "./registry.js";
import {
  expandPath,
  findProjectRoot,
  globalSite,
  isDirectory,
  loadConfig,
  projectSite,
  type Site,
} from "./sites.js";

export interface CollectOptions {
  home: string;
  cwd: string;
  /** --project：收回项目站点上的项目自有技能。 */
  project: boolean;
  /** 指定技能名；缺省收回所有有改动的 fork / project 技能。 */
  name?: string;
}

export interface CollectRun {
  doc: Record<string, unknown>;
  human: string;
  warnings: string[];
}

interface Collected {
  name: string;
  target: string;
  files: string[];
  commit: string | null;
}

/**
 * collect：deploy → registry，把部署目录里的改动收进资产。
 *
 * 只对 fork / project 生效：引用技能的本地改动必须显式选择（sync --force 丢弃，或
 * fork 升格），不能被 collect 悄悄收编。一个技能一次 commit。
 */
export function runCollect(options: CollectOptions): CollectRun {
  const config = loadConfig(options.home);
  const registryRoot = resolveRegistryRoot(config.registry, options.home);
  requireCleanRegistry(registryRoot);

  const project = options.project ? resolveProject(options.cwd) : null;
  const site = project === null
    ? globalSite(options.home, config)
    : projectSite(project.root, project.name);

  const index = readRegistry(registryRoot, {
    activeForks: config.active_forks,
    project: project?.name ?? null,
  });
  const state = readState(site.meta_dir);
  if (state === null) {
    if (options.name !== undefined) {
      throw new CliError(`没有 ${options.name} 的部署记录：先 sync 让部署目录与中心仓一致`);
    }
    return {
      warnings: [],
      human: `${site.label}还没有部署记录，没有可收回的改动`,
      doc: { schema_version: 1, site: site.id, ok: true, collected: [], skipped: [] },
    };
  }

  const collected: Collected[] = [];
  const skipped: string[] = [];
  const nextSkills = { ...state.skills };

  const names = options.name === undefined
    ? Object.keys(state.skills).sort()
    : [options.name];

  for (const name of names) {
    const entry = state.skills[name];
    if (entry === undefined) {
      if (options.name !== undefined) {
        throw new CliError(`没有 ${name} 的部署记录：先 sync 让部署目录与中心仓一致`);
      }
      continue;
    }
    const deployDir = entry.path ?? join(site.deploy_dir, name);
    if (!isDirectory(deployDir)) {
      if (options.name !== undefined) throw new CliError(`部署目录不存在：${deployDir}`);
      continue;
    }

    const actual = hashDirectory(deployDir);
    const recorded = entry.rendered_sha256 ?? entry.source_sha256 ?? {};
    const drift = diffHashes(recorded, actual);
    const skill = collectibleSkill(index, name, options.project, entry);

    if (skill === null) {
      // 显式点名一律报错；不带名字时只有真有改动才打断，安静的引用不打扰人。
      if (options.name !== undefined || drift.length > 0) {
        throw new CliError(referenceMessage(index, name, options.project));
      }
      continue;
    }
    if (drift.length === 0) {
      skipped.push(name);
      continue;
    }

    const result = collectSkill(registryRoot, name, skill, deployDir, actual);
    collected.push(result);
    nextSkills[name] = {
      ...entry,
      source_sha256: actual,
      rendered_sha256: actual,
      resolved_commit: result.commit,
    };
    writeStateFile(site, nextSkills);
  }

  return {
    warnings: [],
    human: humanSummary(site, collected, skipped),
    doc: {
      schema_version: 1,
      site: site.id,
      ok: true,
      collected,
      skipped,
    },
  };
}

function collectSkill(
  registryRoot: string,
  name: string,
  skill: RegistrySkill,
  deployDir: string,
  actual: Record<string, string>,
): Collected {
  // 技能目录里的 skill.json 是意图权威：部署目录那份可能被改过，收进时一律保留 registry 的。
  const metaPath = join(skill.dir, "skill.json");
  const preserved = existsSync(metaPath) ? readFileSync(metaPath) : null;

  rmSync(skill.dir, { recursive: true, force: true });
  cpSync(deployDir, skill.dir, { recursive: true, filter: skipGit });
  if (preserved !== null) writeFileSync(metaPath, preserved);

  runGit(["add", "-A"], registryRoot);
  const commit = runGit(
    ["-c", "commit.gpgsign=false", "commit", "-q", "-m", `collect: ${name}`],
    registryRoot,
  );
  if (commit.status !== 0) {
    throw new CliError(
      `collect ${name} 的文件已落盘未提交：${(commit.stderr || commit.stdout).trim()}。修复后重跑 collect 幂等。`,
    );
  }

  return {
    name,
    target: skill.scope === "project"
      ? `projects/${skill.project ?? ""}/${name}`
      : `forks/${name}@${skill.variant ?? ""}`,
    files: Object.keys(actual).sort(),
    commit: shortHeadSha(registryRoot),
  };
}

/**
 * 只有 fork（全局站点）与 project（项目站点）的技能可收回。
 *
 * 项目站点上同时住着项目自有技能与引用副本，两者投放后同名同形；靠部署记录里的
 * origin 区分（T06 定稿：引用的 origin.type 是源技能的 scope，项目自有的是 project）。
 */
function collectibleSkill(
  index: RegistryIndex,
  name: string,
  projectMode: boolean,
  entry: StateSkill,
): RegistrySkill | null {
  if (projectMode) {
    if (!isProjectOwned(entry)) return null;
    const skill = index.projectSkills.get(name);
    return skill === undefined ? null : skill;
  }
  const skill = index.byName.get(name);
  return skill !== undefined && skill.scope === "fork" ? skill : null;
}

/**
 * 无 origin 的旧记录交给 registry 判定；有 origin 时只有 project 才是项目自有。
 * origin 说自己是 project 但 target 不带 project: 前缀，说明这条记录不属于项目站点，
 * 宁可当引用拒绝，也不按错误记录改写 registry。
 */
function isProjectOwned(entry: StateSkill): boolean {
  const origin = entry.origin;
  if (origin === null || typeof origin !== "object" || Array.isArray(origin)) return true;
  const type = (origin as Record<string, unknown>).type;
  if (typeof type !== "string") return true;
  if (type !== "project") return false;
  return typeof entry.target === "string" && entry.target.startsWith("project:");
}

function referenceMessage(index: RegistryIndex, name: string, projectMode: boolean): string {
  const any = index.skills.find((skill) => skill.name === name);
  if (projectMode) {
    return `引用只读，改请 fork：${name} 不是项目自有技能，collect --project 只收回 projects/<项目>/ 下的技能`;
  }
  if (any === undefined || any.scope === "public" || any.scope === "vendor") {
    return `引用只读，改请 fork：${name} 来自只读来源，collect 只收回 fork / project；要保留改动请先 fork --as <variant>`;
  }
  if (any.scope === "local") {
    return `collect 只对 fork / project 生效：${name} 是 local（本机私有），直接在 local/ 里改`;
  }
  return `collect 只对 fork / project 生效：${name} 是 ${any.scope}`;
}

function resolveProject(cwd: string): { root: string; name: string } {
  const root = findProjectRoot(cwd);
  if (root === null) {
    throw new CliError(`collect --project 需要在项目内运行（自 ${resolve(cwd)} 向上找不到 .skills.json）`);
  }
  return { root, name: readProjectManifest(root)?.project ?? basename(root) };
}

function resolveRegistryRoot(configured: string | null, home: string): string {
  if (configured === null) {
    throw new CliError(`本机配置没有登记中心仓：${join(home, ".codebuddy", ".skills", "config.json")}`);
  }
  return expandPath(configured, home);
}

function writeStateFile(site: Site, skills: SiteState["skills"]): void {
  const existing = readState(site.meta_dir);
  writeJsonFile(join(site.meta_dir, "state.json"), {
    schema_version: existing?.schema_version ?? 1,
    site: existing?.site ?? site.id,
    last_clean_sync: existing?.last_clean_sync ?? null,
    skills,
  });
}

function humanSummary(site: Site, collected: readonly Collected[], skipped: readonly string[]): string {
  if (collected.length === 0) {
    const tail = skipped.length === 0 ? "" : `（${skipped.length} 个技能没有改动）`;
    return `${site.label}没有需要收回的改动${tail}`;
  }
  const lines = [`${site.label}收回 ${collected.length} 个技能`];
  for (const entry of collected) {
    lines.push(`  ${entry.name.padEnd(20)}${entry.target}  commit ${entry.commit ?? "unknown"}`);
  }
  return lines.join("\n");
}

function skipGit(path: string): boolean {
  return !path.split(/[\\/]/u).includes(".git");
}
