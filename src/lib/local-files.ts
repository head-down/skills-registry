import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "./errors.js";
import { readJsonFile, writeJsonFile } from "./json.js";
import { isDirectory } from "./sites.js";

export interface StateSkill {
  target?: string;
  path?: string;
  /** 上游归属，例如 <pack>/<name>；无法判定时为 null。 */
  owner?: string | null;
  /** { type: override|fork|vendor|public|project|local, override?, scope? }。 */
  origin?: unknown;
  resolved_commit?: string | null;
  deployed_at?: string;
  deployed_files?: string[];
  source_sha256?: Record<string, string>;
  rendered_sha256?: Record<string, string>;
  last_restore?: unknown;
}

export interface SiteState {
  schema_version?: number;
  site?: string;
  last_clean_sync?: unknown;
  skills: Record<string, StateSkill>;
}

/**
 * state.json 的唯一写盘口径：schema / last_clean_sync 兜底、键排序、末尾一个换行。
 * deploy 与 collect 都调用这里，避免两份「拼 state」的实现各写各的。
 */
export function writeStateFile(metaDir: string, state: SiteState): void {
  writeJsonFile(join(metaDir, "state.json"), {
    schema_version: state.schema_version ?? 1,
    site: state.site,
    last_clean_sync: state.last_clean_sync ?? null,
    skills: state.skills,
  });
}

export interface AliasEntry {
  to?: string;
  deleted?: boolean;
}

export interface LockPack {
  repo_url?: string;
  host?: string;
  package_type?: string;
  version?: string;
  resolved_ref?: string;
  resolved_commit?: string;
  content_hash?: string;
  skill_subset?: string[];
  /** 上游取件树里技能所在的那一层（相对路径）。技能不在 skills/ 下时由人手工指定。 */
  skill_root?: string;
  declared_license?: string;
  hold?: { ref?: string; since?: string };
}

export interface LockFile {
  packs: Record<string, LockPack>;
}

export interface RequireDeclaration {
  name: string;
  mode: "global" | "project";
}

export interface DeclinedDeclaration {
  name: string;
  reason: string | null;
  since: string | null;
}

export interface ProjectManifest {
  project: string | null;
  registry: string | null;
  requires: RequireDeclaration[];
  declined: DeclinedDeclaration[];
}

/** state.json 缺失即视为未部署；坏文件则明确报错，不静默当成空。 */
export function readState(metaDir: string): SiteState | null {
  const path = join(metaDir, "state.json");
  if (!existsSync(path)) return null;
  const raw = readJson(path);
  const skills: Record<string, StateSkill> = {};
  const source = raw.skills;
  if (source !== null && typeof source === "object" && !Array.isArray(source)) {
    for (const [name, value] of Object.entries(source as Record<string, unknown>)) {
      if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
      const entry = value as Record<string, unknown>;
      skills[name] = {
        target: typeof entry.target === "string" ? entry.target : undefined,
        path: typeof entry.path === "string" ? entry.path : undefined,
        owner: typeof entry.owner === "string" ? entry.owner : null,
        origin: entry.origin !== null && typeof entry.origin === "object" && !Array.isArray(entry.origin)
          ? entry.origin
          : null,
        resolved_commit: typeof entry.resolved_commit === "string" ? entry.resolved_commit : null,
        deployed_at: typeof entry.deployed_at === "string" ? entry.deployed_at : undefined,
        deployed_files: stringArray(entry.deployed_files),
        source_sha256: hashMap(entry.source_sha256),
        rendered_sha256: hashMap(entry.rendered_sha256),
        last_restore: entry.last_restore,
      };
    }
  }
  return {
    schema_version: typeof raw.schema_version === "number" ? raw.schema_version : undefined,
    site: typeof raw.site === "string" ? raw.site : undefined,
    last_clean_sync: raw.last_clean_sync,
    skills,
  };
}

/** aliases.json 缺失即无别名；canonical 形状是 { schema_version, aliases: { 旧名: { to } | { deleted } } }。 */
export function readAliases(registryRoot: string | null): Map<string, AliasEntry> {
  const aliases = new Map<string, AliasEntry>();
  if (registryRoot === null) return aliases;
  const path = join(registryRoot, "aliases.json");
  if (!existsSync(path)) return aliases;
  const raw = readJson(path);
  const nested = raw.aliases;
  const source = nested !== null && typeof nested === "object" && !Array.isArray(nested)
    ? nested as Record<string, unknown>
    : raw;

  for (const [name, value] of Object.entries(source)) {
    if (name === "schema_version" || name === "aliases" || name === "_note") continue;
    if (typeof value === "string") {
      aliases.set(name, { to: value, deleted: false });
      continue;
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>;
    aliases.set(name, {
      to: typeof entry.to === "string" ? entry.to : undefined,
      deleted: entry.deleted === true,
    });
  }
  return aliases;
}

export function readLock(registryRoot: string | null): LockFile | null {
  if (registryRoot === null) return null;
  const path = join(registryRoot, "lock.json");
  if (!existsSync(path)) return null;
  const raw = readJson(path);
  const packs: Record<string, LockPack> = {};
  const source = raw.packs;
  if (source !== null && typeof source === "object" && !Array.isArray(source)) {
    for (const [pack, value] of Object.entries(source as Record<string, unknown>)) {
      if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
      const entry = value as Record<string, unknown>;
      const hold = entry.hold;
      packs[pack] = {
        repo_url: typeof entry.repo_url === "string" ? entry.repo_url : undefined,
        host: typeof entry.host === "string" ? entry.host : undefined,
        package_type: typeof entry.package_type === "string" ? entry.package_type : undefined,
        version: typeof entry.version === "string" ? entry.version : undefined,
        resolved_ref: typeof entry.resolved_ref === "string" ? entry.resolved_ref : undefined,
        resolved_commit: typeof entry.resolved_commit === "string" ? entry.resolved_commit : undefined,
        content_hash: typeof entry.content_hash === "string" ? entry.content_hash : undefined,
        skill_subset: stringArray(entry.skill_subset),
        skill_root: typeof entry.skill_root === "string" ? entry.skill_root : undefined,
        declared_license: typeof entry.declared_license === "string" ? entry.declared_license : undefined,
        hold: hold !== null && typeof hold === "object" && !Array.isArray(hold)
          ? {
            ref: typeof (hold as Record<string, unknown>).ref === "string"
              ? (hold as Record<string, string>).ref
              : undefined,
            since: typeof (hold as Record<string, unknown>).since === "string"
              ? (hold as Record<string, string>).since
              : undefined,
          }
          : undefined,
      };
    }
  }
  return { packs };
}

export function readProjectManifest(root: string): ProjectManifest | null {
  const path = join(root, ".skills.json");
  if (!existsSync(path)) return null;
  const raw = readJson(path);
  const requires: RequireDeclaration[] = [];
  if (Array.isArray(raw.requires)) {
    for (const item of raw.requires) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry.name !== "string" || entry.name.length === 0) continue;
      requires.push({
        name: entry.name,
        mode: entry.mode === "project" ? "project" : "global",
      });
    }
  }
  const declined: DeclinedDeclaration[] = [];
  if (Array.isArray(raw.declined)) {
    for (const item of raw.declined) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry.name !== "string" || entry.name.length === 0) continue;
      declined.push({
        name: entry.name,
        reason: typeof entry.reason === "string" ? entry.reason : null,
        since: typeof entry.since === "string" ? entry.since : null,
      });
    }
  }
  return {
    project: typeof raw.project === "string" && raw.project.length > 0 ? raw.project : null,
    registry: typeof raw.registry === "string" && raw.registry.length > 0 ? raw.registry : null,
    requires,
    declined,
  };
}

/** 列出元数据目录下的技能快照目录，解析 <reason>-<name>-<ts>。 */
export function readSnapshots(metaDir: string, site: string): SnapshotRecord[] {
  const dir = join(metaDir, "snapshots");
  if (!isDirectory(dir)) return [];
  const records: SnapshotRecord[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const parsed = parseSnapshot(entry.name, site);
    if (parsed !== null) records.push(parsed);
  }
  return records;
}

export interface SnapshotRecord {
  site: string;
  name: string | null;
  reason: string;
  ts: string;
}

// 快照目录名是 <reason>-<name>-<ts>；ts 接受紧凑形式（20261107T101500Z）
// 或带分隔符的 ISO 形式（2026-11-07T10:15:00+08:00）。
// 命中示例：deploy-grilling-20261107T101500Z、prune-20261107T110000Z；
// 不命中示例：deploy-grilling（缺 ts）、deploy-20261107T101500Z（缺 name）。
const TIMESTAMP = "(\\d{8}T\\d{6}Z?|\\d{4}-\\d{2}-\\d{2}T\\d{2}[:-]\\d{2}[:-]\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:?\\d{2})?)";
const SNAPSHOT_PATTERN = new RegExp(`^(adopt|deploy|restore|prune)-(?:(.+)-)?${TIMESTAMP}$`);

function parseSnapshot(dirName: string, site: string): SnapshotRecord | null {
  const match = SNAPSHOT_PATTERN.exec(dirName);
  if (match === null) return null;
  const reason = match[1];
  const name = match[2];
  const ts = match[3];
  if (reason === undefined || ts === undefined) return null;
  if (reason === "prune" && name !== undefined) return null;
  if (reason !== "prune" && name === undefined) return null;
  return { site, name: name ?? null, reason, ts };
}

function readJson(path: string): Record<string, unknown> {
  try {
    const raw = readJsonFile<Record<string, unknown>>(path);
    return raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? raw
      : {};
  } catch (error) {
    throw new CliError(`${path} 无法读取：${(error as Error).message}`);
  }
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.filter((item): item is string => typeof item === "string");
  return out.length > 0 ? out : undefined;
}

function hashMap(value: unknown): Record<string, string> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (typeof child === "string") out[key.replace(/\\/g, "/")] = child;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
