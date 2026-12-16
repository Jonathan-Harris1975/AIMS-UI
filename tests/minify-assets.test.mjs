import test from "node:test";
import assert from "node:assert/strict";
import { minifyCss, minifyJavaScript } from "../scripts/minify-assets.mjs";

test("production JavaScript minification preserves module behaviour", async () => {
  const source = `export function count(items) {
    const safeItems = items ?? [];
    return safeItems.reduce((total, item) => total + (item?.count ?? 0), 0);
  }`;
  const output = await minifyJavaScript(source);
  const encoded = Buffer.from(output).toString("base64");
  const module = await import(`data:text/javascript;base64,${encoded}`);

  assert.equal(module.count([{ count: 2 }, {}, null]), 2);
  assert.ok(output.length < source.length);
});

test("production CSS minification removes safe size overhead", () => {
  const source = "/* theme */ .sample { color: rgb(255, 0, 0); margin: 0px; }";
  const output = minifyCss(source);

  assert.doesNotMatch(output, /theme/);
  assert.ok(output.length < source.length);
});
