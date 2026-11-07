/**
 * 上游检查的唯一缝隙。T05 在这里填真实检查（git ls-remote + 观测快照）。
 *
 * 约定：
 * - dry_run 为 true 时不得写任何字节；
 * - 抛错由 sync 兜住，只提示「上游检查跳过，按当前钉的版本继续」并继续投射；
 * - 返回 skipped 表示本构建没有可用的检查能力，sync 静默跳过。
 */
export interface UpstreamProbeContext {
  registryRoot: string | null;
  site: string;
  dry_run: boolean;
}

export interface UpstreamProbeResult {
  skipped: boolean;
}

export function probeUpstream(context: UpstreamProbeContext): UpstreamProbeResult {
  void context;
  // 测试缝隙：以进程边界模拟「上游不可达」，验证 sync 不因此阻断。
  if (process.env.SKILLS_UPSTREAM_PROBE === "throw") {
    throw new Error("由 SKILLS_UPSTREAM_PROBE=throw 注入的上游检查失败");
  }
  return { skipped: true };
}
