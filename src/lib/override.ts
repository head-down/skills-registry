import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "./errors.js";
import { hashBuffer, hashDirectory } from "./hash.js";
import { readJsonFile } from "./json.js";
import type { RegistryIndex, Scope } from "./registry.js";
import { GLOBAL_TARGET, isDirectory } from "./sites.js";

/**
 * 覆盖层：声明式锚点串替换。
 *
 * 记录固定在 overrides/<name>/override.json，只对 public / vendor 生效。
 * 每条 edit 的 find 必须在目标文件里字面命中且恰好一次；任一 edit 失配即整体失配，
 * 不产出任何渲染内容 —— 失配是「上游改了那一段」的信号，不是可容忍的警告。
 */
export interface OverrideEdit {
  file: string;
  find: string;
  replace: string;
}

export interface OverrideRecord {
  /** 中心仓相对路径，形如 overrides/<name>/override.json。 */
  path: string;
  for: string | null;
  reason: string | null;
  /** target 名列表；空数组表示所有站点都套用。 */
  only_on: string[];
  edits: OverrideEdit[];
  /**
   * 写入时源目录的逐文件 sha256（与 state.json 的 source_sha256 同口径）。
   * 用它回答「这条补丁写完之后上游动过哪些文件」；老记录没有这个字段，按未知基线处理。
   */
  based_on: Record<string, string> | null;
}

/** 坏记录：单技能错误。sync 只阻断该技能，status 记一条告警，不拖垮整轮。 */
export interface BrokenOverride {
  name: string;
  path: string;
  error: string;
}

export interface OverrideIndex {
  records: Map<string, OverrideRecord>;
  broken: BrokenOverride[];
}

export interface OverrideHit {
  line: number;
  /** 已带行号的上下文行，可直接打印。 */
  context: string[];
}

export interface OverrideDiagnostic {
  file: string;
  find: string;
  kind: "missing" | "ambiguous";
  hits: OverrideHit[];
  message: string;
}

export interface RenderedOverride {
  ok: true;
  record: string;
  /**
   * 渲染后的全部文件：edits 命中的文件按新文本写，其余文件按原字节原样返回。
   * 用 Buffer 而不是字符串：技能目录里可以有二进制附件（图片、字体），
   * 一旦经过 UTF-8 解码再编码就会被改写。
   */
  files: Map<string, Buffer>;
  changed_files: string[];
  source_sha256: Record<string, string>;
  rendered_sha256: Record<string, string>;
}

export interface StaleOverride {
  ok: false;
  record: string;
  diagnostics: OverrideDiagnostic[];
}

export type OverrideRenderResult = RenderedOverride | StaleOverride;

/**
 * 扫 overrides/<name>/override.json，按 name 建索引。
 *
 * 一份坏 JSON 只影响它自己那个技能：损坏的记录进 broken[]，由调用方决定
 * 阻断（sync）还是告警（status），不再让一条坏记录拖垮整轮盘点或投射。
 */
export function readOverrides(registryRoot: string | null): OverrideIndex {
  const records = new Map<string, OverrideRecord>();
  const broken: BrokenOverride[] = [];
  if (registryRoot === null) return { records, broken };
  const root = join(registryRoot, "overrides");
  if (!isDirectory(root)) return { records, broken };

  const names = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    const path = join(root, name, "override.json");
    if (!existsSync(path)) continue;
    const relative = `overrides/${name}/override.json`;
    try {
      records.set(name, readRecord(path, relative));
    } catch (error) {
      broken.push({ name, path: relative, error: (error as Error).message });
    }
  }
  return { records, broken };
}

/** only_on 为空表示所有站点；非空时站点名必须在列表里才套用。 */
export function overrideAppliesOn(record: OverrideRecord, target: string): boolean {
  return record.only_on.length === 0 || record.only_on.includes(target);
}

/**
 * 覆盖层只对只读 scope 生效；fork 与覆盖层互斥，同时存在是硬错，不猜优先级。
 * 读盘类命令（status / sync）共用这一处判定，避免各写一套。
 */
export function assertOverrideScopes(overrides: Map<string, OverrideRecord>, index: RegistryIndex): void {
  for (const [name, record] of overrides) {
    const forks = index.skills.filter((skill) => skill.scope === "fork" && skill.name === name);
    if (forks.length > 0) {
      const variants = forks.map((skill) => `forks/${skill.name}@${skill.variant ?? ""}`).join("、");
      throw new CliError(
        `${record.path} 与 ${variants} 同名：同一技能上覆盖层与 fork 只能存在一种，请删除其一`,
      );
    }

    const resolved = index.byName.get(name);
    if (resolved !== undefined) {
      if (resolved.scope !== "public" && resolved.scope !== "vendor") {
        throw new CliError(`${record.path} 指向 ${resolved.scope} 技能 ${name}：覆盖层只对 public / vendor 生效`);
      }
      continue;
    }

    const skill = index.skills.find((entry) => entry.scope === "project" && entry.name === name);
    if (skill !== undefined) {
      throw new CliError(
        `${record.path} 指向项目 ${skill.project ?? ""} 的技能 ${name}：覆盖层只对 public / vendor 生效`,
      );
    }
  }
}

export interface ExpectedContent {
  /** 覆盖层是否参与本次期望：只在 public / vendor 且 only_on 命中时。 */
  applied: boolean;
  /** 源目录的逐文件哈希。 */
  source_sha256: Record<string, string>;
  /** 期望内容的逐文件哈希：覆盖层渲染成功时取渲染结果，否则等于源。 */
  rendered_sha256: Record<string, string>;
  /** 覆盖层渲染出的文件；无覆盖层或失配时为 null，表示直接复制源目录。 */
  files: Map<string, Buffer> | null;
  /** 覆盖层应生效但锚点失配时的诊断；正常情况下为空数组。 */
  diagnostics: OverrideDiagnostic[];
}

/**
 * 一个技能投射到某个 target 时的期望内容。
 *
 * 覆盖层适用判断、渲染与双向哈希只在这里算一次：deploy 与 status 共用，
 * 避免两边各写一套「记录 → 渲染 → 源」的兜底顺序。
 * 失配不产出内容（files 为 null），调用方据 diagnostics 判阻断。
 */
export function expectedContent(
  skill: { name: string; dir: string; scope: Scope },
  target: string,
  overrides: Map<string, OverrideRecord>,
): ExpectedContent {
  const record = overrides.get(skill.name);
  // 覆盖层只对 public / vendor 生效：项目 / fork 的同名技能是本仓自己的内容。
  const applies = record !== undefined
    && (skill.scope === "public" || skill.scope === "vendor")
    && overrideAppliesOn(record, target);

  if (!applies || record === undefined) {
    const source = hashDirectory(skill.dir);
    return { applied: false, source_sha256: source, rendered_sha256: source, files: null, diagnostics: [] };
  }

  const render = renderOverride(skill, record);
  if (!render.ok) {
    const source = hashDirectory(skill.dir);
    return {
      applied: true,
      source_sha256: source,
      rendered_sha256: source,
      files: null,
      diagnostics: render.diagnostics,
    };
  }

  return {
    applied: true,
    source_sha256: render.source_sha256,
    rendered_sha256: render.rendered_sha256,
    files: render.files,
    diagnostics: [],
  };
}

/** 输入技能目录 + 覆盖层记录；成功给渲染内容与双哈希，失配给诊断且不给内容。 */
export function renderOverride(
  skill: { name: string; dir: string },
  record: OverrideRecord,
): OverrideRenderResult {
  const source = readSkillFiles(skill.dir);
  // 只在文本副本上改锚点；未命中的文件最后按原始字节写回。
  const texts = new Map<string, string>();
  for (const [file, entry] of source) texts.set(file, entry.text);
  const diagnostics: OverrideDiagnostic[] = [];

  for (const edit of record.edits) {
    const file = normalizeFile(edit.file);
    const current = texts.get(file);
    if (current === undefined) {
      diagnostics.push({
        file,
        find: edit.find,
        kind: "missing",
        hits: [],
        message: `${file} 不在技能 ${skill.name} 里，锚点无法命中`,
      });
      continue;
    }

    const positions = occurrences(current, edit.find);
    if (positions.length === 0) {
      const hits = closestHits(current, edit.find);
      diagnostics.push({
        file,
        find: edit.find,
        kind: "missing",
        hits,
        message: hits.length === 0
          ? `${file} 未命中锚点 "${clip(edit.find)}"，文件里没有近似行`
          : `${file} 未命中锚点 "${clip(edit.find)}"，最接近的位置在第 ${hits[0]?.line ?? 0} 行`,
      });
      continue;
    }

    if (positions.length > 1) {
      const lines = current.split("\n");
      const hits = positions.map((position) => hitAt(lines, lineOf(current, position), 1));
      diagnostics.push({
        file,
        find: edit.find,
        kind: "ambiguous",
        hits,
        message: `${file} 的锚点 "${clip(edit.find)}" 命中 ${positions.length} 次（第 ${hits.map((hit) => hit.line).join("、")} 行），必须恰好一次`,
      });
      continue;
    }

    const position = positions[0] ?? 0;
    texts.set(file, current.slice(0, position) + edit.replace + current.slice(position + edit.find.length));
  }

  if (diagnostics.length > 0) return { ok: false, record: record.path, diagnostics };

  const files = new Map<string, Buffer>();
  const changed: string[] = [];
  for (const [file, entry] of source) {
    const text = texts.get(file) ?? entry.text;
    if (text === entry.text) {
      files.set(file, entry.bytes);
      continue;
    }
    files.set(file, Buffer.from(text, "utf8"));
    changed.push(file);
  }

  return {
    ok: true,
    record: record.path,
    files,
    changed_files: changed.sort(),
    source_sha256: hashFiles(source),
    rendered_sha256: hashBuffers(files),
  };
}

function readRecord(path: string, relative: string): OverrideRecord {
  let raw: Record<string, unknown>;
  try {
    raw = readJsonFile<Record<string, unknown>>(path);
  } catch (error) {
    throw new CliError(`${relative} 无法读取：${(error as Error).message}`);
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new CliError(`${relative} 必须是 JSON 对象`);
  }

  const source = raw.edits;
  if (!Array.isArray(source)) throw new CliError(`${relative} 的 edits 必须是数组`);

  const edits: OverrideEdit[] = source.map((item, index) => {
    const entry = item as Record<string, unknown> | null;
    const label = `${relative} 第 ${index + 1} 条 edit`;
    if (entry === null || typeof entry !== "object") throw new CliError(`${label} 必须是对象`);
    if (typeof entry.file !== "string" || entry.file.length === 0) throw new CliError(`${label} 缺 file`);
    if (typeof entry.find !== "string" || entry.find.length === 0) throw new CliError(`${label} 的 find 不能为空`);
    if (typeof entry.replace !== "string") throw new CliError(`${label} 缺 replace`);
    return { file: entry.file, find: entry.find, replace: entry.replace };
  });

  return {
    path: relative,
    for: typeof raw.for === "string" ? raw.for : null,
    reason: typeof raw.reason === "string" ? raw.reason : null,
    only_on: parseOnlyOn(raw.only_on, relative),
    edits,
    based_on: parseBasedOn(raw.based_on),
  };
}

/** 基线缺省或形状不对按「未知基线」处理：它是信息面字段，不该让整条记录不可用。 */
function parseBasedOn(value: unknown): Record<string, string> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const files: Record<string, string> = {};
  for (const [file, hash] of Object.entries(value as Record<string, unknown>)) {
    if (typeof hash === "string" && hash.length > 0) files[file] = hash;
  }
  return Object.keys(files).length === 0 ? null : files;
}

/**
 * only_on 只接受已知 target 名的数组：缺省表示全站点，但类型或名字写错必须报错。
 *
 * 过去非数组会被当成空数组——把 `"project:mine"` 写成字符串就静默升级成全站点生效；
 * 反过来拼错名字又会静默永不生效。两种都必须当场报错，不能靠 status 显示 clean 掩过去。
 */
function parseOnlyOn(value: unknown, relative: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new CliError(`${relative} 的 only_on 必须是 target 名数组（当前是 ${typeof value}）`);
  }
  return value.map((item, index) => {
    const label = `${relative} 的 only_on 第 ${index + 1} 项`;
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new CliError(`${label} 必须是 target 名`);
    }
    const projectTarget = item.startsWith("project:") && item.length > "project:".length;
    if (item !== GLOBAL_TARGET && !projectTarget) {
      throw new CliError(
        `${label} 不是已知 target：${item}（只接受 ${GLOBAL_TARGET} 或 project:<项目名>）`,
      );
    }
    return item;
  });
}

interface SkillFile {
  /** 原始字节：未命中的文件按它写回，二进制附件绝不经过字符串。 */
  bytes: Buffer;
  /** 锚点匹配用的文本：UTF-8 解码后把 CRLF 归一为 LF。 */
  text: string;
}

function readSkillFiles(dir: string): Map<string, SkillFile> {
  const files = new Map<string, SkillFile>();
  walk(dir, "", files);
  return files;
}

function walk(root: string, relative: string, files: Map<string, SkillFile>): void {
  const current = relative === "" ? root : join(root, relative);
  const entries = readdirSync(current, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const child = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      walk(root, child, files);
      continue;
    }
    if (!entry.isFile()) continue;
    const bytes = readFileSync(join(root, child));
    files.set(child, { bytes, text: bytes.toString("utf8").replace(/\r\n/g, "\n") });
  }
}

function hashFiles(files: Map<string, SkillFile>): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const [file, entry] of files) hashes[file] = hashBuffer(entry.bytes);
  return hashes;
}

function hashBuffers(files: Map<string, Buffer>): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const [file, bytes] of files) hashes[file] = hashBuffer(bytes);
  return hashes;
}

function normalizeFile(file: string): string {
  return file.replace(/\\/g, "/").replace(/^\.\//, "");
}

function occurrences(content: string, find: string): number[] {
  const positions: number[] = [];
  let index = content.indexOf(find);
  while (index !== -1) {
    positions.push(index);
    index = content.indexOf(find, index + find.length);
  }
  return positions;
}

function lineOf(content: string, position: number): number {
  let line = 1;
  for (let index = 0; index < position; index += 1) {
    if (content[index] === "\n") line += 1;
  }
  return line;
}

function hitAt(lines: readonly string[], line: number, radius: number): OverrideHit {
  const from = Math.max(1, line - radius);
  const to = Math.min(lines.length, line + radius);
  const width = String(to).length;
  const context: string[] = [];
  for (let number = from; number <= to; number += 1) {
    context.push(`${String(number).padStart(width, " ")} | ${lines[number - 1] ?? ""}`);
  }
  return { line, context };
}

/** 未命中时找目标文件里最接近锚点的行：用首行公共前缀做相似度，够不上就承认没有近似行。 */
function closestHits(content: string, find: string): OverrideHit[] {
  const lines = content.split("\n");
  const anchor = firstAnchorLine(find);
  if (anchor.length < 4) return [];

  let bestLine = 0;
  let bestScore = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? "").trim();
    if (line.length === 0) continue;
    const score = commonPrefix(line, anchor);
    if (score > bestScore) {
      bestScore = score;
      bestLine = index + 1;
    }
  }

  if (bestScore < Math.min(4, anchor.length)) return [];
  return [hitAt(lines, bestLine, 2)];
}

function firstAnchorLine(find: string): string {
  for (const line of find.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return "";
}

function commonPrefix(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index += 1;
  return index;
}

function clip(find: string): string {
  const flat = find.replace(/\s+/g, " ").trim();
  return flat.length > 48 ? `${flat.slice(0, 48)}…` : flat;
}
