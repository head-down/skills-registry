import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * 哈希前把 CRLF 归一为 LF（字节级），再做逐文件 sha256。
 * 只做逐文件哈希，不做整目录哈希：drift 归因需要知道是哪个文件变了。
 */
function normalizeCrlf(buffer: Buffer): Buffer {
  const normalized = Buffer.allocUnsafe(buffer.length);
  let length = 0;
  for (let index = 0; index < buffer.length; index += 1) {
    const byte = buffer[index];
    if (byte === undefined) break;
    if (byte === 0x0d && buffer[index + 1] === 0x0a) continue;
    normalized[length] = byte;
    length += 1;
  }
  return normalized.subarray(0, length);
}

export function hashBuffer(buffer: Buffer): string {
  return `sha256:${createHash("sha256").update(normalizeCrlf(buffer)).digest("hex")}`;
}

/**
 * 技能文件是 KB 级 Markdown，整文件读入才能做字节级 CRLF 归一与 sha256；
 * 单个技能目录只有少量文件，不存在大文件或流式处理的必要。
 */
export function hashFile(path: string): string {
  return hashBuffer(readFileSync(path));
}

/** 目录内所有文件的相对路径（用 / 分隔）到哈希。 */
export function hashDirectory(directory: string): Record<string, string> {
  const files: Record<string, string> = {};
  walk(directory, "", files);
  return files;
}

function walk(root: string, relative: string, files: Record<string, string>): void {
  const entries = readdirSync(relative === "" ? root : join(root, relative), {
    withFileTypes: true,
  }).sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of entries) {
    const child = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      walk(root, child, files);
      continue;
    }
    if (entry.isFile()) {
      files[child] = hashFile(join(root, child));
      continue;
    }
    const path = join(root, child);
    try {
      if (statSync(path).isFile()) files[child] = hashFile(path);
    } catch {
      // 断链或不可读的条目：不参与哈希，留给 lint 处理。
    }
  }
}

/** 返回期望内容与磁盘内容的差异文件：缺失、多出、内容不同都算 drift。 */
export function diffHashes(
  expected: Record<string, string>,
  actual: Record<string, string>,
): string[] {
  const names = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  return [...names].filter((name) => expected[name] !== actual[name]).sort();
}
