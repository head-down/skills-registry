import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CliError } from "./errors.js";
import { readJsonFile } from "./json.js";

export const GLOBAL_TARGET = "codebuddy-global";

export interface LocalConfig {
  path: string;
  exists: boolean;
  registry: string | null;
  targets: Record<string, string>;
  active_forks: Record<string, string>;
}

export interface Site {
  /** status.json 里 site 的取值：global 或项目名。 */
  id: string;
  /** 人类可读标签：全局站点 / 项目 mine。 */
  label: string;
  /** 该站点对应的 target 名：全局是 codebuddy-global，项目是 project:<项目名>。 */
  target: string;
  deploy_dir: string;
  meta_dir: string;
  project_root: string | null;
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    // 路径不存在或无权访问都按「不是目录」处理：status 把缺失当成一种正常状态。
    return false;
  }
}

/** ~ 展开到主目录；相对路径按主目录解析（本机配置天然以家目录为锚）。 */
export function expandPath(value: string, home: string): string {
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) return join(home, value.slice(2));
  return resolve(home, value);
}

export function configPath(home: string): string {
  return join(home, ".codebuddy", ".skills", "config.json");
}

export function loadConfig(home: string): LocalConfig {
  const path = configPath(home);
  if (!existsSync(path)) {
    return { path, exists: false, registry: null, targets: {}, active_forks: {} };
  }

  let raw: Record<string, unknown>;
  try {
    raw = readJsonFile<Record<string, unknown>>(path);
  } catch (error) {
    throw new CliError(`本机配置无法读取：${(error as Error).message}`);
  }

  return {
    path,
    exists: true,
    registry: typeof raw.registry === "string" && raw.registry.length > 0 ? raw.registry : null,
    targets: stringMap(raw.targets),
    active_forks: stringMap(raw.active_forks),
  };
}

function stringMap(value: unknown): Record<string, string> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (typeof child === "string" && child.length > 0) out[key] = child;
  }
  return out;
}

/** 全局站点：部署目录取配置里的 target，元数据目录固定为其兄弟目录。 */
export function globalSite(home: string, config: LocalConfig): Site {
  const configured = config.targets[GLOBAL_TARGET];
  const deploy = configured === undefined
    ? join(home, ".codebuddy", "skills")
    : expandPath(configured, home);
  return {
    id: "global",
    label: "全局站点",
    target: GLOBAL_TARGET,
    deploy_dir: deploy,
    meta_dir: join(home, ".codebuddy", ".skills"),
    project_root: null,
  };
}

export function projectSite(root: string, name: string): Site {
  return {
    id: name,
    label: `项目 ${name}`,
    target: `project:${name}`,
    deploy_dir: join(root, ".codebuddy", "skills"),
    meta_dir: join(root, ".skills"),
    project_root: root,
  };
}

/**
 * 项目发现只靠 cwd 向上找 .skills.json：不扫描全盘，也不维护项目清单。
 * 返回 .skills.json 所在目录，即项目根。
 */
export function findProjectRoot(cwd: string): string | null {
  let current = resolve(cwd);
  while (true) {
    if (existsSync(join(current, ".skills.json"))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}
