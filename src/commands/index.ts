import { command as dashboardCommand } from "./dashboard.js";
import { placeholderCommand } from "./placeholder.js";
import { command as pruneCommand } from "./prune.js";
import { command as restoreCommand } from "./restore.js";
import { command as snapshotsCommand } from "./snapshots.js";
import { command as statusCommand } from "./status.js";
import { command as syncCommand } from "./sync.js";
import type { Command } from "./types.js";

/**
 * 命令面固定为一组不重叠的动词，顺序即帮助里的顺序。
 * 实现某张票时，把对应占位换成该命令模块的 run，不要新增动词。
 */
export const COMMANDS: readonly Command[] = [
  syncCommand,
  statusCommand,
  placeholderCommand("check", "手动检查上游是否有更新（只问不改）", "T05"),
  dashboardCommand,
  placeholderCommand("lint", "对技能目录跑机械检查", "T07"),
  placeholderCommand("adopt", "把项目技能升格为中心仓资产", "T07"),
  placeholderCommand("unadopt", "撤销一次采纳", "T08"),
  placeholderCommand("fork", "生成自有变体", "T09"),
  placeholderCommand("collect", "把部署目录的改动收回中心仓", "T09"),
  placeholderCommand("upgrade", "升级或回滚上游到指定 ref", "T05"),
  restoreCommand,
  snapshotsCommand,
  pruneCommand,
];
