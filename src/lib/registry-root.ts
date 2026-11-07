import { CliError } from "./errors.js";
import { expandPath, isDirectory, loadConfig } from "./sites.js";

export interface RegistryRootOptions {
  /** unadopt 会删目录，先确认它确实是中心仓；其余命令让后续读盘各自报错。 */
  requireDirectory?: boolean;
}

/**
 * 本机配置里的中心仓路径 → 绝对路径。
 *
 * 会改中心仓的命令（adopt / unadopt / fork / collect）共用这一处：
 * 未配置就只说「没登记」并点名配置文件，不替人猜默认位置。
 */
export function resolveRegistryRoot(home: string, options: RegistryRootOptions = {}): string {
  const config = loadConfig(home);
  if (config.registry === null) {
    throw new CliError(`本机配置没有登记中心仓：${config.path}`);
  }
  const expanded = expandPath(config.registry, home);
  if (options.requireDirectory === true && !isDirectory(expanded)) {
    throw new CliError(`中心仓不存在或不是目录：${expanded}`);
  }
  return expanded;
}

/** cpSync 的 filter：.git 是仓库自己的历史，绝不带进技能目录。 */
export function skipGit(path: string): boolean {
  return !path.split(/[\/]/u).includes(".git");
}
