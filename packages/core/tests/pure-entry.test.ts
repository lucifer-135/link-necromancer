/**
 * The ./pure subpath must run in a browser: walk every runtime import
 * reachable from src/pure.ts (type-only imports are erased by the compiler)
 * and fail on any Node built-in or any use of Buffer or process.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import * as pure from "../src/pure.js";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const NODE_BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));

/** JavaScript the compiler emits for a module, without comments. */
function emitted(file: string): string {
  const source = readFileSync(file, "utf8");
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, removeComments: true },
    fileName: file,
  }).outputText;
}

/** Module specifiers of every runtime import and re-export in `js`. */
function specifiers(js: string): string[] {
  const out: string[] = [];
  const sf = ts.createSourceFile("x.js", js, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      out.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const arg = node.arguments[0];
      out.push(arg && ts.isStringLiteral(arg) ? arg.text : "<dynamic>");
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Identifiers in `js` that name Node-only globals. */
function nodeGlobals(js: string): string[] {
  const found = new Set<string>();
  const sf = ts.createSourceFile("x.js", js, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && (node.text === "Buffer" || node.text === "process" || node.text === "require")) {
      found.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return [...found];
}

function walk(entry: string): { files: string[]; problems: string[] } {
  const seen = new Set<string>();
  const problems: string[] = [];
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const js = emitted(file);
    const rel = relative(SRC, file).replace(/\\/g, "/");
    for (const g of nodeGlobals(js)) problems.push(`${rel} uses ${g}`);
    for (const spec of specifiers(js)) {
      if (spec.startsWith(".")) {
        queue.push(resolve(dirname(file), spec.replace(/\.js$/, ".ts")));
      } else if (NODE_BUILTINS.has(spec) || spec.startsWith("node:")) {
        problems.push(`${rel} imports ${spec}`);
      } else if (spec === "<dynamic>") {
        problems.push(`${rel} has a dynamic import`);
      }
    }
  }
  return { files: [...seen], problems };
}

describe("@link-necromancer/core/pure", () => {
  it("reaches no Node built-in, Buffer or process", () => {
    const { files, problems } = walk(join(SRC, "pure.ts"));
    expect(files.length).toBeGreaterThan(5);
    expect(problems).toEqual([]);
  });

  it("the walker catches a Node import and Buffer use", () => {
    const { problems } = walk(join(SRC, "normalize", "index.ts"));
    expect(problems).toEqual([]);
    const node = walk(join(SRC, "check", "ssrf.ts")).problems;
    expect(node.some((p) => p.includes("node:net"))).toBe(true);
    const buffer = walk(join(SRC, "patch", "index.ts")).problems;
    expect(buffer.some((p) => p.includes("uses Buffer"))).toBe(true);
  });

  it("exports what the browser needs", () => {
    for (const name of [
      "VERDICT_PRECEDENCE",
      "compareVerdicts",
      "resolveConfig",
      "applySeance",
      "NO_HISTORY_SENTENCE",
      "parseLock",
      "serializeLock",
      "estimateJaccard",
      "compileWildcard",
      "formatReport",
      "formatJson",
      "formatSarif",
      "formatMarkdown",
      "formatPatch",
      "shouldFail",
      "isScannableFile",
      "isReservedName",
    ]) {
      expect(pure).toHaveProperty(name);
    }
    expect(pure.NO_HISTORY_SENTENCE).toBe("No record that this page ever existed.");
  });

  it("the SARIF fingerprint is the baseline fingerprint", async () => {
    const { fingerprint } = await import("../src/node/baseline.js");
    const { sha256Hex } = await import("../src/sha256.js");
    const cases: Array<[string, string]> = [
      ["", ""],
      ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
      ["docs/ü 🎃.md\0https://acme.dev/x\0http-404", ""],
      ["x".repeat(55), ""],
      ["x".repeat(56), ""],
      ["x".repeat(64), ""],
      ["y".repeat(1000), ""],
    ];
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    for (const [text, known] of cases) {
      const node = (await import("node:crypto")).createHash("sha256").update(text, "utf8").digest("hex");
      expect(sha256Hex(text)).toBe(node);
      if (known !== "") expect(node).toBe(known);
    }
    expect(fingerprint("a.md", "https://acme.dev/", "http-404")).toBe(sha256Hex("a.md\0https://acme.dev/\0http-404"));
  });
});
