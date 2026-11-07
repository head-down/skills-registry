import { BUILD_AT, BUILD_SHA } from "./generated/build-info.js";

export interface BuildInfo {
  sha: string;
  built_at: string;
}

/** 构建时注入的 git sha 与构建时间，用于确认跑的不是旧构建。 */
export function buildInfo(): BuildInfo {
  return { sha: BUILD_SHA, built_at: BUILD_AT };
}

export function versionLine(): string {
  return `skills ${BUILD_SHA} (built ${BUILD_AT})`;
}
