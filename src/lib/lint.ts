import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * 采纳前的机械门：六类硬错，任一命中即失败，没有 --force，也没有跳过开关。
 * 只读磁盘，不解释 Markdown，不做可复用性评估。
 */
export type LintRule =
  | "absolute-path"
  | "machine-path"
  | "identity"
  | "secret"
  | "frontmatter"
  | "name-mismatch";

export interface LintViolation {
  rule: LintRule;
  /** 相对目标路径，用 / 分隔。 */
  file: string;
  line: number;
  message: string;
}

export interface LintResult {
  violations: LintViolation[];
  ok: boolean;
}

export interface LintOptions {
  /** 采纳 --as 之后的目标名：name 应与它一致，而不是源目录名。 */
  expectedName?: string;
}

export const RULE_LABELS: Record<LintRule, string> = {
  "absolute-path": "绝对路径",
  "machine-path": "本机专属路径",
  identity: "用户名/主机名/内网地址",
  secret: "密钥模式",
  frontmatter: "frontmatter",
  "name-mismatch": "name 与目录名不一致",
};

// 盘符路径：C:\ / D:/；前面紧邻字母时判为 URL scheme（http:// 的 p:/ 不算盘符）。
const DRIVE_PATH = /(?<![A-Za-z0-9+.-])[A-Za-z]:[\\/]/u;
// Git Bash 风格 /d/xxx；单字母段且后面还有一段，才可能是挂载点。
const MOUNT_PATH = /(^|[^A-Za-z0-9_.-])\/[A-Za-z]\/(?=[A-Za-z0-9_.-])/u;
// 常见 POSIX 绝对路径根；/code-review 这类斜杠命令不在此列。
const POSIX_PATH =
  /(^|[^A-Za-z0-9_.-])\/(?:usr|etc|home|Users|opt|var|tmp|root|mnt|srv|bin|sbin|lib|proc|dev|sys)\//u;

const HOME_PATH = /(^|[^A-Za-z0-9_])~[\\/]/u;
const ENV_HOME = /%USERPROFILE%|%APPDATA%|%LOCALAPPDATA%|%USERNAME%/u;
const MACHINE_DIR = /(^|[\\/])\.(?:skills-cache|codebuddy)[\\/]/u;

const SSH_URL = /\bgit@[A-Za-z0-9._-]+:/u;
const SSH_SCHEME = /\bssh:\/\//u;
const INTERNAL_HOST = /\b[A-Za-z0-9][A-Za-z0-9.-]*\.(?:internal|intranet|corp|lan|local|localdomain|home\.arpa)\b/u;
const PRIVATE_IP = /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/u;
const DESKTOP_HOST = /\bDESKTOP-[A-Z0-9]{5,}\b/u;

/**
 * 凭据形态粗筛：任一命中就拒收。覆盖 sk-/GitHub/Slack/AWS AccessKey/JWT，
 * 以及 "api_key = xxx" 这类赋值。
 * 正例：sk-abcdefghijklmnop1234（命中）；反例：sk-short（不足 16 位，不命中）。
 */
const SECRET_PATTERNS: ReadonlyArray<RegExp> = [
  /\bsk-[A-Za-z0-9_-]{16,}/u,
  /\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{20,}/u,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./u,
  /\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|passwd|webhook)\b\s*[:=]\s*["']?[A-Za-z0-9_./-]{12,}/iu,
  /access_token=[A-Za-z0-9]{12,}/u,
];

const SKIP_DIRS = new Set([".git", "node_modules", ".skills-cache"]);

export function lintSkillDirectory(dir: string, options: LintOptions = {}): LintResult {
  const violations: LintViolation[] = [];
  const expectedName = options.expectedName ?? skillNameOf(basename(dir));

  const files = collectFiles(dir);
  for (const file of files) {
    const text = readText(join(dir, file));
    if (text === null) continue;
    const lines = text.split(/\r?\n/);
    scanLines(file, lines, violations);
  }

  const skillFiles = files.filter((file) => basename(file) === "SKILL.md");
  if (skillFiles.length === 0) {
    violations.push({
      rule: "frontmatter",
      file: "SKILL.md",
      line: 1,
      message: "缺少 SKILL.md",
    });
  }
  for (const file of skillFiles) {
    const text = readText(join(dir, file)) ?? "";
    violations.push(...checkFrontmatter(file, text, expectedName));
  }

  return { violations: sortViolations(violations), ok: violations.length === 0 };
}

/** `forks/<name>@<variant>` 的目录名带变体，技能名仍是 @ 前那截。 */
function skillNameOf(dirName: string): string {
  const at = dirName.lastIndexOf("@");
  return at > 0 ? dirName.slice(0, at) : dirName;
}

function scanLines(file: string, lines: readonly string[], out: LintViolation[]): void {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const lineNumber = index + 1;
    if (DRIVE_PATH.test(line) || MOUNT_PATH.test(line) || POSIX_PATH.test(line)) {
      out.push({
        rule: "absolute-path",
        file,
        line: lineNumber,
        message: `出现绝对路径：${line.trim()}`,
      });
    }
    if (HOME_PATH.test(line) || ENV_HOME.test(line) || MACHINE_DIR.test(line)) {
      out.push({
        rule: "machine-path",
        file,
        line: lineNumber,
        message: `出现本机专属路径：${line.trim()}`,
      });
    }
    if (
      SSH_URL.test(line)
      || SSH_SCHEME.test(line)
      || INTERNAL_HOST.test(line)
      || PRIVATE_IP.test(line)
      || DESKTOP_HOST.test(line)
    ) {
      out.push({
        rule: "identity",
        file,
        line: lineNumber,
        message: `出现用户名/主机名/内网地址：${line.trim()}`,
      });
    }
    if (SECRET_PATTERNS.some((pattern) => pattern.test(line))) {
      out.push({
        rule: "secret",
        file,
        line: lineNumber,
        message: `出现密钥模式：${line.trim()}`,
      });
    }
  }
}

interface Frontmatter {
  present: boolean;
  closeLine: number;
  name: string | null;
  nameLine: number;
  description: string | null;
}

function parseFrontmatter(text: string): Frontmatter {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const empty: Frontmatter = { present: false, closeLine: 1, name: null, nameLine: 1, description: null };
  if ((lines[0] ?? "").trim() !== "---") return empty;

  let closeLine = 1;
  let name: string | null = null;
  let nameLine = 1;
  let description: string | null = null;
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "---") {
      closeLine = index + 1;
      break;
    }
    const match = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/u.exec(line);
    if (match === null) continue;
    const key = match[1];
    const value = stripQuotes((match[2] ?? "").trim());
    if (key === "name" && value.length > 0) {
      name = value;
      nameLine = index + 1;
    }
    if (key === "description" && value.length > 0) description = value;
  }
  return { present: true, closeLine, name, nameLine, description };
}

function checkFrontmatter(file: string, text: string, expectedName: string): LintViolation[] {
  const out: LintViolation[] = [];
  const frontmatter = parseFrontmatter(text);
  if (!frontmatter.present) {
    out.push({ rule: "frontmatter", file, line: 1, message: "缺少 frontmatter" });
    return out;
  }
  if (frontmatter.name === null) {
    out.push({ rule: "frontmatter", file, line: frontmatter.closeLine, message: "frontmatter 缺 name" });
  }
  if (frontmatter.description === null) {
    out.push({ rule: "frontmatter", file, line: frontmatter.closeLine, message: "frontmatter 缺 description" });
  }
  if (frontmatter.name !== null && frontmatter.name !== expectedName) {
    out.push({
      rule: "name-mismatch",
      file,
      line: frontmatter.nameLine,
      message: `frontmatter name ${frontmatter.name} 与目录名 ${expectedName} 不一致`,
    });
  }
  return out;
}

function collectFiles(root: string): string[] {
  const out: string[] = [];
  walk("");
  return out.sort();

  function walk(relative: string): void {
    let entries;
    try {
      entries = readdirSync(relative === "" ? root : join(root, relative), { withFileTypes: true });
    } catch {
      // 读不到的目录跳过：机械门只报得出来的问题，不因一个坏目录整轮失败。
      return;
    }
    for (const entry of entries) {
      const child = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(child);
        continue;
      }
      if (entry.isFile()) out.push(child);
      else {
        try {
          if (statSync(join(root, child)).isFile()) out.push(child);
        } catch {
          // 断链不参与机械检查。
        }
      }
    }
  }
}

/** 二进制文件不扫：技能目录里的内容按文本处理，含 NUL 的文件跳过。 */
function readText(path: string): string | null {
  try {
    const buffer = readFileSync(path);
    if (buffer.includes(0)) return null;
    return buffer.toString("utf8");
  } catch {
    // 读不到就按二进制处理：不参与文本规则，也不阻断。
    return null;
  }
}

function stripQuotes(value: string): string {
  if (value.length >= 2 && (value.startsWith('"') && value.endsWith('"') || value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1).trim();
  }
  return value;
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter((part) => part.length > 0).pop() ?? path;
}

function sortViolations(violations: LintViolation[]): LintViolation[] {
  return violations.sort((left, right) => {
    if (left.file !== right.file) return left.file.localeCompare(right.file);
    if (left.line !== right.line) return left.line - right.line;
    return left.rule.localeCompare(right.rule);
  });
}

/** 人类可读的一行：文件名:行号 规则 说明。 */
export function formatViolation(violation: LintViolation): string {
  return `${violation.file}:${violation.line}  ${RULE_LABELS[violation.rule]}  ${violation.message}`;
}
