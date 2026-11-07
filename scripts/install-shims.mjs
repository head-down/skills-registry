import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(process.env.SKILLS_REPO_ROOT ?? join(scriptDir, ".."));
const cliPath = join(repoRoot, "dist", "cli.js");
const home = process.env.HOME || process.env.USERPROFILE || homedir();
const binDir = join(home, ".local", "bin");

mkdirSync(binDir, { recursive: true });

const posixShim = [
  "#!/bin/sh",
  "# 由 skills-registry 的 npm run shim 生成，可删可重建。",
  `CLI="${cliPath.replace(/\\/g, "/")}"`,
  'if [ ! -f "$CLI" ]; then',
  '  echo "skills: 找不到构建产物 $CLI；请在仓库根目录运行 npm run build。" >&2',
  "  exit 1",
  "fi",
  'exec node "$CLI" "$@"',
  "",
].join("\n");

const cmdShim = [
  "@echo off",
  "rem 由 skills-registry 的 npm run shim 生成，可删可重建。",
  "setlocal",
  `set "CLI=${cliPath}"`,
  'if not exist "%CLI%" (',
  "  echo skills: 找不到构建产物 %CLI%；请在仓库根目录运行 npm run build。 1>&2",
  "  exit /b 1",
  ")",
  'node "%CLI%" %*',
  "exit /b %ERRORLEVEL%",
  "",
].join("\r\n");

const posixPath = join(binDir, "skills");
const cmdPath = join(binDir, "skills.cmd");

writeFileSync(posixPath, posixShim);
writeFileSync(cmdPath, cmdShim);
if (process.platform !== "win32") chmodSync(posixPath, 0o755);

process.stdout.write(`已写入 ${posixPath}\n已写入 ${cmdPath}\n`);
