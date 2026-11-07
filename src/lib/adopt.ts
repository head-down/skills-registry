import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { CliError, UsageError } from "./errors.js";
import { requireCleanRegistry, runGit, shortHeadSha } from "./git.js";
import { hashDirectory } from "./hash.js";
import { readJsonFile, writeJsonFile } from "./json.js";
import { formatViolation, lintSkillDirectory } from "./lint.js";
import { readProjectManifest } from "./local-files.js";
import { expandPath, findProjectRoot, isDirectory, loadConfig } from "./sites.js";
import { createSnapshot } from "./snapshot.js";export interface AdoptOptions {
  home: string;
  cwd: string;
  source: string;
  to: string;
  as?: string;
  shadow: boolean;
  noBind: boolean;
  upstream?: string;
  pinned?: string;
  why?: string;
}export interface AdoptRun {
  ok: boolean;
  doc: Record<string, unknown>;
  human: string;
  diff: string;
  warnings: string[];
}

type DestinationScope = "public" | "project" | "vendor";

interface Destination {
  scope: DestinationScope;
  /** 中心仓里的来源目录：public / projects/<n> / vendor/<pack>。 */
  base: string;
  /** projects/<n> 或 vendor/<pack> 的名字；public 为 null。 */
  slot: string | null;
}

interface Occurrence {
  /** 中心仓里的 scope 词：public / vendor / fork / project / local。 */
  scope: string;
  relative: string;
  slot: string | null;
}

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

export function runAdopt(options: AdoptOptions): AdoptRun {
  const warnings: string[] = [];
  const registryRoot = resolveRegistryRoot(options.home);
  requireCleanRegistry(registryRoot);

  const destination = parseDestination(options.to, options.upstream, options.pinned);
  const projectRoot = findProjectRoot(options.cwd) ?? resolve(options.cwd);
  const projectName = manifestProjectName(projectRoot);

  const given = resolve(options.cwd, options.source);
  const name = options.as ?? basename(given);
  if (!SKILL_NAME.test(name)) throw new UsageError(`技能名不合法：${name}`);

  const relative = `${destination.base}/${name}`;
  const targetDir = join(registryRoot, ...relative.split("/"));
  const resume = adoptRecordMatches(targetDir, projectName);

  if (!resume) {
    if (!existsSync(given)) throw new CliError(`路径不存在：${given}`);
    if (!isDirectory(given)) throw new CliError(`不是技能目录：${given}`);
    assertNoConflict(registryRoot, name, destination, options.shadow, targetDir);
    // 机械门按源目录名判定：--as 改名时由本命令改写 frontmatter，源自身必须自洽。
    runLintGate(given, basename(given));
  }

  const undo: Array<() => void> = [];
  let snapshot: string | null = null;
  let committed = false;

  try {
    if (!resume) {
      if (!options.noBind) {
        snapshot = createSnapshot(join(projectRoot, ".skills"), "adopt", name, given);
        const snapshotPath = join(projectRoot, ".skills", "snapshots", snapshot);
        undo.push(() => rmSync(snapshotPath, { recursive: true, force: true }));
      }
      cpSync(given, targetDir, {
        recursive: true,
        filter: (path) => !path.split(sep).includes(".git"),
      });
      undo.push(() => rmSync(targetDir, { recursive: true, force: true }));
    }

    const metaPath = join(targetDir, "skill.json");
    const existing = existsSync(metaPath) ? readJsonFile<Record<string, unknown>>(metaPath) : {};
    writeJsonFile(metaPath, buildSkillMeta(existing, {
      destination,
      name,
      projectName,
      shadow: options.shadow,
      upstream: options.upstream,
      pinned: options.pinned,
      why: options.why,
      occurrences: resume ? [] : otherOccurrences(registryRoot, name, destination),
    }));

    if (options.as !== undefined && options.as !== basename(given)) {
      rewriteFrontmatterName(join(targetDir, "SKILL.md"), name);
    }

    if (destination.scope === "vendor") {
      const lockPath = join(registryRoot, "lock.json");
      const previous = existsSync(lockPath) ? readFileSync(lockPath, "utf8") : null;
      undo.push(() => {
        if (previous === null) rmSync(lockPath, { force: true });
        else writeFileSync(lockPath, previous);
      });
      writeLockEntry(
        registryRoot,
        destination.slot ?? "",
        options.upstream ?? "",
        options.pinned ?? "",
        name,
        targetDir,
      );
    }

    if (!options.noBind) {
      const manifestPath = join(projectRoot, ".skills.json");
      const previous = existsSync(manifestPath) ? readFileSync(manifestPath, "utf8") : null;
      undo.push(() => {
        if (previous === null) rmSync(manifestPath, { force: true });
        else writeFileSync(manifestPath, previous);
      });
      bindProject(manifestPath, projectRoot, name);
    }

    if (!options.noBind && !isInside(registryRoot, given) && existsSync(given)) {
      const restoreFrom = snapshot === null ? null : join(projectRoot, ".skills", "snapshots", snapshot);
      undo.push(() => {
        if (restoreFrom !== null && existsSync(restoreFrom)) {
          cpSync(restoreFrom, given, { recursive: true });
        }
      });
      rmSync(given, { recursive: true, force: true });
    }

    runGit(["add", "-A"], registryRoot);
    const diff = runGit(["diff", "--cached", "--no-color"], registryRoot).stdout;
    const pending = runGit(["status", "--porcelain"], registryRoot).stdout.trim();

    if (pending.length === 0 && resume) {
      warnings.push(`${name} 已在中心仓且无待提交改动，视为已完成`);
    } else {
      const commit = runGit(
        ["-c", "commit.gpgsign=false", "commit", "-q", "-m", `adopt: ${name} from ${projectName}`],
        registryRoot,
      );
      if (commit.status !== 0) {
        // 提交失败不回滚工作区：明确告诉人「文件已落盘未提交」。
        committed = true;
        throw new CliError(
          `adopt ${name} 的文件已落盘未提交：${(commit.stderr || commit.stdout).trim()}。修复后重跑 adopt 幂等。`,      
        );
      }
    }
    committed = true;

    const sha = shortHeadSha(registryRoot);
    return {
      ok: true,
      diff,
      warnings,
      human: `已采纳 ${name} → ${relative}（commit ${sha ?? "unknown"}）`,
      doc: {
        ok: true,
        name,
        scope: destination.scope,
        target: relative,
        commit: sha,
        snapshot,
        resumed: resume,
      },
    };
  } catch (error) {
    if (!committed) {
      for (const action of undo.reverse()) {
        try {
          action();
        } catch {
          // 清理尽力而为：主错误原样抛出。
        }
      }
    }
    throw error;
  }
}

function parseDestination(to: string, upstream?: string, pinned?: string): Destination {
  if (to === "public") return { scope: "public", base: "public", slot: null };

  if (to.startsWith("projects/")) {
    const slot = to.slice("projects/".length);
    if (slot.length === 0 || slot.includes("/")) {
      throw new UsageError(`--to 的 projects 目录只接受一层名字：${to}`);
    }
    return { scope: "project", base: `projects/${slot}`, slot };
  }

  if (to.startsWith("vendor/")) {
    const slot = to.slice("vendor/".length);
    if (slot.length === 0 || slot.includes("/")) {
      throw new UsageError(`--to 的 vendor 目录只接受一层包名：${to}`);
    }
    if (upstream === undefined || upstream.length === 0) {
      throw new UsageError("采纳到 vendor 必须带 --upstream <host/pack>");
    }
    if (pinned === undefined || pinned.length === 0) {
      throw new UsageError("采纳到 vendor 必须带 --pinned <ref>");
    }
    if (upstream.split("/").filter((part) => part.length > 0).length < 2) {
      throw new UsageError(`--upstream 需要 <host/pack> 形式：${upstream}`);
    }
    return { scope: "vendor", base: `vendor/${slot}`, slot };
  }

  throw new UsageError(`--to 只接受 public、projects/<name>、vendor/<pack>：${to}`);
}

function resolveRegistryRoot(home: string): string {
  const config = loadConfig(home);
  if (config.registry === null) {
    throw new CliError(`本机配置没有登记中心仓：${config.path}`);
  }
  return expandPath(config.registry, home);
}

function manifestProjectName(projectRoot: string): string {
  const manifest = readProjectManifest(projectRoot);
  return manifest?.project ?? basename(projectRoot);
}

/** 重跑幂等：目标目录已存在且记录的来源正是本项目，就当上次已采纳。 */
function adoptRecordMatches(targetDir: string, projectName: string): boolean {
  const path = join(targetDir, "skill.json");
  if (!existsSync(path)) return false;
  try {
    const meta = readJsonFile<Record<string, unknown>>(path);
    const adopted = meta.adopted;
    if (adopted === null || typeof adopted !== "object" || Array.isArray(adopted)) return false;
    return (adopted as Record<string, unknown>).from === projectName;
  } catch {
    return false;
  }
}

function assertNoConflict(
  registryRoot: string,
  name: string,
  destination: Destination,
  shadow: boolean,
  targetDir: string,
): void {
  const occurrences = otherOccurrences(registryRoot, name, destination);
  const sameScope = occurrences.filter(
    (occurrence) => occurrence.scope === destination.scope
      && (destination.scope !== "project" || occurrence.slot === destination.slot),
  );
  if (sameScope.length > 0 || existsSync(targetDir)) {
    const where = sameScope.map((occurrence) => occurrence.relative).join("、")
      || `${destination.base}/${name}`;
    throw new CliError(`同 scope 撞名：${name} 已存在于 ${where}。请用 --as 改名或放弃这次采纳。`);
  }
  if (occurrences.length > 0 && !shadow) {
    const where = occurrences
      .map((occurrence) => `${occurrence.relative}（${occurrence.scope}）`)
      .join("、");
    throw new CliError(
      `跨 scope 撞名：${name} 已在 ${where}。如果确实要让这份遮蔽它，请加 --shadow。`,
    );
  }
}

function otherOccurrences(registryRoot: string, name: string, destination: Destination): Occurrence[] {
  const out: Occurrence[] = [];
  const add = (scope: string, relative: string, slot: string | null): void => {
    if (relative === `${destination.base}/${name}`) return;
    out.push({ scope, relative, slot });
  };

  if (isDirectory(join(registryRoot, "public", name))) add("public", `public/${name}`, null);
  if (isDirectory(join(registryRoot, "local", name))) add("local", `local/${name}`, null);

  for (const pack of subdirectories(join(registryRoot, "vendor"))) {
    if (isDirectory(join(registryRoot, "vendor", pack, name))) {
      add("vendor", `vendor/${pack}/${name}`, pack);
    }
  }
  for (const project of subdirectories(join(registryRoot, "projects"))) {
    if (isDirectory(join(registryRoot, "projects", project, name))) {
      add("project", `projects/${project}/${name}`, project);
    }
  }
  for (const variant of subdirectories(join(registryRoot, "forks"))) {
    if (variant.startsWith(`${name}@`)) {
      add("fork", `forks/${variant}`, variant.slice(name.length + 1));
    }
  }

  return out;
}

function runLintGate(dir: string, expectedName: string): void {
  const result = lintSkillDirectory(dir, { expectedName });
  if (result.ok) return;
  const lines = result.violations.map((violation) => `  ${formatViolation(violation)}`);
  throw new CliError(
    `lint 未通过，拒绝采纳（${result.violations.length} 处问题）：\n${lines.join("\n")}`,
  );
}

interface MetaInput {
  destination: Destination;
  name: string;
  projectName: string;
  shadow: boolean;
  upstream?: string;
  pinned?: string;
  why?: string;
  occurrences: Occurrence[];
}

function buildSkillMeta(existing: Record<string, unknown>, input: MetaInput): Record<string, unknown> {
  const meta: Record<string, unknown> = { ...existing };
  meta.scope = input.destination.scope;

  if (input.destination.scope === "project") {
    delete meta.targets;
  } else if (!Array.isArray(meta.targets) || meta.targets.length === 0) {
    meta.targets = ["codebuddy-global"];
  }

  if (input.destination.scope === "vendor") {
    meta.upstream = input.upstream ?? null;
    meta.pinned = input.pinned ?? null;
  } else {
    delete meta.upstream;
    delete meta.pinned;
  }

  meta.adopted = {
    from: input.projectName,
    at: new Date().toISOString().slice(0, 10),
    ...(input.why === undefined ? {} : { why: input.why }),
  };

  if (input.shadow) {
    meta.shadows = input.occurrences.map((occurrence) => ({
      name: input.name,
      scope: occurrence.scope,
    }));
  } else if (meta.shadows === undefined) {
    meta.shadows = null;
  }

  return meta;
}

/** --as 改名：只改 frontmatter 的 name 行，其余内容原样保留。 */
function rewriteFrontmatterName(path: string, name: string): void {
  if (!existsSync(path)) return;
  const lines = readFileSync(path, "utf8").split(/\r?\n/);
  if ((lines[0] ?? "").trim() !== "---") return;
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "---") return;
    if (/^name\s*:/u.test(line)) {
      lines[index] = `name: ${name}`;
      writeFileSync(path, lines.join("\n"));
      return;
    }
  }
}

function writeLockEntry(
  registryRoot: string,
  pack: string,
  upstream: string,
  pinned: string,
  name: string,
  skillDir: string,
): void {
  const path = join(registryRoot, "lock.json");
  const raw = existsSync(path)
    ? readJsonFile<Record<string, unknown>>(path)
    : { schema_version: 1, packs: {} };
  const packs = raw.packs !== null && typeof raw.packs === "object" && !Array.isArray(raw.packs)
    ? raw.packs as Record<string, Record<string, unknown>>
    : {};
  const previous = packs[pack] ?? {};
  const subset = new Set<string>(
    Array.isArray(previous.skill_subset)
      ? previous.skill_subset.filter((item): item is string => typeof item === "string")
      : [],
  );
  subset.add(name);

  packs[pack] = {
    ...previous,
    repo_url: `https://${upstream}`,
    host: upstream.split("/")[0] ?? upstream,
    package_type: "git",
    version: pinned.replace(/^v/u, ""),
    resolved_ref: pinned,
    content_hash: composeContentHash(hashDirectory(skillDir)),
    skill_subset: [...subset].sort(),
  };
  writeJsonFile(path, { schema_version: 1, packs });
}

function composeContentHash(files: Record<string, string>): string {
  const lines = Object.keys(files).sort().map((file) => `${file}:${files[file]}`).join("\n");
  return `sha256:${createHash("sha256").update(lines).digest("hex")}`;
}

function bindProject(manifestPath: string, projectRoot: string, name: string): void {
  const raw = existsSync(manifestPath)
    ? readJsonFile<Record<string, unknown>>(manifestPath)
    : { project: basename(projectRoot), registry: null };
  const requires = Array.isArray(raw.requires) ? raw.requires as Array<Record<string, unknown>> : [];
  const present = requires.some((entry) => entry !== null && typeof entry === "object" && entry.name === name);
  if (!present) requires.push({ name, mode: "global" });
  writeJsonFile(manifestPath, { ...raw, requires });
}

function isInside(parent: string, child: string): boolean {
  const base = resolve(parent);
  const target = resolve(child);
  return target === base || target.startsWith(`${base}${sep}`);
}

function subdirectories(dir: string): string[] {
  if (!isDirectory(dir)) return [];
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function basename(path: string): string {
  return resolve(path).split(sep).filter((part) => part.length > 0).pop() ?? path;
}
