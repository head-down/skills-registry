import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { CliError, UsageError } from "./errors.js";
import { fullHeadSha, requireCleanRegistry, runGit, shortHeadSha } from "./git.js";
import { readJsonFile, writeJsonFile } from "./json.js";
import { readLock, readProjectManifest, readState } from "./local-files.js";
import { readOverrides, renderOverride, type OverrideRecord } from "./override.js";
import { readRegistry, type RegistrySkill } from "./registry.js";
import { resolveRegistryRoot, skipGit } from "./registry-root.js";
import {
  GLOBAL_TARGET,
  findProjectRoot,
  globalSite,
  isDirectory,
  loadConfig,
} from "./sites.js";

export interface ForkOptions {
  home: string;
  cwd: string;
  name: string;
  /** 变体名：--as 必填，只用于目录名，不参与投射名。 */
  variant: string;
  project: boolean;
  from?: string;
}

export interface ForkRun {
  doc: Record<string, unknown>;
  human: string;
  warnings: string[];
}

// 技能名与变体名：字母或数字开头，其余只允许 . _ -。
// 正例：grilling、code-review、v2.0；反例：-foo（先导连字符会被当成选项）、a/b（带分隔符）。
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/** 技能的当前来源：中心仓里的 public / vendor 目录，或全局站点上的已部署内容。 */
interface ForkSource {
  dir: string;
  kind: "registry" | "deploy";
  skill: RegistrySkill | null;
  /** 部署记录里的上游归属 <pack>/<name>；registry 来源为 null。 */
  owner: string | null;
}

/**
 * fork：把一份技能整份搬成自有变体。
 *
 * 只产出一个 commit；有覆盖层时先把渲染结果固化进 fork，再删掉 overrides/<name>/，
 * 同一技能上永远只有一种定制（覆盖层或 fork），不叠层。
 */
export function runFork(options: ForkOptions): ForkRun {
  const config = loadConfig(options.home);
  const registryRoot = resolveRegistryRoot(options.home);
  requireCleanRegistry(registryRoot);

  const name = options.name;
  if (!SKILL_NAME.test(name)) throw new UsageError(`技能名不合法：${name}`);
  if (!SKILL_NAME.test(options.variant)) {
    throw new UsageError(`变体名不合法：${options.variant}（只允许字母、数字、点、下划线、连字符）`);
  }

  const projectName = options.project ? resolveProjectName(options.cwd) : null;
  const source = resolveSource(registryRoot, options.home, options, config.active_forks);
  // 全局变体的唯一去向是全局站点；project_only 的技能在那儿永远投不出来，别产出这种死资产。
  if (source.skill !== null && source.skill.intent.project_only === true && !options.project) {
    throw new CliError(
      `${name} 只投项目站点：fork 要带 --project 落到 projects/<项目>/，不建全局变体`,
    );
  }
  if (!existsSync(join(source.dir, "SKILL.md"))) {
    throw new CliError(`${source.dir} 不是技能目录（缺 SKILL.md），无法 fork`);
  }

  const targetDir = options.project
    ? join(registryRoot, "projects", projectName ?? "", name)
    : join(registryRoot, "forks", `${name}@${options.variant}`);
  if (existsSync(targetDir)) {
    const relative = options.project
      ? `projects/${projectName ?? ""}/${name}`
      : `forks/${name}@${options.variant}`;
    throw new CliError(`${relative} 已存在：换一个 --as 变体名，或先删掉旧的那份`);
  }

  const overrides = readOverrides(registryRoot);
  const record = overrides.get(name);
  const rendered = record === undefined ? null : renderForFork(source, record.path, record);
  const meta = buildSkillMeta(registryRoot, source, options, projectName);

  const warnings: string[] = [];
  try {
    if (rendered === null) {
      cpSync(source.dir, targetDir, { recursive: true, filter: skipGit });
    } else {
      mkdirSync(targetDir, { recursive: true });
      for (const [relative, bytes] of rendered) {
        const path = join(targetDir, ...relative.split("/"));
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes);
      }
    }
    writeJsonFile(join(targetDir, "skill.json"), meta);
  } catch (error) {
    rmSync(targetDir, { recursive: true, force: true });
    throw error;
  }

  // 升格即转移定制：删掉覆盖层，避免同一技能上保留两份定制。
  if (record !== undefined) rmSync(join(registryRoot, "overrides", name), { recursive: true, force: true });

  const relative = options.project
    ? `projects/${projectName ?? ""}/${name}`
    : `forks/${name}@${options.variant}`;
  const message = record === undefined
    ? `fork: ${name}@${options.variant}`
    : `fork: ${name}@${options.variant} (from override)`;

  runGit(["add", "-A"], registryRoot);
  const commit = runGit(
    ["-c", "commit.gpgsign=false", "commit", "-q", "-m", message],
    registryRoot,
  );
  if (commit.status !== 0) {
    throw new CliError(
      `${relative} 的文件已落盘但未提交：${(commit.stderr || commit.stdout).trim()}。`
      + `git 状态修好后先删掉 ${relative}，再重跑 fork（已存在的目录不会被覆盖）。`,
    );
  }
  const sha = shortHeadSha(registryRoot);

  if (!options.project) {
    activateFork(config.path, name, options.variant);
    warnings.push(`active_forks 已把 ${name} 切到变体 ${options.variant}：下次 sync 投射这份`);
  }

  return {
    warnings,
    human: `已 fork ${name}@${options.variant} → ${relative}（commit ${sha ?? "unknown"}）`,
    doc: {
      ok: true,
      name,
      variant: options.variant,
      scope: options.project ? "project" : "fork",
      target: relative,
      commit: sha,
      derived_from: meta.derived_from,
      from_override: record !== undefined,
    },
  };
}

function resolveSource(
  registryRoot: string,
  home: string,
  options: ForkOptions,
  activeForks: Record<string, string>,
): ForkSource {
  const index = readRegistry(registryRoot, {
    activeForks,
    project: options.project ? resolveProjectName(options.cwd) : null,
  });

  const candidates = index.skills.filter(
    (skill) => skill.name === options.name && (skill.scope === "public" || skill.scope === "vendor"),
  );
  if (candidates.length > 1) {
    const where = candidates.map((skill) => skill.dir).join("、");
    throw new CliError(`${options.name} 同时出现在多个只读来源：${where}，无法判断 fork 的基线`);
  }
  const skill = candidates[0];
  if (skill !== undefined) return { dir: skill.dir, kind: "registry", skill, owner: null };

  const site = globalSite(home, loadConfig(home));
  const state = readState(site.meta_dir);
  const entry = state?.skills[options.name];
  const deployed = entry?.path ?? join(site.deploy_dir, options.name);
  if (isDirectory(deployed)) {
    return { dir: deployed, kind: "deploy", skill: null, owner: entry?.owner ?? null };
  }

  throw new CliError(
    `中心仓与全局站点都没有 ${options.name} 的来源：先 adopt 一份，或确认技能名拼写`,
  );
}

function renderForFork(
  source: ForkSource,
  recordPath: string,
  record: OverrideRecord,
): Map<string, Buffer> {
  if (source.skill === null) {
    throw new CliError(`${recordPath} 指向的技能不在中心仓，无法升格为 fork`);
  }
  const render = renderOverride(source.skill, record);
  if (render.ok) return render.files;
  const detail = render.diagnostics.map((entry) => `  ${entry.message}`).join("\n");
  throw new CliError(
    `${recordPath} 已失配，不能升格（直接升格会丢掉这些定制）：\n${detail}`,
  );
}

/**
 * fork 的基线对象：commit 权威、ref 只供人读。
 *
 * vendor 来源取 lock.json 的完整 commit；public 或部署来源没有上游锁记录时，
 * 退回中心仓当前 HEAD —— 那份拷贝此刻的基线就是它所在的那个 commit。
 */
function buildSkillMeta(
  registryRoot: string,
  source: ForkSource,
  options: ForkOptions,
  projectName: string | null,
): Record<string, unknown> {
  const intent = source.skill?.intent ?? {};
  const pack = source.skill !== null && source.skill.scope === "vendor" ? source.skill.pack : null;
  const lock = readLock(registryRoot);
  const locked = pack === null ? undefined : lock?.packs[pack];
  const ownerPack = source.owner === null ? null : (source.owner.split("/")[0] ?? null);

  const commit = locked?.resolved_commit ?? fullHeadSha(registryRoot);
  if (commit === null) throw new CliError(`无法取得 ${options.name} 的基线 commit：中心仓没有 HEAD`);

  return {
    derived_from: {
      commit,
      package: pack ?? (source.skill !== null ? "public" : ownerPack),
      ref: options.from ?? locked?.resolved_ref ?? intent.pinned ?? null,
    },
    only_on: [],
    pinned: intent.pinned ?? locked?.resolved_ref ?? null,
    scope: options.project ? "project" : "fork",
    targets: options.project ? [] : [GLOBAL_TARGET],
    upstream: intent.upstream ?? pack ?? ownerPack,
  };
}

function resolveProjectName(cwd: string): string {
  const root = findProjectRoot(cwd) ?? resolve(cwd);
  return readProjectManifest(root)?.project ?? basename(root);
}

/** 本机活跃变体：fork 的默认去向，否则新变体永远轮不到投射。 */
function activateFork(configPath: string, name: string, variant: string): void {
  const raw = existsSync(configPath)
    ? readJsonFile<Record<string, unknown>>(configPath)
    : {};
  const active = raw.active_forks !== null && typeof raw.active_forks === "object"
    && !Array.isArray(raw.active_forks)
    ? { ...(raw.active_forks as Record<string, unknown>) }
    : {};
  active[name] = variant;
  writeJsonFile(configPath, { ...raw, active_forks: active });
}
