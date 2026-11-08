import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { LIFECYCLES } from "../src/lib/status.js";
import { CLI_PATH, REPO_ROOT } from "./helpers/world.js";

const SKILL_PATH = join(REPO_ROOT, "public", "skills-registry", "SKILL.md");
const STATUS_CONTRACT = join(REPO_ROOT, "docs", "contracts", "status.md");
const COMMANDS_CONTRACT = join(REPO_ROOT, "docs", "contracts", "commands.md");

/** 表行：首个单元格恰好是一个反引号词，例如 `| \`drifted\` | 含义 | 出口 |`。 */
const TABLE_ROW = /^\|\s*`([a-z][a-z0-9-]+)`\s*\|(.*)\|\s*$/u;
const COMMAND_SPAN = /`(skills [^`]+)`/gu;
const INLINE_CODE = /`([^`]+)`/gu;
const OPTION = /^--[a-z][a-z0-9-]*$/u;
const VERB = /^[a-z][a-z0-9-]*$/u;

/** 读一张表，返回「首列词 → 末列文本」。 */
function rowsOf(path: string): Map<string, string> {
  const rows = new Map<string, string>();
  for (const line of readFileSync(path, "utf8").split(/\r?\n/u)) {
    const match = TABLE_ROW.exec(line);
    if (match === null) continue;
    const state = match[1];
    const tail = match[2];
    if (state === undefined || tail === undefined) continue;
    const cells = tail.split("|").map((cell) => cell.trim());
    rows.set(state, cells[cells.length - 1] ?? "");
  }
  return rows;
}

/** 契约表里登记的动词，顺序即 --help 的顺序。 */
function verbsOfContract(): string[] {
  return readFileSync(COMMANDS_CONTRACT, "utf8")
    .split(/\r?\n/u)
    .map((line) => /^\|\s*`([a-z][a-z0-9-]+)`\s*\|/u.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);
}

function normalize(token: string): string {
  return token.replace(/^\[+/u, "").replace(/[\],.;]+$/u, "");
}

/** 单元格里点名的动词与 --选项。只取名字，取值（<pack> 之类）不参与比较。 */
function actionsIn(cell: string, verbs: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  for (const match of cell.matchAll(INLINE_CODE)) {
    const tokens = (match[1] ?? "").split(/\s+/u).filter((token) => token.length > 0);
    const rest = tokens[0] === "skills" ? tokens.slice(1) : tokens;
    const verb = rest[0];
    if (verb !== undefined && verbs.has(verb)) found.add(verb);
    for (const token of rest) {
      const option = normalize(token);
      if (OPTION.test(option)) found.add(option);
    }
  }
  return [...found].sort();
}

test("SKILL.md 的状态表与 status 契约同源", () => {
  const skill = rowsOf(SKILL_PATH);
  const contract = rowsOf(STATUS_CONTRACT);
  const verbs = new Set(verbsOfContract());
  const expected = [...LIFECYCLES].sort();

  assert.deepEqual([...skill.keys()].sort(), expected, "SKILL.md 的状态集合必须等于 Lifecycle 枚举");
  assert.deepEqual([...contract.keys()].sort(), expected, "status 契约必须覆盖全部状态词");

  for (const state of LIFECYCLES) {
    assert.deepEqual(
      actionsIn(skill.get(state) ?? "", verbs),
      actionsIn(contract.get(state) ?? "", verbs),
      `${state} 的出口在 SKILL.md 与 status 契约里不一致`,
    );
  }
});

test("SKILL.md 点名的命令与选项都真实存在", () => {
  const verbs = new Set(verbsOfContract());
  const help = new Map<string, string>();

  for (const match of readFileSync(SKILL_PATH, "utf8").matchAll(COMMAND_SPAN)) {
    const span = match[1] ?? "";
    const tokens = span.split(/\s+/u);
    const verb = tokens[1] ?? "";
    // `skills <动词>` 这类占位示例没有具体动词，跳过。
    if (!VERB.test(verb)) continue;
    assert.ok(verbs.has(verb), `技能里写了不存在的命令：${span}`);

    let text = help.get(verb);
    if (text === undefined) {
      const result = spawnSync(process.execPath, [CLI_PATH, verb, "--help"], { encoding: "utf8" });
      assert.equal(result.status, 0, `skills ${verb} --help 应退出 0`);
      text = result.stdout;
      help.set(verb, text);
    }

    for (const token of tokens.slice(2)) {
      const option = normalize(token);
      if (!OPTION.test(option)) continue;
      assert.ok(text.includes(option), `${verb} 不接受 ${option}：SKILL.md 里写了 ${span}`);
    }
  }
});
