import {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { CliError } from "./errors.js";

/**
 * 统一 JSON 读写约定（后续所有写盘一律复用）：
 * - key 递归按字母序，键顺序与对象构造顺序无关；
 * - 两空格缩进，末尾一个换行，不产生 CRLF；
 * - 同一内容写多少次，字节完全一致。
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const child = source[key];
      if (child === undefined) continue;
      sorted[key] = canonicalize(child);
    }
    return sorted;
  }
  return value;
}

export function stringifyJson(value: unknown): string {
  return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

export function readJsonFile<T = unknown>(path: string): T {
  const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new CliError(`${path} 不是合法 JSON：${(error as Error).message}`);
  }
}

/**
 * 写盘走「临时文件 + rename」：读者要么看到旧文件、要么看到完整的新文件，
 * 不会读到写了一半的 JSON。status 之后的各命令都依赖这一点。
 */
export function writeJsonFile(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, stringifyJson(value));
  renameSync(tmp, path);
}
