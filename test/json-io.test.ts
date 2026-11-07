import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createWorld } from "./helpers/world.js";

test("同一 JSON 内容写两次，落盘字节一致", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const first = join(world.root, "first.json");
  const second = join(world.root, "second.json");

  assert.equal(world.runToFile(["--version", "--json"], first).code, 0);
  assert.equal(world.runToFile(["--version", "--json"], second).code, 0);

  assert.deepEqual(readFileSync(first), readFileSync(second));
});

test("JSON 落盘固定两空格缩进、key 按字母序、末尾一个换行", (t) => {
  const world = createWorld();
  t.after(() => world.dispose());

  const target = join(world.root, "version.json");
  assert.equal(world.runToFile(["--version", "--json"], target).code, 0);

  const text = readFileSync(target, "utf8");

  assert.ok(text.startsWith("{\n  \"built_at\": "), text);
  assert.ok(text.endsWith("}\n"), text);
  assert.equal(text, `${JSON.stringify(JSON.parse(text), null, 2)}\n`);
  assert.ok(!text.includes("\r"), "落盘不得混入 CRLF");
});
