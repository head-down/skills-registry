import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseFlags, type FlagSpec } from "../lib/args.js";
import { CliError, EXIT_OK, UsageError } from "../lib/errors.js";
import { homeDir } from "../lib/home.js";
import { readJsonFile } from "../lib/json.js";
import { compareKeys } from "../lib/order.js";
import { globalSite, loadConfig } from "../lib/sites.js";
// 生命周期封闭枚举只有一处定义：看板分组顺序与 status.json 的 summary 键天然一致。
import { LIFECYCLES } from "../lib/status.js";
import type { Command } from "./types.js";

const STYLE = `* { box-sizing: border-box; }
body { margin: 0; padding: 32px 24px 64px; font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; line-height: 1.6; color: #1f2328; background: #f6f7f9; }
main { max-width: 1080px; margin: 0 auto; }
h1 { font-size: 24px; margin: 0 0 4px; }
h2 { font-size: 16px; margin: 32px 0 8px; }
h3 { font-size: 14px; margin: 16px 0 6px; color: #57606a; font-weight: 600; }
.meta { color: #57606a; font-size: 13px; margin: 0; }
.meta code, td code, li code { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: 12px; background: #eff2f5; padding: 1px 4px; border-radius: 4px; }
.counts { display: grid; grid-template-columns: repeat(auto-fill, minmax(118px, 1fr)); gap: 8px; }
.count { background: #fff; border: 1px solid #d0d7de; border-radius: 6px; padding: 8px 10px; }
.count b { display: block; font-size: 20px; font-variant-numeric: tabular-nums; }
.count span { color: #57606a; font-size: 12px; }
.total { border-color: #8c959f; }
table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #d0d7de; border-radius: 6px; font-size: 13px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #eaeef2; vertical-align: top; }
th { font-weight: 600; color: #57606a; background: #f6f8fa; white-space: nowrap; }
tr:last-child td { border-bottom: 0; }
.tag { display: inline-block; font-size: 11px; padding: 0 6px; border-radius: 10px; background: #eaeef2; color: #57606a; }
.empty { color: #6e7781; font-size: 13px; margin: 4px 0; }
ul { margin: 4px 0; padding-left: 20px; font-size: 13px; }
footer { margin-top: 48px; color: #6e7781; font-size: 12px; }`;

/** 文本一律转义：技能名、告警原因、上游字段都可能带尖括号。 */
function esc(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** 站点在人类文案里的前缀；项目名后带一个空格，与 status 的输出保持一致。 */
function sitePrefix(site: string | null): string {
  if (site === null || site === "global") return "全局站点";
  return `项目 ${site} `;
}

interface SkillRow {
  name: string;
  /** 技能所在站点：global 或项目名；旧契约缺这个字段时按 global 处理。 */
  site: string;
  scope: string | null;
  status: string;
  version: string | null;
  upstream: string | null;
  pinned: string | null;
  drift_files: string[];
}

interface AnomalyRow {
  name: string;
  site: string | null;
  kind: string;
}

interface WarningRow {
  code: string;
  site: string | null;
  name: string;
  message: string;
}

const FLAGS: FlagSpec = { booleans: ["json"], strings: ["out"], aliases: { o: "out" } };

export const command: Command = {
  name: "dashboard",
  summary: "由 status.json 生成自包含静态看板",
  flags: FLAGS,
  run({ argv, json }) {
    const { flags } = parseFlags(argv, FLAGS);
    const output = flags.out;
    if (typeof output !== "string" || output.length === 0) {
      throw new UsageError("dashboard 需要 -o <path> 指定输出文件");
    }

    const home = homeDir();
    const metaDir = globalSite(home, loadConfig(home)).meta_dir;
    const statusPath = join(metaDir, "status.json");
    if (!existsSync(statusPath)) {
      throw new CliError(`没有 ${statusPath}：请先运行 skills status 生成状态契约。`);
    }

    let doc: Record<string, unknown>;
    try {
      doc = readJsonFile<Record<string, unknown>>(statusPath);
    } catch (error) {
      throw new CliError(`${statusPath} 无法解析：${(error as Error).message}。请重新运行 skills status。`);
    }

    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, renderDashboard(doc));
    // --json 时 stdout 只允许 JSON：成功文案改走 stderr。
    const done = `看板已生成：${output}\n`;
    if (json || flags.json === true) process.stderr.write(done);
    else process.stdout.write(done);
    return EXIT_OK;
  },
};

/** 只读 status.json 的渲染：不读 state.json，不联网，不带当前时间。 */
function renderDashboard(doc: Record<string, unknown>): string {
  const build = record(doc.build);
  const generated = text(doc.generated_at);
  const site = text(doc.site);
  const summary = record(doc.summary);

  // 同名技能可以全局与项目站点各有一条，按 (name, site) 去重后再展示。
  const byKey = new Map<string, SkillRow>();
  for (const entry of list(doc.skills)) {
    const skill = record(entry);
    const row: SkillRow = {
      name: text(skill.name) ?? "",
      site: text(skill.site) ?? "global",
      scope: text(skill.scope),
      status: text(skill.status) ?? "missing",
      version: text(skill.version),
      upstream: text(skill.upstream),
      pinned: text(skill.pinned),
      drift_files: list(skill.drift_files).filter((file): file is string => typeof file === "string"),
    };
    const key = `${row.site}|${row.name}`;
    if (!byKey.has(key)) byKey.set(key, row);
  }
  const skills = [...byKey.values()]
    .sort((left, right) => compareKeys(`${left.name}|${left.site}`, `${right.name}|${right.site}`));

  const orphanCount = typeof summary.orphans === "number" ? count(summary.orphans) : list(doc.orphans).length;
  const anomalies: AnomalyRow[] = list(doc.orphans).map((entry) => {
    const row = record(entry);
    return { name: text(row.name) ?? "", site: text(row.site), kind: text(row.kind) ?? "orphan" };
  }).sort((left, right) => compareKeys(`${left.site ?? ""}|${left.kind}|${left.name}`, `${right.site ?? ""}|${right.kind}|${right.name}`));

  const declined = list(doc.declined).map((entry) => {
    const row = record(entry);
    return { name: text(row.name) ?? "", site: text(row.site), reason: text(row.reason) };
  }).sort((left, right) => compareKeys(left.name, right.name));

  const warnings: WarningRow[] = list(doc.warnings).map((entry) => {
    const row = record(entry);
    return {
      code: text(row.code) ?? "",
      site: text(row.site),
      name: text(row.name) ?? "",
      message: text(row.message) ?? "",
    };
  }).sort((left, right) => compareKeys(
    `${left.site ?? ""}|${left.name}|${left.code}`,
    `${right.site ?? ""}|${right.name}|${right.code}`,
  ));

  const counts = LIFECYCLES.map((word) => ({
    word,
    value: count(summary[word]),
  }));

  const groups = LIFECYCLES.map((word) => ({
    word,
    rows: skills.filter((skill) => skill.status === word),
  }));

  const bySite = new Map<string, number>();
  for (const anomaly of anomalies) {
    if (anomaly.kind !== "orphan") continue;
    const key = anomaly.site ?? "global";
    bySite.set(key, (bySite.get(key) ?? 0) + 1);
  }
  const orphanLines = [...bySite.entries()]
    .sort(([left], [right]) => compareKeys(left, right))
    .map(([key, value]) => `${sitePrefix(key)}有 ${value} 个未纳管的技能（orphan）`);

  const named = anomalies.filter((anomaly) => anomaly.kind === "shadowed" || anomaly.kind === "zombie");
  const namedItems = named.map((anomaly) => {
    // 同名技能可以同时出现在全局与项目两个站点：先按 (site, name, code) 三键精确匹配，
    // 只按 name + code 会把别的站点的文案搬到这一行。
    const site = anomaly.site ?? "global";
    const code = anomaly.kind === "zombie" ? "zombie" : "shadowed-copy";
    const candidates = warnings.filter((warning) => warning.code === code && warning.name === anomaly.name);
    // shadowed-copy 的 site 记在遮蔽者（项目）上，与被遮蔽的全局副本天然不同站点：
    // 精确匹配不到时退回同名同码的全部文案（一个名字可能被多个项目遮蔽）。
    const exact = candidates.filter((warning) => warning.site === site);
    const chosen = exact.length > 0 ? exact : candidates;
    const message = chosen.length === 0 ? null : chosen.map((warning) => warning.message).join("；");
    return {
      kind: anomaly.kind,
      name: anomaly.name,
      message: message ?? `${sitePrefix(anomaly.site)}的 ${anomaly.name} 是 ${anomaly.kind}`,
    };
  });
  const otherWarnings = warnings.filter((warning) => (
    warning.code !== "shadowed-copy"
    && warning.code !== "zombie"
  ));

  const parts: string[] = [];
  parts.push("<!DOCTYPE html>");
  parts.push('<html lang="zh-CN">');
  parts.push("<head>");
  parts.push('<meta charset="utf-8">');
  parts.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
  parts.push("<title>技能状态看板</title>");
  parts.push(`<style>${STYLE}</style>`);
  parts.push("</head>");
  parts.push("<body>");
  parts.push("<main>");
  parts.push("<h1>技能状态看板</h1>");
  parts.push(
    `<p class="meta">构建 <code>${esc(text(build.sha) ?? "unknown")}</code> · 构建于 ${esc(text(build.built_at) ?? "unknown")} · 生成于 ${esc(generated ?? "unknown")} · 站点 ${esc(site ?? "global")}</p>`,
  );

  parts.push("<h2>汇总</h2>");
  parts.push('<div class="counts">');
  for (const entry of counts) {
    parts.push(`<div class="count"><b>${entry.value}</b><span>${esc(entry.word)}</span></div>`);
  }
  parts.push(`<div class="count total"><b>${orphanCount}</b><span>orphans</span></div>`);
  parts.push("</div>");

  parts.push("<h2>技能（按生命周期分组）</h2>");
  for (const group of groups) {
    parts.push('<section class="group">');
    parts.push(`<h3>${esc(group.word)} <span class="tag">${group.rows.length}</span></h3>`);
    if (group.rows.length === 0) {
      parts.push('<p class="empty">无</p>');
    } else {
      parts.push("<table>");
      parts.push("<thead><tr><th>name</th><th>site</th><th>scope</th><th>status</th><th>version</th><th>upstream</th><th>pinned</th><th>drift_files</th></tr></thead>");
      parts.push("<tbody>");
      for (const row of group.rows) {
        const drift = row.drift_files.length === 0 ? "—" : row.drift_files.map((file) => esc(file)).join(", ");
        parts.push(
          `<tr><td><code>${esc(row.name)}</code></td><td>${esc(row.site)}</td><td>${esc(row.scope ?? "—")}</td><td>${esc(row.status)}</td><td>${esc(row.version ?? "—")}</td><td>${esc(row.upstream ?? "—")}</td><td>${esc(row.pinned ?? "—")}</td><td>${drift}</td></tr>`,
        );
      }
      parts.push("</tbody>");
      parts.push("</table>");
    }
    parts.push("</section>");
  }

  parts.push("<h2>库存异常</h2>");
  if (anomalies.length === 0) {
    parts.push('<p class="empty">无</p>');
  } else {
    parts.push("<table>");
    parts.push("<thead><tr><th>name</th><th>site</th><th>kind</th></tr></thead>");
    parts.push("<tbody>");
    for (const row of anomalies) {
      parts.push(`<tr><td><code>${esc(row.name)}</code></td><td>${esc(row.site ?? "global")}</td><td><span class="tag">${esc(row.kind)}</span></td></tr>`);
    }
    parts.push("</tbody>");
    parts.push("</table>");
  }

  parts.push("<h2>已声明不管（declined）</h2>");
  if (declined.length === 0) {
    parts.push('<p class="empty">无</p>');
  } else {
    parts.push("<table>");
    parts.push("<thead><tr><th>name</th><th>site</th><th>reason</th></tr></thead>");
    parts.push("<tbody>");
    for (const row of declined) {
      parts.push(`<tr><td><code>${esc(row.name)}</code></td><td>${esc(row.site ?? "global")}</td><td>${esc(row.reason ?? "—")}</td></tr>`);
    }
    parts.push("</tbody>");
    parts.push("</table>");
  }

  parts.push('<section id="warnings">');
  parts.push("<h2>告警</h2>");
  parts.push("<h3>普通 orphan（按站点计数）</h3>");
  if (orphanLines.length === 0) {
    parts.push('<p class="empty">无</p>');
  } else {
    parts.push("<ul>");
    for (const line of orphanLines) parts.push(`<li>${esc(line)}</li>`);
    parts.push("</ul>");
  }
  parts.push("<h3>shadowed / zombie（逐条点名）</h3>");
  if (namedItems.length === 0) {
    parts.push('<p class="empty">无</p>');
  } else {
    parts.push("<ul>");
    for (const item of namedItems) {
      parts.push(`<li><span class="tag">${esc(item.kind)}</span> <code>${esc(item.name)}</code> — ${esc(item.message)}</li>`);
    }
    parts.push("</ul>");
  }
  if (otherWarnings.length > 0) {
    parts.push("<h3>其它告警</h3>");
    parts.push("<ul>");
    for (const warning of otherWarnings) {
      parts.push(`<li><span class="tag">${esc(warning.code)}</span> <code>${esc(warning.name)}</code> — ${esc(warning.message)}</li>`);
    }
    parts.push("</ul>");
  }
  parts.push("</section>");

  parts.push(`<footer>只读 status.json（schema ${esc(doc.schema_version ?? "unknown")}）生成 · 内联样式 · 无外部资源</footer>`);
  parts.push("</main>");
  parts.push("</body>");
  parts.push("</html>");
  return `${parts.join("\n")}\n`;
}
