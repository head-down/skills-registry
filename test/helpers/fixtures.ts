import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { World } from "./world.js";

/** 测试侧的独立哈希实现：不 import src，避免与被测代码同源。 */
export function hashMap(files: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, content] of Object.entries(files)) {
    const normalized = content.replace(/\r\n/g, "\n");
    out[path] = `sha256:${createHash("sha256").update(normalized, "utf8").digest("hex")}`;
  }
  return out;
}

/** 在上游仓库里跑一条 git 命令并返回 stdout（测试自己算期望值，不经被测代码）。 */
export function gitOutput(dir: string, args: string[]): string {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${result.stderr}`);
  return result.stdout ?? "";
}

/** 上游仓库里某个 ref 的完整 commit sha。 */
export function upstreamSha(world: World, ref: string): string {
  return gitOutput(world.upstream, ["rev-parse", ref]).trim();
}

export function writeLock(world: World, packs: Record<string, unknown>): void {
  writeJson(join(world.registry, "lock.json"), { schema_version: 1, packs });
}

/** 把中心仓当前改动提交掉：会改中心仓的命令都要求干净工作区。 */
export function commitRegistry(world: World, message = "chore: fixture"): string {
  gitOutput(world.registry, ["add", "-A"]);
  gitOutput(world.registry, ["commit", "-q", "-m", message]);
  return gitOutput(world.registry, ["rev-parse", "HEAD"]).trim();
}

export function upstreamPath(world: World): string {
  return join(globalMetaDir(world), "upstream.json");
}

export function readUpstream(world: World): Record<string, unknown> {
  return JSON.parse(readFileSync(upstreamPath(world), "utf8")) as Record<string, unknown>;
}

export function globalDeployDir(world: World): string {
  return join(world.home, ".codebuddy", "skills");
}

export function globalMetaDir(world: World): string {
  return join(world.home, ".codebuddy", ".skills");
}

export function projectDeployDir(world: World): string {
  return join(world.project, ".codebuddy", "skills");
}

export function projectMetaDir(world: World): string {
  return join(world.project, ".skills");
}

export function writeConfig(
  world: World,
  overrides: Record<string, unknown> = {},
): void {
  writeJson(join(globalMetaDir(world), "config.json"), {
    registry: world.registry,
    targets: { "codebuddy-global": globalDeployDir(world) },
    active_forks: {},
    ...overrides,
  });
}

/** 技能目录的最小内容：frontmatter 权威，skill.json 随技能投射。 */
export function skillFiles(
  name: string,
  sidecar: Record<string, unknown> = { scope: "public", targets: ["codebuddy-global"] },
  body = "正文。\n",
): Record<string, string> {
  return {
    "SKILL.md": `---\nname: ${name}\ndescription: ${name} 测试技能\n---\n\n${body}`,
    "skill.json": `${JSON.stringify(sidecar, null, 2)}\n`,
  };
}

export function writeRegistrySkill(
  world: World,
  relativeDir: string,
  files: Record<string, string>,
): string {
  const dir = join(world.registry, relativeDir);
  writeFiles(dir, files);
  return dir;
}

export function deploySkill(
  siteRoot: string,
  name: string,
  files: Record<string, string>,
): string {
  const dir = join(siteRoot, name);
  writeFiles(dir, files);
  return dir;
}

export function writeState(
  world: World,
  site: "global" | "project",
  skills: Record<string, { rendered: Record<string, string>; deployedAt?: string }>,
  lastCleanSync: { at: string; commit: string } | null = null,
): void {
  const stateSkills: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(skills)) {
    stateSkills[name] = {
      target: site === "global" ? "codebuddy-global" : `project:${projectName(world)}`,
      path: join(site === "global" ? globalDeployDir(world) : projectDeployDir(world), name),
      owner: null,
      origin: null,
      resolved_commit: null,
      deployed_at: entry.deployedAt ?? "2026-11-07T10:15:00+08:00",
      deployed_files: Object.keys(entry.rendered).sort(),
      source_sha256: hashMap(entry.rendered),
      rendered_sha256: hashMap(entry.rendered),
      last_restore: null,
    };
  }
  writeJson(join(site === "global" ? globalMetaDir(world) : projectMetaDir(world), "state.json"), {
    schema_version: 1,
    site,
    last_clean_sync: lastCleanSync,
    skills: stateSkills,
  });
}

export function writeProjectManifest(world: World, manifest: Record<string, unknown>): void {
  writeJson(join(world.project, ".skills.json"), manifest);
}

export function writeAliases(world: World, aliases: Record<string, unknown>): void {
  writeJson(join(world.registry, "aliases.json"), { schema_version: 1, aliases });
}

export function projectName(world: World): string {
  const manifestPath = join(world.project, ".skills.json");
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { project?: string };
    if (typeof manifest.project === "string" && manifest.project.length > 0) return manifest.project;
  }
  return "project";
}

export function readStatus(world: World, site: "global" | "project" = "global"): Record<string, unknown> {
  const path = join(site === "global" ? globalMetaDir(world) : projectMetaDir(world), "status.json");
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    const target = join(dir, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}
