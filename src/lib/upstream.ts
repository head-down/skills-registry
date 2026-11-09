import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "./errors.js";
import { tryGit } from "./git.js";
import { diffHashes, hashDirectory } from "./hash.js";
import { readJsonFile, writeJsonFile } from "./json.js";
import { readLock, type LockPack } from "./local-files.js";
import { expandPath, globalSite, isDirectory, loadConfig } from "./sites.js";

/** 网络命令的超时：超时即「查不到」，绝不静默当成最新。测试用 SKILLS_UPSTREAM_TIMEOUT_MS 压到亚秒。 */
export const UPSTREAM_TIMEOUT_MS = Number(process.env.SKILLS_UPSTREAM_TIMEOUT_MS) || 10_000;
/** 取件缓存保留的 ref 数。缓存只做取件，不参与判定。 */
export const CACHE_KEEP = 3;

export interface UpstreamObservation {
  checked_at: string;
  latest_ref: string;
  latest_commit: string;
  added: string[];
  removed: string[];
  changed_files: number;
}

export interface UpstreamDocument {
  schema_version: number;
  packs: Record<string, UpstreamObservation>;
}

export function upstreamFilePath(metaDir: string): string {
  return join(metaDir, "upstream.json");
}

/** 观测文件坏了按「没有观测」处理：status 不能因为一份过期快照崩溃。 */
export function readUpstream(metaDir: string): UpstreamDocument | null {
  const path = upstreamFilePath(metaDir);
  if (!existsSync(path)) return null;
  try {
    const raw = readJsonFile<Record<string, unknown>>(path);
    return normalizeDocument(raw);
  } catch {
    // 观测坏了就是「没有观测」：status 不能因为一份过期快照崩溃。
    return null;
  }
}

export function writeUpstream(metaDir: string, doc: UpstreamDocument): void {
  writeJsonFile(upstreamFilePath(metaDir), doc);
}

function normalizeDocument(raw: Record<string, unknown>): UpstreamDocument {
  const packs: Record<string, UpstreamObservation> = {};
  const source = raw.packs;
  if (source !== null && typeof source === "object" && !Array.isArray(source)) {
    for (const [pack, value] of Object.entries(source as Record<string, unknown>)) {
      if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
      const entry = value as Record<string, unknown>;
      if (typeof entry.latest_ref !== "string" || typeof entry.latest_commit !== "string") continue;
      packs[pack] = {
        checked_at: typeof entry.checked_at === "string" ? entry.checked_at : "",
        latest_ref: entry.latest_ref,
        latest_commit: entry.latest_commit,
        added: stringList(entry.added),
        removed: stringList(entry.removed),
        changed_files: typeof entry.changed_files === "number" ? entry.changed_files : 0,
      };
    }
  }
  return {
    schema_version: typeof raw.schema_version === "number" ? raw.schema_version : 1,
    packs,
  };
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string").sort();
}

export interface CheckOptions {
  home: string;
  offline: boolean;
  timeoutMs?: number;
  now?: Date;
}

export interface PackResult {
  pack: string;
  ok: boolean;
  observation: UpstreamObservation | null;
  message: string;
}

export interface CheckRun {
  doc: UpstreamDocument | null;
  results: PackResult[];
  ok: boolean;
}

/**
 * 手动检查：每个包各跑一次 ls-remote --tags 与 refs/heads/main。
 * 失败只会得到「查不到」，绝不写出一条「已是最新」的假观测。
 */
export function runCheck(options: CheckOptions): CheckRun {
  const config = loadConfig(options.home);
  const site = globalSite(options.home, config);
  const registryRoot = config.registry === null ? null : expandPath(config.registry, options.home);
  const lock = readLock(registryRoot);
  if (registryRoot === null || lock === null || Object.keys(lock.packs).length === 0) {
    throw new CliError("没有 lock.json 或其中没有任何包，无法检查上游");
  }

  const existing = readUpstream(site.meta_dir);
  const packs = Object.keys(lock.packs).sort();
  const timeoutMs = options.timeoutMs ?? UPSTREAM_TIMEOUT_MS;
  const now = options.now ?? new Date();

  if (options.offline) {
    return {
      doc: existing,
      results: packs.map((pack) => {
        const observation = existing?.packs[pack] ?? null;
        return {
          pack,
          ok: true,
          observation,
          message: observation === null
            ? "无观测"
            : `${observation.latest_ref}（截至 ${observation.checked_at} 检查）`,
        };
      }),
      ok: true,
    };
  }

  const results: PackResult[] = [];
  for (const pack of packs) {
    const entry = lock.packs[pack];
    if (entry === undefined) continue;
    try {
      const observation = observePack({ pack, entry, home: options.home, registryRoot, timeoutMs, now });
      results.push({
        pack,
        ok: true,
        observation,
        message: `${observation.latest_ref}（${observation.latest_commit.slice(0, 7)}，新增 ${observation.added.length}，删除 ${observation.removed.length}，变更 ${observation.changed_files}）`,
      });
    } catch (error) {
      results.push({
        pack,
        ok: false,
        observation: null,
        message: `查不到（${(error as Error).message}）`,
      });
    }
  }

  const ok = results.every((result) => result.ok);
  let doc: UpstreamDocument | null = existing;
  const fresh = results.filter((result) => result.observation !== null);
  if (fresh.length > 0) {
    const packsOut: Record<string, UpstreamObservation> = { ...(existing?.packs ?? {}) };
    for (const result of fresh) {
      if (result.observation !== null) packsOut[result.pack] = result.observation;
    }
    doc = { schema_version: 1, packs: packsOut };
    writeUpstream(site.meta_dir, doc);
  }

  return { doc, results, ok };
}

interface ObserveInput {
  pack: string;
  entry: LockPack;
  home: string;
  registryRoot: string;
  timeoutMs: number;
  now: Date;
}

/** 一次观测：tag 映射 + 主干头各一次，然后（尽力）取树算新增/删除/变更。 */
export function observePack(input: ObserveInput): UpstreamObservation {
  const url = input.entry.repo_url;
  if (url === undefined || url.length === 0) {
    throw new CliError(`lock.json 里没有 ${input.pack} 的 repo_url`);
  }

  const tagsAttempt = tryGit(["ls-remote", "--tags", url], input.registryRoot, { timeoutMs: input.timeoutMs });
  const mainAttempt = tryGit(["ls-remote", url, "refs/heads/main"], input.registryRoot, { timeoutMs: input.timeoutMs });
  if (!tagsAttempt.ok && !mainAttempt.ok) {
    const reason = tagsAttempt.error ?? tagsAttempt.stderr.trim();
    throw new CliError(reason.length > 0 ? reason : "无法连接");
  }

  // tag 列表查不到就不能算「上游没有版本 tag」：那会把主干头当成最新版写进观测，
  // 于是每个技能都被报成 behind。拿不到就失败，绝不写假观测。
  if (!tagsAttempt.ok) {
    const reason = tagsAttempt.error ?? tagsAttempt.stderr.trim();
    throw new CliError(reason.length > 0 ? reason : "读不到上游 tag 列表");
  }

  const tags = parseTags(tagsAttempt.stdout);
  const latestTag = pickLatestTag(tags);
  let latestRef: string;
  let latestCommit: string;
  if (latestTag !== null) {
    latestRef = latestTag;
    latestCommit = tags.find((tag) => tag.name === latestTag)?.commit ?? "";
  } else if (mainAttempt.ok) {
    latestRef = "main";
    latestCommit = parseMain(mainAttempt.stdout);
  } else {
    throw new CliError(mainAttempt.error ?? "没有版本 tag，也读不到主干头");
  }
  if (latestCommit.length === 0) throw new CliError(`读不到 ${latestRef} 对应的 commit`);

  const tree = ensurePackTree({
    home: input.home,
    pack: input.pack,
    ref: latestRef,
    url,
    cwd: input.registryRoot,
    timeoutMs: input.timeoutMs,
  });

  const subset = input.entry.skill_subset ?? [];
  let added: string[] = [];
  let removed: string[] = [];
  let changed = 0;
  if (tree !== null) {
    const root = upstreamSkillRoot(tree, input.pack, input.entry.skill_root);
    const scan = scanUpstreamSkills(root);
    assertUsableScan(scan, input.pack, latestRef);
    const dirs = scan.dirs;
    const names = [...dirs.keys()].sort();
    added = names.filter((name) => !subset.includes(name)).sort();
    removed = subset.filter((name) => !dirs.has(name)).sort();
    for (const name of subset) {
      const sourceDir = dirs.get(name);
      if (sourceDir === undefined) continue;
      const source = hashDirectory(sourceDir);
      const deployed = join(input.registryRoot, "vendor", input.pack, name);
      const current = isDirectory(deployed) ? hashDirectory(deployed) : {};
      // 只统计上游这一侧的文件：本地多出来的文件不是「上游变更」。
      changed += diffHashes(source, current).filter((name) => name in source).length;
    }
  }

  return {
    checked_at: input.now.toISOString(),
    latest_ref: latestRef,
    latest_commit: latestCommit,
    added,
    removed,
    changed_files: changed,
  };
}

export interface TagEntry {
  name: string;
  commit: string;
}

/** ls-remote --tags 的输出：注释 tag 以 ^{} 行给出真正的 commit。 */
export function parseTags(stdout: string): TagEntry[] {
  const direct = new Map<string, string>();
  const peeled = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const parts = line.trim().split(/\s+/);
    const sha = parts[0];
    const ref = parts[1];
    if (sha === undefined || ref === undefined) continue;
    if (!ref.startsWith("refs/tags/")) continue;
    const name = ref.slice("refs/tags/".length);
    if (name.endsWith("^{}")) peeled.set(name.slice(0, -3), sha);
    else direct.set(name, sha);
  }
  const out: TagEntry[] = [];
  for (const [name, commit] of direct) out.push({ name, commit: peeled.get(name) ?? commit });
  return out.sort((left, right) => left.name.localeCompare(right.name));
}

function parseMain(stdout: string): string {
  for (const line of stdout.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts[1] === "refs/heads/main" && parts[0] !== undefined) return parts[0];
  }
  return "";
}

// 版本 tag：可带 v 前缀的三段数字，可选 -prerelease 后缀。
// 正例：v1.3.2、2.0.0-rc.1；反例：release-1.3（没有三段数字）、v1.3（段数不足）。
const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export interface Version {
  parts: [number, number, number];
  pre: string | null;
}

export function parseVersion(ref: string): Version | null {
  const match = VERSION_PATTERN.exec(ref);
  if (match === null) return null;
  return {
    parts: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ?? null,
  };
}

/** 语义序比较：数字段逐位比，预发布版低于同号正式版。 */
export function compareVersions(left: string, right: string): number | null {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (a === null || b === null) return null;
  for (let index = 0; index < 3; index += 1) {
    const diff = (a.parts[index] ?? 0) - (b.parts[index] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === null) return 1;
  if (b.pre === null) return -1;
  return a.pre < b.pre ? -1 : 1;
}

export function pickLatestTag(tags: readonly TagEntry[]): string | null {
  let best: string | null = null;
  for (const tag of tags) {
    if (parseVersion(tag.name) === null) continue;
    if (best === null) {
      best = tag.name;
      continue;
    }
    const order = compareVersions(tag.name, best);
    if (order !== null && order > 0) best = tag.name;
  }
  return best;
}

/** 取件缓存目录：<home>/.codebuddy/.skills-cache/<pack>/<ref>/，ref 里的非法字符换成下划线。 */
export function packCacheDir(home: string, pack: string, ref: string): string {
  const safe = ref.replace(/[^A-Za-z0-9._-]+/g, "_");
  return join(home, ".codebuddy", ".skills-cache", pack, safe);
}

export interface CloneInput {
  home: string;
  pack: string;
  ref: string;
  url: string;
  cwd: string;
  timeoutMs: number;
}

/** 缓存里已有就直接用；没有就浅克隆一份。失败返回 null，由调用方决定怎么报。 */
export function ensurePackTree(input: CloneInput): string | null {
  // ref 来自上游 tag、url 来自 lock.json：以 - 开头的值会被 git 当成选项（--branch 之后
  // 没有 -- 保护），一律拒绝，宁可「拿不到」也不执行被注入的参数。
  if (input.ref.startsWith("-") || input.url.startsWith("-")) {
    throw new CliError(`拒绝取件 ${input.pack}：ref 与 repo_url 不得以 - 开头（${input.ref} / ${input.url}）`);
  }
  const dir = packCacheDir(input.home, input.pack, input.ref);
  if (isDirectory(dir) && readdirSync(dir).length > 0) return dir;

  mkdirSync(join(dir, ".."), { recursive: true });
  const attempt = tryGit(
    ["clone", "--quiet", "--depth", "1", "--branch", input.ref, "--", input.url, dir],
    input.cwd,
    { timeoutMs: input.timeoutMs },
  );
  if (!attempt.ok) {
    rmSync(dir, { recursive: true, force: true });
    return null;
  }
  pruneCache(join(input.home, ".codebuddy", ".skills-cache", input.pack));
  return dir;
}

function pruneCache(cacheRoot: string): void {
  if (!isDirectory(cacheRoot)) return;
  const entries = readdirSync(cacheRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const path = join(cacheRoot, entry.name);
      let mtime = 0;
      try {
        mtime = statSync(path).mtimeMs;
      } catch {
        // 读不到 mtime 的缓存目录按最旧处理：它只会更早被裁掉。
        mtime = 0;
      }
      return { path, name: entry.name, mtime };
    })
    .sort((left, right) => right.mtime - left.mtime);
  for (const entry of entries.slice(CACHE_KEEP)) {
    rmSync(entry.path, { recursive: true, force: true });
  }
}

/** 扫描时跳过的目录：版本库、依赖、构建产物，以及一切点号目录。 */
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", ".test-dist"]);

export interface UpstreamSkillScan {
  /** 技能名 → 绝对路径；同名时浅层优先。 */
  dirs: Map<string, string>;
  /** 同一深度出现两个同名技能：机器不猜，交给人用 skill_root 定根。 */
  ambiguous: string[];
}

/**
 * 上游仓库里技能所在的那一层：显式 skill_root 优先，其次 skills/、vendor/<pack>/，最后仓库根。
 * skill_root 是相对取件树根的路径；写错或指不到目录就当没写，让下面的扫描兜住。
 */
export function upstreamSkillRoot(cloneDir: string, pack: string, explicit?: string | null): string {
  if (typeof explicit === "string" && explicit.length > 0) {
    const pinned = join(cloneDir, explicit);
    if (isDirectory(pinned)) return pinned;
  }
  const skills = join(cloneDir, "skills");
  if (isDirectory(skills)) return skills;
  const vendor = join(cloneDir, "vendor", pack);
  if (isDirectory(vendor)) return vendor;
  return cloneDir;
}

/**
 * 扫出上游的技能目录：从 root 往下最多 maxDepth 层，凡是自己带 SKILL.md 的目录都算一个技能。
 *
 * 不假设固定的分类层级——有的包平铺、有的按分类、有的埋得更深。同名时浅层优先；
 * 同深度撞名记为 ambiguous，由调用方决定是报错还是让人用 skill_root 指定根。
 */
export function scanUpstreamSkills(root: string, maxDepth = 4): UpstreamSkillScan {
  const dirs = new Map<string, string>();
  const depths = new Map<string, number>();
  const ambiguous: string[] = [];
  if (!isDirectory(root)) return { dirs, ambiguous };

  const record = (name: string, dir: string, depth: number): void => {
    const known = depths.get(name);
    if (known === undefined || depth < known) {
      dirs.set(name, dir);
      depths.set(name, depth);
      return;
    }
    if (depth === known && !ambiguous.includes(name)) ambiguous.push(name);
  };

  const walk = (dir: string, depth: number): void => {
    for (const name of subdirectoryNames(dir)) {
      if (SKIP_DIRS.has(name) || name.startsWith(".")) continue;
      const child = join(dir, name);
      if (existsSync(join(child, "SKILL.md"))) {
        record(name, child, depth);
        // 技能目录里的子目录是素材（lessons/、assets/），不是技能。
        continue;
      }
      if (depth < maxDepth) walk(child, depth + 1);
    }
  };

  walk(root, 1);
  return { dirs, ambiguous };
}

export function upstreamSkillDirs(root: string, maxDepth = 4): Map<string, string> {
  return scanUpstreamSkills(root, maxDepth).dirs;
}

export function upstreamSkillNames(root: string): string[] {
  return [...upstreamSkillDirs(root).keys()].sort();
}

function subdirectoryNames(root: string): string[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/**
 * 布局识别不出来时的兜底：一个技能都没有、或者同深度撞名，都说明机器判断不了。
 * 这时不猜——把 remedy 写进错误里，让人在 lock.json 用 skill_root 指定，而不是自己发明一个结果。
 */
export function assertUsableScan(scan: UpstreamSkillScan, pack: string, ref: string): void {
  if (scan.ambiguous.length > 0) {
    const names = scan.ambiguous.slice(0, 5).join("、");
    throw new CliError(
      `上游 ${pack}@${ref} 里 ${names} 同时出现在多个深度相同的目录，无法判断用哪一份；` +
        `请在 lock.json 的 ${pack} 条目里写 skill_root，指向唯一的那层技能根（相对取件树根）`,
    );
  }
  if (scan.dirs.size === 0) {
    throw new CliError(
      `上游 ${pack}@${ref} 里一个技能目录都没找到；` +
        `若技能不在 skills/ 下，请在 lock.json 的 ${pack} 条目里写 skill_root（相对取件树根，例如 "pkg/skills"）`,
    );
  }
}
