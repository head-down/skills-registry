import { command as checkCommand } from "./check.js";
import { command as dashboardCommand } from "./dashboard.js";
import { placeholderCommand } from "./placeholder.js";
import { command as statusCommand } from "./status.js";
import { command as syncCommand } from "./sync.js";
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
  placeholderCommand("lint", "对技能目录跑机械检查", "T07"),
  placeholderCommand("adopt", "把项目技能升格为中心仓资产", "T07"),
  placeholderCommand("unadopt", "撤销一次采纳", "T08"),
  placeholderCommand("fork", "生成自有变体", "T09"),
  placeholderCommand("collect", "把部署目录的改动收回中心仓", "T09"),
  upgradeCommand,
  placeholderCommand("restore", "用快照恢复部署目录", "T10"),
  placeholderCommand("snapshots", "列举或回收快照", "T10"),
  placeholderCommand("prune", "把站点上不该存在的技能移入回收区", "T11"),
];
