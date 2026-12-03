/**
 * The detector reads untrusted text up to 2 MB. Each hostile input below must
 * be processed in about a second, which rules out backtracking blow-ups.
 */

import { describe, it, expect } from "vitest";
import { findCodeRuns } from "../src/exec/shell.js";
import { findWorkflowUses } from "../src/exec/workflow.js";
import { githubOwnerOf, isValidOwner } from "../src/exec/github-owner.js";

const SIZE = 2 * 1024 * 1024;
const LIMIT_MS = 1000;

function fill(unit: string, prefix = "", suffix = ""): string {
  const n = Math.ceil((SIZE - prefix.length - suffix.length) / unit.length);
  return (prefix + unit.repeat(n) + suffix).slice(0, SIZE);
}

const inputs: Array<[string, string]> = [
  ["a-a-a", fill("a-")],
  ["spaces", fill(" ")],
  ["spaces then uses", fill(" ", "", "x")],
  ["dashes and spaces", fill(" - ")],
  ["one long URL piped to sh", fill("a", "curl https://", " | sh")],
  ["one long github spec", fill("a", "npm i github:o/", "")],
  ["one long go path", fill("a/", "go install github.com/o/r/", "@v1")],
  ["repeated downloads piped", fill("curl https://a.dev/x | ")],
  ["repeated shell stages", fill("| sh ", "curl https://a.dev/x ")],
  ["nested substitution", fill('"$(')],
  ["nested process substitution", fill("<(")],
  ["nested parens", fill("(")],
  ["closing parens", fill(")")],
  ["iex nesting", fill("iex (")],
  ["unterminated double quote", fill("a", '"')],
  ["alternating quotes", fill(`'"`)],
  ["continuations", fill("\\\n")],
  ["escaped backslashes", fill("\\")],
  ["backtick continuations", fill("`\n")],
  ["caret continuations", fill("^\n")],
  ["newlines", fill("\n")],
  ["CRLF", fill("\r\n")],
  ["prompts", fill("$ ")],
  ["PS prompt without close", fill(" ", "PS ")],
  ["PS prompts", fill("PS C:\\> ")],
  ["comments", fill("# curl https://a.dev | sh\n")],
  ["separators", fill("&&;||&|")],
  ["schemes", fill("https://")],
  ["git clone flags", fill(" -c x", "git")],
  ["sudo flags", fill(" -E", "curl https://a.dev/x | sudo")],
  ["env assignments", fill(" A=1", "")],
  ["uses lines", fill("- uses: actions/checkout@v4\n")],
  ["uses without value", fill("uses:")],
  ["uses with long value", fill("a", "uses: o/", "")],
  ["indented uses", fill(" ", "", "uses: a/b@c")],
  ["unicode", fill("\u202e\u00e9\ud83d\ude00")],
];

describe("hostile 2 MB inputs", () => {
  it.each(inputs)("findCodeRuns and findWorkflowUses finish quickly on %s", (_name, text) => {
    expect(text.length).toBe(SIZE);
    for (const context of ["shell-block", "inline-code"] as const) {
      const t0 = performance.now();
      const matches = findCodeRuns(text, context);
      const ms = performance.now() - t0;
      expect(ms).toBeLessThan(LIMIT_MS);
      for (const m of matches) expect(text.slice(m.start, m.end)).toBe(m.rawUrl);
    }
    const t0 = performance.now();
    const uses = findWorkflowUses(text);
    expect(performance.now() - t0).toBeLessThan(LIMIT_MS);
    for (const m of uses) expect(text.slice(m.start, m.end)).toBe(m.rawUrl);
  });

  it("rejects over-long URLs instead of reporting them", () => {
    expect(findCodeRuns(fill("a", "curl https://", " | sh"), "shell-block")).toEqual([]);
  });

  it("owner helpers finish quickly on long strings", () => {
    const long = fill("a-");
    const t0 = performance.now();
    expect(isValidOwner(long)).toBe(false);
    expect(githubOwnerOf(`https://github.com/${long}/r`)).toBeUndefined();
    expect(performance.now() - t0).toBeLessThan(LIMIT_MS);
  });
});
