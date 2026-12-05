import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const cli = fileURLToPath(new URL("../scripts/compact-javascript.mjs", import.meta.url));

async function compactFixture(t, source) {
  const path = await mkdtemp(join(tmpdir(), "aims-ui-js-compact-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const input = join(path, "fixture.mjs");
  await writeFile(input, source);
  const result = spawnSync(process.execPath, ["--expose-internals", cli, input], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return { parsed: await import(pathToFileURL(input).href), output: await readFile(input, "utf8") };
}

test("JavaScript compactor can remove insignificant line breaks without changing template, regexp or bigint values", async (t) => {
  const source = [
    "export const multiply = (a, b) =>",
    "  a",
    "  *",
    "  b;",
    "export const raw = `preserve  whitespace",
    "and line breaks`;",
    "export const expr = /a b/;",
    "export const large = 9007199254740993n;",
    "",
  ].join("\n");
  const { parsed, output } = await compactFixture(t, source);
  assert.match(output, /a\*b/);
  assert.equal(parsed.multiply(4, 5), 20);
  assert.equal(parsed.raw, "preserve  whitespace\nand line breaks");
  assert.equal(parsed.expr.source, "a b");
  assert.equal(parsed.large, 9007199254740993n);
});

test("JavaScript compactor preserves real statement boundaries even if the lexical tokens match", async (t) => {
  const { parsed } = await compactFixture(t, [
    "export function earlyReturn() {",
    "  return",
    "  { value: 42 };",
    "}",
    "export function prefixUpdate() {",
    "  let a = 2;",
    "  let b = 5;",
    "  a",
    "  ++b;",
    "  return [a, b];",
    "}",
    "",
  ].join("\n"));
  assert.equal(parsed.earlyReturn(), undefined);
  assert.deepEqual(parsed.prefixUpdate(), [2, 6]);
});
