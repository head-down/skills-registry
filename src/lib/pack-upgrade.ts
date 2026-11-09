import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "./errors.js";
import { runGit, runGitBuffer, shortHeadSha, tryGit } from "./git.js";
import { hashDirectory } from "./hash.js";
import { readJsonFile, writeJsonFile } from "./json.js";
import { readLock, type LockPack } from "./local-files.js";
import { globalSite, isDirectory, loadConfig } from "./sites.js";
import {
  UPSTREAM_TIMEOUT_MS,
  compareVersions,
  ensurePackTree,
  parseVersion,
  readUpstream,
  assertUsableScan,
  runCheck,
  scanUpstreamSkills,
  upstreamSkillRoot,
} from "./upstream.js";

export type Direction = "upgrade" | "rollback" | "noop";

export interface PackUpgradeInput {
  home: string;
  registryRoot: string;
  pack: string;
  /** 目标 ref；缺省用最近一次观测的 latest_ref（没有观测就先联机查一次）。 */
  toRef: string | null;
  now?: Date;
  timeoutMs?: number;
}

export interface PackUpgradeResult {
  pack: string;
  from_ref: string;
  to_ref: string;
  direction: Direction;
  held: boolean;
  /** 本次升级 commit 的短 sha；noop 时为 null。 */
  commit: string | null;
  /** 打上的注记 tag 名；noop 时为 null。 */
  tag: string | null;
  message: string;
}

interface TagContent {
  files: Map<string, Buffer>;
  skill_names: string[];
  commit: string | null;
}

/**
 * 升级与回滚共用的执行内核：解析目标 ref、取件、判定方向、改 lock、替换 vendor、
 * 一次 commit、打注记 tag。投射不在这里做（由调用方复用 sync 内核）。
 */
export function applyPackVersion(input: PackUpgradeInput): PackUpgradeResult {
  const now = input.now ?? new Date();
  const timeoutMs = input.timeoutMs ?? UPSTREAM_TIMEOUT_MS;
  const lockPath = join(input.registryRoot, "lock.json");
  if (!existsSync(lockPath)) throw new CliError(`中心仓没有 lock.json：${lockPath}`);

  const lockRaw = readJsonFile<Record<string, unknown>>(lockPath);
  const packs = packMap(lockRaw);
  const entry = packs[input.pack];
  if (entry === undefined) throw new CliError(`lock.json 里没有包 ${input.pack}`);

  const typed = readLock(input.registryRoot)?.packs[input.pack] ?? {};
  const fromRef = typed.resolved_ref ?? typed.version ?? "(未知)";
  const targetRef = input.toRef ?? latestRefOf(input, typed, timeoutMs);
  if (targetRef === null) {
    throw new CliError(`不知道 ${input.pack} 的最新版本，请用 --to 指定 ref`);
  }

  // 方向先定，再决定要不要落盘：noop 不写任何文件。
  const resolved = resolveContent(input, targetRef, timeoutMs, typed.skill_root);
  const direction = decideDirection({
    repoDir: resolved.repo_dir,
    oldRef: fromRef,
    oldCommit: typed.resolved_commit ?? null,
    newRef: targetRef,
    newCommit: resolved.commit,
    timeoutMs,
  });
  if (direction === null) {
    throw new CliError(`无法判断 ${fromRef} → ${targetRef} 的方向：既不是祖先关系，也读不出版本号`);
  }
  const tagName = `vendor/${input.pack}@${targetRef}`;
  if (direction === "noop") {
    return {
      pack: input.pack,
      from_ref: fromRef,
      to_ref: targetRef,
      direction,
      held: typed.hold !== undefined,
      commit: null,
      tag: null,
      message: `${input.pack} 已在 ${targetRef}，无需升级`,
    };
  }

  const subset = subsetOf(typed, resolved.skill_names);
  const changed = copyIntoVendor(input.registryRoot, input.pack, subset, resolved);
  // 回滚是有意停留：写 hold。升级（含升到非最新 ref）一律清空 hold——
  // 离开被 hold 的旧版本就是解除停留，不需要观测来裁决。
  const held = direction === "rollback";
  const hold = held ? { ref: targetRef, since: now.toISOString().slice(0, 10) } : undefined;

  const next: Record<string, unknown> = { ...entry, resolved_ref: targetRef };
  next.version = versionOf(targetRef) ?? entry.version;
  // 来源没有提交号（取件缓存被摊平、没有 .git）时写 null，不能留着上一个版本的 commit：
  // 那个值会让下一次 upgrade 把「同一个 commit」误判成 noop，卡在旧版本上。
  next.resolved_commit = resolved.commit;
  next.content_hash = contentHash(join(input.registryRoot, "vendor", input.pack));
  if (hold === undefined) delete next.hold;
  else next.hold = { ref: hold.ref, since: hold.since };
  packs[input.pack] = next;
  lockRaw.packs = packs;
  writeJsonFile(lockPath, lockRaw);

  const message = `upgrade: ${input.pack} ${fromRef} → ${targetRef}${held ? " (hold)" : ""}`;
  const commit = commitAll(input.registryRoot, message);
  const tag = tagCommit(input.registryRoot, tagName, message, resolved.commit);

  return {
    pack: input.pack,
    from_ref: fromRef,
    to_ref: targetRef,
    direction,
    held,
    commit,
    tag,
    message: changed
      ? `${message}（${changed} 个技能目录已替换）`
      : message,
  };
}

function latestRefOf(input: PackUpgradeInput, typed: LockPack, timeoutMs: number): string | null {
  const metaDir = globalSite(input.home, loadConfig(input.home)).meta_dir;
  const observation = readUpstream(metaDir)?.packs[input.pack] ?? null;
  if (observation !== null) return observation.latest_ref;
  try {
    const check = runCheck({ home: input.home, offline: false, timeoutMs });
    return check.doc?.packs[input.pack]?.latest_ref ?? null;
  } catch {
    // 查上游失败按「不知道最新版」处理：调用方会要求显式 --to，绝不猜一个 ref。
    return null;
  }
}

interface ResolvedContent {
  files: Map<string, Buffer> | null;
  /** 技能名 → 上游目录；从注记 tag 取件时为 null（内容已在 files 里）。 */
  dirs: Map<string, string> | null;
  skill_names: string[];
  commit: string | null;
  repo_dir: string | null;
}

/** 取件顺序：registry 已有注记 tag → 本地取件缓存 → 联机取上游；三者皆无则拒绝。 */
function resolveContent(
  input: PackUpgradeInput,
  ref: string,
  timeoutMs: number,
  skillRoot: string | undefined,
): ResolvedContent {
  const tagName = `vendor/${input.pack}@${ref}`;
  const tagged = readTaggedContent(input.registryRoot, tagName, input.pack);
  if (tagged !== null) {
    return {
      files: tagged.files,
      dirs: null,
      skill_names: tagged.skill_names,
      commit: tagged.commit,
      repo_dir: null,
    };
  }

  const cache = join(input.home, ".codebuddy", ".skills-cache", input.pack);
  const cached = join(cache, ref.replace(/[^A-Za-z0-9._-]+/g, "_"));
  if (isDirectory(cached) && existsSync(cached)) {
    const root = upstreamSkillRoot(cached, input.pack, skillRoot);
    const scan = scanUpstreamSkills(root);
    assertUsableScan(scan, input.pack, ref);
    const dirs = scan.dirs;
    return {
      files: null,
      dirs,
      skill_names: [...dirs.keys()].sort(),
      commit: gitHead(cached),
      repo_dir: isDirectory(join(cached, ".git")) ? cached : null,
    };
  }

  const typed = readLock(input.registryRoot)?.packs[input.pack];
  const url = typed?.repo_url;
  if (url === undefined) {
    throw new CliError(`拿不到 ${input.pack}@${ref}：中心仓没有该 tag、取件缓存也没有，且 lock.json 没有 repo_url`);
  }
  const tree = ensurePackTree({
    home: input.home,
    pack: input.pack,
    ref,
    url,
    cwd: input.registryRoot,
    timeoutMs,
  });
  if (tree === null) {
    throw new CliError(`拿不到 ${input.pack}@${ref}：中心仓、取件缓存与上游都没有`);
  }
  const root = upstreamSkillRoot(tree, input.pack, skillRoot);
  const scan = scanUpstreamSkills(root);
  assertUsableScan(scan, input.pack, ref);
  const dirs = scan.dirs;
  return {
    files: null,
    dirs,
    skill_names: [...dirs.keys()].sort(),
    commit: gitHead(tree),
    repo_dir: isDirectory(join(tree, ".git")) ? tree : null,
  };
}

function readTaggedContent(registryRoot: string, tag: string, pack: string): TagContent | null {
  const verify = tryGit(["rev-parse", "--verify", `refs/tags/${tag}`], registryRoot);
  if (!verify.ok) return null;
  const prefix = `vendor/${pack}`;
  const listed = tryGit(["ls-tree", "-r", tag, "--", prefix], registryRoot);
  if (!listed.ok) return null;
  const files = new Map<string, Buffer>();
  const skills = new Set<string>();
  for (const line of listed.stdout.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab === -1) continue;
    const meta = line.slice(0, tab).split(/\s+/);
    const path = line.slice(tab + 1).trim();
    const sha = meta[2];
    if (sha === undefined || !path.startsWith(`${prefix}/`)) continue;
    const relative = path.slice(prefix.length + 1);
    const slash = relative.indexOf("/");
    if (slash > 0) skills.add(relative.slice(0, slash));
    files.set(relative, runGitBuffer(["cat-file", "-p", sha], registryRoot));
  }
  return { files, skill_names: [...skills].sort(), commit: taggedCommit(registryRoot, tag) };
}

/** 注记 tag 的 message 里带一枚 upstream-commit，回滚时不用再联网就能知道它对应哪个上游提交。 */
function taggedCommit(registryRoot: string, tag: string): string | null {
  const raw = tryGit(["cat-file", "-p", `refs/tags/${tag}`], registryRoot);
  if (!raw.ok) return null;
  const match = /^upstream-commit:\s*([0-9a-f]{7,40})$/m.exec(raw.stdout);
  return match?.[1] ?? null;
}

function gitHead(dir: string): string | null {
  const result = tryGit(["rev-parse", "HEAD"], dir);
  return result.ok ? result.stdout.trim() : null;
}

interface DirectionInput {
  repoDir: string | null;
  oldRef: string;
  oldCommit: string | null;
  newRef: string;
  newCommit: string | null;
  timeoutMs: number;
}

/**
 * 方向判定：优先祖先关系（目标在当前之前 = 回滚），拿不到仓库时退回版本号比较；
 * 两者都不成立就拒绝，绝不猜。
 */
function decideDirection(input: DirectionInput): Direction | null {
  if (input.newCommit !== null && input.oldCommit !== null) {
    if (input.newCommit === input.oldCommit) return "noop";
    if (input.repoDir !== null) {
      const ancestry = ancestryOf(input);
      if (ancestry !== null) return ancestry;
    }
  }
  const order = compareVersions(input.oldRef, input.newRef);
  if (order === null) return null;
  if (order === 0) return "noop";
  return order < 0 ? "upgrade" : "rollback";
}

function ancestryOf(input: DirectionInput): Direction | null {
  const repoDir = input.repoDir;
  if (repoDir === null || input.oldCommit === null || input.newCommit === null) return null;

  if (!hasCommit(repoDir, input.oldCommit)) {
    tryGit(["fetch", "--quiet", "--depth", "1", "origin", input.oldRef], repoDir, { timeoutMs: input.timeoutMs });
  }
  if (!hasCommit(repoDir, input.oldCommit) || !hasCommit(repoDir, input.newCommit)) return null;

  if (isAncestor(repoDir, input.oldCommit, input.newCommit)) return "upgrade";
  if (isAncestor(repoDir, input.newCommit, input.oldCommit)) return "rollback";
  return null;
}

function hasCommit(repoDir: string, commit: string): boolean {
  return tryGit(["cat-file", "-e", `${commit}^{commit}`], repoDir).ok;
}

function isAncestor(repoDir: string, ancestor: string, descendant: string): boolean {
  return tryGit(["merge-base", "--is-ancestor", ancestor, descendant], repoDir).ok;
}

function subsetOf(entry: LockPack, upstreamNames: readonly string[]): string[] {
  const declared = entry.skill_subset;
  if (declared !== undefined && declared.length > 0) return [...declared].sort();
  return [...upstreamNames].sort();
}

/** 只替换 skill_subset 里的技能目录，其它包内容一个字节都不动。 */
function copyIntoVendor(
  registryRoot: string,
  pack: string,
  subset: readonly string[],
  content: ResolvedContent,
): number {
  // 先校验全部来源，再动 vendor：任一技能在来源里缺失就整体拒绝，vendor 与 lock 一个字节都不变。
  const dirs = content.dirs;
  if (dirs !== null) {
    const missing = subset.filter((skill) => !dirs.has(skill));
    if (missing.length > 0) {
      throw new CliError(`上游 ${pack}@${content.commit ?? "?"} 里没有技能目录 ${missing.join("、")}`);
    }
  }

  let changed = 0;
  const vendorPack = join(registryRoot, "vendor", pack);
  mkdirSync(vendorPack, { recursive: true });
  for (const skill of subset) {
    const target = join(vendorPack, skill);
    // skill.json 是中心仓自己的意图（scope / project_only / excludes），不是上游内容。
    // 整包替换时原样搬回，否则一次 upgrade 就会把 project_only 洗成「铺全局」。
    const metaPath = join(target, "skill.json");
    const intent = existsSync(metaPath) ? readFileSync(metaPath) : null;
    const restoreIntent = (): void => {
      if (intent !== null) writeFileSync(metaPath, intent);
    };
    rmSync(target, { recursive: true, force: true });
    if (content.files !== null) {
      const prefix = `${skill}/`;
      for (const [relative, bytes] of content.files) {
        if (!relative.startsWith(prefix)) continue;
        const file = join(target, relative.slice(prefix.length));
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, bytes);
      }
      restoreIntent();
      changed += 1;
      continue;
    }
    const source = dirs?.get(skill);
    if (source === undefined) continue;
    cpSync(source, target, { recursive: true });
    restoreIntent();
    changed += 1;
  }
  return changed;
}

/** 包内容哈希：逐文件 sha256 的规范化清单再取一次 sha256。 */
function contentHash(packDir: string): string {
  if (!isDirectory(packDir)) return `sha256:${createHash("sha256").update("").digest("hex")}`;
  const hashes = hashDirectory(packDir);
  const lines = Object.keys(hashes).sort().map((name) => `${name}:${hashes[name]}`);
  return `sha256:${createHash("sha256").update(lines.join("\n"), "utf8").digest("hex")}`;
}

function versionOf(ref: string): string | null {
  const parsed = parseVersion(ref);
  if (parsed === null) return null;
  return ref.startsWith("v") ? ref.slice(1) : ref;
}

function commitAll(registryRoot: string, message: string): string {
  runGit(["add", "-A"], registryRoot);
  const commit = tryGit(["commit", "-q", "-m", message], registryRoot);
  if (!commit.ok) {
    throw new CliError(`升级内容已落盘但未提交：${(commit.stderr || commit.error || "git commit 失败").trim()}`);
  }
  const sha = shortHeadSha(registryRoot);
  if (sha === null) throw new CliError("升级内容已落盘但未提交：读不到 HEAD");
  return sha;
}

function tagCommit(registryRoot: string, tag: string, message: string, upstreamCommit: string | null): string {
  const annotation = upstreamCommit === null ? message : `${message}\n\nupstream-commit: ${upstreamCommit}`;
  const existing = tryGit(["rev-parse", "--verify", `refs/tags/${tag}`], registryRoot);
  if (existing.ok) {
    const target = tryGit(["rev-parse", `${tag}^{commit}`], registryRoot);
    if (target.ok && target.stdout.trim() === runGit(["rev-parse", "HEAD"], registryRoot).stdout.trim()) return tag;
    runGit(["tag", "-f", "-a", tag, "-m", annotation], registryRoot);
    return tag;
  }
  const tagged = tryGit(["tag", "-a", tag, "-m", annotation], registryRoot);
  if (!tagged.ok) {
    throw new CliError(`升级已提交，但注记 tag ${tag} 没打上：${(tagged.stderr || tagged.error || "").trim()}`);
  }
  return tag;
}

function packMap(raw: Record<string, unknown>): Record<string, Record<string, unknown>> {
  const source = raw.packs;
  const packs: Record<string, Record<string, unknown>> = {};
  if (source !== null && typeof source === "object" && !Array.isArray(source)) {
    for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        packs[key] = value as Record<string, unknown>;
      }
    }
  }
  return packs;
}
