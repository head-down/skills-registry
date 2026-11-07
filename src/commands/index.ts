import { command as adoptCommand } from "./adopt.js";
import { command as checkCommand } from "./check.js";
import { command as dashboardCommand } from "./dashboard.js";
import { command as lintCommand } from "./lint.js";
import { placeholderCommand } from "./placeholder.js";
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
 * 实现某张票时，把对应占位换成该命令模块的 run，不要新增动词。
 */
export const COMMANDS: readonly Command[] = [
  syncCommand,
  statusCommand,
  checkCommand,
  dashboardCommand,
  lintCommand,
  adoptCommand,
  unadoptCommand,
  placeholderCommand("fork", "生成自有变体", "T09"),
  placeholderCommand("collect", "把部署目录的改动收回中心仓", "T09"),
  upgradeCommand,
  restoreCommand,
  snapshotsCommand,
  pruneCommand,
];
