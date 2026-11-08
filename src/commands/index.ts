// 由 scripts/gen-commands-index.mjs 生成，请勿手改。
// 顺序取自 docs/contracts/commands.md，即 --help 里的顺序。
import { command as adoptCommand } from "./adopt.js";
import { command as checkCommand } from "./check.js";
import { command as collectCommand } from "./collect.js";
import { command as dashboardCommand } from "./dashboard.js";
import { command as forkCommand } from "./fork.js";
import { command as lintCommand } from "./lint.js";
import { command as pruneCommand } from "./prune.js";
import { command as restoreCommand } from "./restore.js";
import { command as snapshotsCommand } from "./snapshots.js";
import { command as statusCommand } from "./status.js";
import { command as syncCommand } from "./sync.js";
import { command as unadoptCommand } from "./unadopt.js";
import { command as upgradeCommand } from "./upgrade.js";
import type { Command } from "./types.js";

/**
 * 命令面固定为一组不重叠的动词，顺序即帮助里的顺序。
 * 新增能力只能挂到已有动词上，不要新增动词。
 */
export const COMMANDS: readonly Command[] = [
  syncCommand,
  statusCommand,
  checkCommand,
  dashboardCommand,
  lintCommand,
  adoptCommand,
  unadoptCommand,
  forkCommand,
  collectCommand,
  upgradeCommand,
  restoreCommand,
  snapshotsCommand,
  pruneCommand,
];
