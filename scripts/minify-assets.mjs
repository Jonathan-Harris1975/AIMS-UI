import CleanCSS from "clean-css";
import { minify as terserMinify } from "terser";
import { readFile, writeFile } from "node:fs/promises";

export async function minifyJavaScript(source, { hoistFunctions = false } = {}) {
  const result = await terserMinify(source, {
    module: true,
    compress: { passes: 3, hoist_funs: hoistFunctions },
    mangle: true,
    format: { comments: false },
  });
  if (!result.code) throw new Error("Terser produced no JavaScript output.");
  return `${result.code}\n`;
}

export function minifyCss(source) {
  const result = new CleanCSS({ level: 2 }).minify(source);
  if (result.errors.length) {
    throw new Error(`CSS minification failed: ${result.errors.join("; ")}`);
  }
  return `${result.styles}\n`;
}

export async function minifyProductionAssets({ javascriptFiles, cssFiles }) {
  for (const file of javascriptFiles) {
    await writeFile(file, await minifyJavaScript(await readFile(file, "utf8"), {
      // Hoisting local function declarations is semantics-preserving and helps
      // dictionary compression of the large, already-bundled console module.
      hoistFunctions: file.endsWith("/console/app.js"),
    }));
  }
  for (const file of cssFiles) {
    await writeFile(file, minifyCss(await readFile(file, "utf8")));
  }
}

