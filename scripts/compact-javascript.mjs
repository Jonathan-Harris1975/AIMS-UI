import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { gzipSync } from "node:zlib";

// The repository pins the Node.js toolchain in package.json and CI. Node ships
// Acorn for its own parser/tooling; --expose-internals makes that parser
// available here without adding a network-fetched build dependency.
const require = createRequire(import.meta.url);
const acorn = require("internal/deps/acorn/acorn/dist/acorn");
const parseOptions = { ecmaVersion: "latest", sourceType: "module", allowHashBang: true };
const safeNewlineAfter = new Set(["{", "(", "[", ",", ";", ":"]);
const safeNewlineBefore = new Set(["}", ")", "]", ",", ";"]);
const wordCharacter = /[A-Za-z0-9_$]/u;

function tokens(source) {
  return [...acorn.tokenizer(source, parseOptions)].filter((token) => token.type.label !== "eof");
}

function separator(previousText, nextText, between, preserveLineBreak) {
  if (!between) return "";
  if (preserveLineBreak && /[\r\n\u2028\u2029]/u.test(between)) {
    if (safeNewlineAfter.has(previousText) || safeNewlineBefore.has(nextText)) return "";
    return "\n";
  }

  const previousCharacter = previousText.at(-1) || "";
  const nextCharacter = nextText[0] || "";
  if (wordCharacter.test(previousCharacter) && wordCharacter.test(nextCharacter)) return " ";
  if (previousCharacter === "+" && nextCharacter === "+") return " ";
  if (previousCharacter === "-" && nextCharacter === "-") return " ";
  if (previousCharacter === "/" && ["/", "*"].includes(nextCharacter)) return " ";
  return "";
}

function emit(source, before, preserveLineBreak) {
  let compacted = "";
  let previous = null;
  let previousEnd = 0;

  for (const token of before) {
    const text = source.slice(token.start, token.end);
    if (previous) {
      const previousText = source.slice(previous.start, previous.end);
      compacted += separator(previousText, text, source.slice(previousEnd, token.start), preserveLineBreak(previousEnd));
    }
    compacted += text;
    previous = token;
    previousEnd = token.end;
  }
  return compacted + "\n";
}

function tokenStreamUnchanged(before, compacted) {
  // Re-parse and compare the lexical stream. This catches accidental changes to
  // strings, templates, regexes or token boundaries before a build can ship.
  const after = tokens(compacted);
  return before.length === after.length && before.every((token, index) =>
    token.type.label === after[index].type.label && isDeepStrictEqual(token.value, after[index].value));
}

function parseStructure(source, onInsertedSemicolon) {
  // Ignore byte offsets, not syntax fields or literal values. This deliberately
  // detects ASI, return/yield line breaks and parse changes even when tokens match.
  return JSON.stringify(acorn.parse(source, { ...parseOptions, onInsertedSemicolon }), (key, value) =>
    key === "start" || key === "end" ? undefined : typeof value === "bigint" ? String(value) : value);
}

export function compactJavaScript(source) {
  const before = tokens(source);
  const insertedSemicolons = new Set();
  const original = parseStructure(source, (offset) => insertedSemicolons.add(offset));
  const candidates = new Set([
    emit(source, before, () => true),
    emit(source, before, (offset) => insertedSemicolons.has(offset)),
    emit(source, before, () => false),
  ]);
  let best;
  let bestGzipBytes = Infinity;
  for (const candidate of candidates) {
    try {
      if (parseStructure(candidate) !== original || !tokenStreamUnchanged(before, candidate)) continue;
      const gzipBytes = gzipSync(candidate, { level: 9 }).byteLength;
      if (best === undefined || gzipBytes < bestGzipBytes || (gzipBytes === bestGzipBytes && candidate.length < best.length)) {
        best = candidate;
        bestGzipBytes = gzipBytes;
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  if (best === undefined) throw new Error("JavaScript compaction changed token stream or syntax.");
  return best;
}

if (process.argv.length < 3) throw new Error("Provide at least one JavaScript file to compact.");
for (const file of process.argv.slice(2)) {
  const source = await readFile(file, "utf8");
  await writeFile(file, compactJavaScript(source));
}
