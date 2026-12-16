import { readFile, writeFile } from "node:fs/promises";

// Self-contained production minifiers.
//
// This repository's build scripts deliberately avoid network-fetched build
// dependencies (see scripts/compact-javascript.mjs), so these minifiers use
// only Node.js built-ins. They strip comments and collapse insignificant
// whitespace. The heavier token-preserving compaction already runs in
// scripts/build.mjs via scripts/compact-javascript.mjs and
// scripts/compact-css.mjs, so this pass is a safe additional size reduction
// that works without an installed node_modules.

function stripComments(source) {
  let output = "";
  let inString = null;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1] || "";

    if (inLineComment) {
      if (char === "\n" || char === "\r") {
        inLineComment = false;
        output += char;
      }
      continue;
    }

    if (inBlockComment) {
      if (char === "*" && next === "/") {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }

    if (inString) {
      output += char;
      if (char === "\\") {
        output += source[index + 1] || "";
        index += 1;
      } else if (char === inString) {
        inString = null;
      }
      continue;
    }

    if (char === '"' || char === "'" || char === "`") {
      inString = char;
      output += char;
      continue;
    }

    if (char === "/" && next === "/") {
      inLineComment = true;
      index += 1;
      continue;
    }

    if (char === "/" && next === "*") {
      inBlockComment = true;
      index += 1;
      continue;
    }

    output += char;
  }

  return output;
}

export function minifyCss(source) {
  let output = stripComments(source);
  output = output.replace(/\s+/g, " ");
  output = output.replace(/\s*([{}:;,>])\s*/g, "$1");
  output = output.replace(/;+\s*}/g, "}");
  return `${output.trim()}\n`;
}

export async function minifyJavaScript(source) {
  let output = stripComments(source);
  output = output.replace(/\s+/g, " ");
  return `${output.trim()}\n`;
}

export async function minifyProductionAssets({ javascriptFiles, cssFiles }) {
  for (const file of javascriptFiles) {
    await writeFile(file, await minifyJavaScript(await readFile(file, "utf8")));
  }
  for (const file of cssFiles) {
    await writeFile(file, minifyCss(await readFile(file, "utf8")));
  }
}
