import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { OverrideEdit } from "./override.js";

/**
 * 把「部署目录里被改过的文本」反推成覆盖层的锚点编辑。
 *
 * 覆盖层的表达力是硬边界：只能替换既有文件里的文本，不能新增/删除文件，也不做整文件替换。
 * 超出边界的改动一律判失败并说清原因 —— 那是 fork 的领地，不在这里凑合。
 */
export interface DeriveSuccess {
  ok: true;
  edits: OverrideEdit[];
}

export interface DeriveFailure {
  ok: false;
  diagnostics: string[];
}

export type DeriveResult = DeriveSuccess | DeriveFailure;

interface Hunk {
  /** 源文件行区间 [a_start, a_end)。 */
  a_start: number;
  a_end: number;
  /** 目标文件行区间 [b_start, b_end)。 */
  b_start: number;
  b_end: number;
}

/** 读一棵技能目录树为「相对路径 → 原始字节」，跳过 .git。 */
export function readTree(dir: string, options: { root?: string } = {}): Map<string, Buffer> {
  const root = options.root ?? dir;
  const files = new Map<string, Buffer>();
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((left, right) => (left.name < right.name ? -1 : 1))) {
      if (entry.name === ".git") continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.set(relative(root, path).replace(/\\/gu, "/"), readFileSync(path));
    }
  };
  walk(dir);
  return files;
}

/**
 * 逐文件比对；只接受「文本替换」能表达的全部差异。
 * 文件集合不同、二进制内容变化、整文件替换都是失败，不尝试降级表达。
 */
export function deriveEdits(
  source: Map<string, Buffer>,
  target: Map<string, Buffer>,
): DeriveResult {
  const diagnostics: string[] = [];
  const edits: OverrideEdit[] = [];

  for (const file of [...target.keys()].sort()) {
    if (!source.has(file)) diagnostics.push(`目标多出文件 ${file}：覆盖层不能新增文件，请改用 fork`);
  }
  for (const file of [...source.keys()].sort()) {
    if (!target.has(file)) diagnostics.push(`目标缺少文件 ${file}：覆盖层不能删除文件，请改用 fork`);
  }
  if (diagnostics.length > 0) return { ok: false, diagnostics };

  for (const file of [...source.keys()].sort()) {
    const before = source.get(file);
    const after = target.get(file);
    if (before === undefined || after === undefined) continue;
    if (before.equals(after)) continue;

    const beforeText = decodeText(before);
    const afterText = decodeText(after);
    if (beforeText === null || afterText === null) {
      diagnostics.push(`${file} 是二进制文件：覆盖层只能改文本，请改用 fork`);
      continue;
    }

    const derived = editsForFile(file, normalize(beforeText), normalize(afterText));
    if (derived.ok) edits.push(...derived.edits);
    else diagnostics.push(derived.message);
  }

  return diagnostics.length > 0 ? { ok: false, diagnostics } : { ok: true, edits };
}

/** 中心仓相对路径，形如 vendor/matt-pocock/implement；写进 override.json 的 for 字段。 */
export function registryRelative(registryRoot: string, dir: string): string {
  return relative(registryRoot, dir).replace(/\\/gu, "/");
}

function editsForFile(
  file: string,
  before: string,
  after: string,
): { ok: true; edits: OverrideEdit[] } | { ok: false; message: string } {
  const a = before.split("\n");
  const b = after.split("\n");
  const hunks = diffLines(a, b);

  // 一行都没留下 = 整文件重写：锚点会退化成全文替换，上游一动就碎。
  const replacedLines = hunks.reduce((sum, hunk) => sum + (hunk.a_end - hunk.a_start), 0);
  const trailingEmpty = a.length > 0 && a[a.length - 1] === "" ? 1 : 0;
  if (a.length - replacedLines - trailingEmpty <= 0) {
    return { ok: false, message: `${file} 是整文件替换：锚点式覆盖层表达不了，请改用 fork` };
  }

  const edits: OverrideEdit[] = [];
  const working = [...a];
  let delta = 0;

  for (const hunk of hunks) {
    const position = hunk.a_start + delta;
    const oldLines = a.slice(hunk.a_start, hunk.a_end);
    const newLines = b.slice(hunk.b_start, hunk.b_end);
    const current = working.slice(position, position + oldLines.length);
    if (current.join("\n") !== oldLines.join("\n")) {
      return { ok: false, message: `${file}: 内部行号错位，无法生成锚点（这是缺陷，请报告）` };
    }

    const anchored = findAnchor(file, working, position, oldLines.length, hunk.a_start);
    if (!anchored.ok) return anchored;

    const replacement = [
      ...working.slice(anchored.start, position),
      ...newLines,
      ...working.slice(position + oldLines.length, anchored.end),
    ];
    edits.push({ file, find: anchored.find, replace: replacement.join("\n") });
    working.splice(anchored.start, anchored.end - anchored.start, ...replacement);
    delta += newLines.length - oldLines.length;
  }

  if (working.join("\n") !== after) {
    return { ok: false, message: `${file}: 回放后与部署内容不一致，拒绝生成不可信的覆盖层` };
  }
  return { ok: true, edits };
}

/** 从改动区间向两侧扩上下文，直到 find 在文件里恰好出现一次。 */
function findAnchor(
  file: string,
  lines: readonly string[],
  position: number,
  oldLength: number,
  sourceLine: number,
): { ok: true; start: number; end: number; find: string } | { ok: false; message: string } {
  const text = lines.join("\n");
  const limit = Math.max(40, lines.length);
  for (let context = 0; context <= limit; context += 1) {
    const start = Math.max(0, position - context);
    const end = Math.min(lines.length, position + oldLength + context);
    const find = lines.slice(start, end).join("\n");
    if (find.length === 0) continue;
    if (countOccurrences(text, find) === 1) return { ok: true, start, end, find };
  }
  return {
    ok: false,
    message: `${file}:${sourceLine + 1} 附近无法生成唯一锚点（同样的文本出现多次）：把改动挪到更具体的一段，或改用 fork`,
  };
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let index = 0;
  while (true) {
    const hit = text.indexOf(needle, index);
    if (hit === -1) return count;
    count += 1;
    index = hit + Math.max(1, needle.length);
  }
}

/** 行级 LCS：返回连续的「替换区间」，纯插入/删除也落成一侧为空的一个区间。 */
function diffLines(a: readonly string[], b: readonly string[]): Hunk[] {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const table = new Int32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] = a[i] === b[j]
        ? (table[(i + 1) * width + j + 1] ?? 0) + 1
        : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }

  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    const aStart = i;
    const bStart = j;
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) break;
      if (j >= m) { i += 1; continue; }
      if (i >= n) { j += 1; continue; }
      const down = table[(i + 1) * width + j] ?? 0;
      const right = table[i * width + j + 1] ?? 0;
      if (down >= right) i += 1;
      else j += 1;
    }
    hunks.push({ a_start: aStart, a_end: i, b_start: bStart, b_end: j });
  }
  return hunks;
}

function decodeText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  return bytes.toString("utf8");
}

function normalize(text: string): string {
  return text.replace(/\r\n/gu, "\n");
}
