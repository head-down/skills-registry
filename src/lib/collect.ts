import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { deriveEdits, readTree, registryRelative } from "./derive-edits.js";
import { CliError } from "./errors.js";
import { requireCleanRegistry, runGit, shortHeadSha } from "./git.js";
import { writeJsonFile } from "./json.js";
import { diffHashes, hashBuffer, hashDirectory } from "./hash.js";
import { readProjectManifest, readState, writeStateFile, type StateSkill } from "./local-files.js";
import {
  assertOverrideScopes,
  readOverrides,
  renderOverride,
  type OverrideRecord,
} from "./override.js";
import { readRegistry, type RegistryIndex, type RegistrySkill } from "./registry.js";
import { resolveRegistryRoot, skipGit } from "./registry-root.js";
import {
  findProjectRoot,
  GLOBAL_TARGET,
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
  /** --to override：把引用技能的本地改动表达成覆盖层（只改文本、不增删文件）。 */
  to?: "override";
  /** 覆盖层的 reason，必填：它是一次对所有项目生效的发布。 */
  reason?: string;
  /** 已有覆盖层时显式允许重写。 */
  replace?: boolean;
  /** 新建覆盖层时显式作用于所有站点；缺省只作用于当前站点。 */
  allSites?: boolean;
  /** 只推导并打印编辑，不写盘、不提交。 */
  dryRun?: boolean;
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
  const registryRoot = resolveRegistryRoot(options.home);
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

  if (options.to === "override") {
    return collectAsOverride({
      registryRoot,
      site,
      state,
      index,
      options,
    });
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
    writeStateFile(site.meta_dir, {
      schema_version: state.schema_version ?? 1,
      site: state.site ?? site.id,
      last_clean_sync: state.last_clean_sync ?? null,
      skills: nextSkills,
    });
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
    return `引用只读：${name} 不是项目自有技能。收成覆盖层用 collect --to override --reason <理由> --project；改成本项目自有用 fork --project`;
  }
  if (any === undefined || any.scope === "public" || any.scope === "vendor") {
    return `引用只读：${name} 来自只读来源。收成覆盖层用 collect --to override --reason <理由>；整份自有请 fork --as <variant>`;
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

/**
 * 把引用技能的本地改动收成覆盖层。
 *
 * 走这条路意味着「这份改动对所有项目都成立」：覆盖层在 sync 时渲染给每个站点。
 * 项目专属的改动不该走这里，用 fork --project；改动超出锚点表达力时明确拒绝，不降级。
 */
function collectAsOverride(input: {
  registryRoot: string;
  site: Site;
  state: NonNullable<ReturnType<typeof readState>>;
  index: RegistryIndex;
  options: CollectOptions;
}): CollectRun {
  const { registryRoot, site, state, index, options } = input;
  const name = options.name;
  if (name === undefined) {
    throw new CliError("collect --to override 需要技能名：skills collect <name> --to override --reason <理由>");
  }
  const reason = options.reason?.trim() ?? "";
  if (reason.length === 0) {
    throw new CliError("collect --to override 需要 --reason：覆盖层会改变分发内容，理由必须落盘");
  }

  const skill = index.byName.get(name);
  if (skill === undefined) throw new CliError(`中心仓里没有 ${name}：先确认技能名，或从远端取件`);
  if (skill.scope !== "public" && skill.scope !== "vendor") {
    throw new CliError(`${name} 是 ${skill.scope} 技能：覆盖层只对 public / vendor 生效，自有技能直接 collect`);
  }

  const entry = state.skills[name];
  if (entry === undefined) throw new CliError(`没有 ${name} 的部署记录：先 sync 让部署目录与中心仓一致`);
  const deployDir = entry.path ?? join(site.deploy_dir, name);
  if (!isDirectory(deployDir)) throw new CliError(`部署目录不存在：${deployDir}`);

  const actual = hashDirectory(deployDir);
  const recorded = entry.rendered_sha256 ?? entry.source_sha256 ?? {};
  if (diffHashes(recorded, actual).length === 0) {
    return {
      warnings: [],
      human: `${site.label}${name} 没有可收的改动`,
      doc: { schema_version: 1, site: site.id, ok: true, mode: "override", collected: [], skipped: [name] },
    };
  }

  const overrides = readOverrides(registryRoot);
  const existing = overrides.get(name);
  if (existing !== undefined && options.replace !== true) {
    throw new CliError(`已有覆盖层 ${existing.path}：确认按当前部署内容重写，请加 --replace`);
  }

  const derived = deriveEdits(readTree(skill.dir), readTree(deployDir));
  if (!derived.ok) {
    throw new CliError([
      `无法把 ${name} 的改动表达成覆盖层：`,
      ...derived.diagnostics.map((line) => `  ${line}`),
      "项目专属的改动改用 fork --project；不再跟上游就起一个新名字的技能。",
    ].join("\n"));
  }

  // 缺省只作用于当前站点：从一个站点的部署副本反推的改动，默认不该扩散到所有项目。
  // --all-sites 是显式放宽；重写已有记录时保留它原有的作用范围，除非再次显式指定。
  const onlyOn = options.allSites === true
    ? []
    : existing?.only_on ?? [site.target ?? GLOBAL_TARGET];

  const record: OverrideRecord = {
    path: `overrides/${name}/override.json`,
    for: registryRelative(registryRoot, skill.dir),
    reason,
    only_on: onlyOn,
    edits: derived.edits,
  };
  assertOverrideScopes(new Map([...overrides, [name, record]]), index);
  verifyRendered(skill, record, deployDir, name);

  if (options.dryRun === true) {
    return {
      warnings: [],
      human: previewOverride(site, name, record),
      doc: {
        schema_version: 1,
        site: site.id,
        ok: true,
        mode: "override",
        dry_run: true,
        collected: [],
        override: { name, target: record.path, only_on: record.only_on, edits: record.edits },
      },
    };
  }

  writeJsonFile(join(registryRoot, "overrides", name, "override.json"), {
    for: record.for,
    reason: record.reason,
    only_on: record.only_on,
    edits: record.edits,
  });
  runGit(["add", "-A"], registryRoot);
  const commit = runGit(
    ["-c", "commit.gpgsign=false", "commit", "-q", "-m", `collect: ${name} (override)`],
    registryRoot,
  );
  if (commit.status !== 0) {
    throw new CliError(
      `${record.path} 已写盘但未提交：${(commit.stderr || commit.stdout).trim()}。修好后重跑 collect --to override 幂等。`,
    );
  }
  const sha = shortHeadSha(registryRoot);

  writeStateFile(site.meta_dir, {
    schema_version: state.schema_version ?? 1,
    site: state.site ?? site.id,
    last_clean_sync: state.last_clean_sync ?? null,
    skills: {
      ...state.skills,
      [name]: {
        ...entry,
        source_sha256: hashDirectory(skill.dir),
        rendered_sha256: actual,
        resolved_commit: sha,
      },
    },
  });

  return {
    warnings: [],
    human: [
      `${site.label}把 ${name} 的 ${record.edits.length} 处改动收成覆盖层 ${record.path}  commit ${sha}`,
      record.only_on.length === 0
        ? "下次 sync 对所有站点生效；项目专属改动请走 fork --project。"
        : `下次 sync 只对 ${record.only_on.join("、")} 生效；要全站点请重跑并加 --all-sites。`,
    ].join("\n"),
    doc: {
      schema_version: 1,
      site: site.id,
      ok: true,
      mode: "override",
      collected: [{ name, target: record.path, edits: record.edits.length, commit: sha }],
      skipped: [],
    },
  };
}

/**
 * 覆盖层的最终校验：按记录回放一遍，必须与部署目录一致。
 *
 * 比对口径与状态哈希相同（CRLF 归一后逐字节）：渲染统一产出 LF，而 Windows 检出与部署副本可能是
 * CRLF，直接比原始字节会让「首次收编」在 CRLF 环境里必然失败。
 */
function verifyRendered(
  skill: RegistrySkill,
  record: OverrideRecord,
  deployDir: string,
  name: string,
): void {
  const render = renderOverride(skill, record);
  if (!render.ok) {
    throw new CliError(`${name} 的覆盖层回放失败（这是缺陷，请报告）：${record.path}`);
  }
  const deployed = readTree(deployDir);
  for (const [file, bytes] of render.files) {
    const actual = deployed.get(file);
    if (actual === undefined || hashBuffer(actual) !== hashBuffer(bytes)) {
      throw new CliError(`${name} 的覆盖层回放后 ${file} 与部署内容不一致，拒绝写入`);
    }
  }
  if (deployed.size !== render.files.size) {
    throw new CliError(`${name} 的覆盖层回放后文件数量不一致，拒绝写入`);
  }
}

function previewOverride(site: Site, name: string, record: OverrideRecord): string {
  const lines = [
    `${site.label}${name} 可收成覆盖层：${record.edits.length} 处编辑（--dry-run，未写盘）`,
    `  目标：${record.path}`,
    `  范围：${record.only_on.length === 0 ? "所有站点" : record.only_on.join("、")}`,
  ];
  for (const edit of record.edits) {
    const find = edit.find.replace(/\r?\n/gu, "⏎");
    const replace = edit.replace.replace(/\r?\n/gu, "⏎");
    lines.push(`  ${edit.file}: ${clip(find, 60)} → ${clip(replace, 60)}`);
  }
  return lines.join("\n");
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}
