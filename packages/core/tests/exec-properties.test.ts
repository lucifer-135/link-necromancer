/**
 * Property 8 (detector offsets): for any generated command with line
 * continuations, every match satisfies `text.slice(start, end) === rawUrl`.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { findCodeRuns } from "../src/exec/shell.js";
import { findWorkflowUses } from "../src/exec/workflow.js";
import { GITHUB_ROUTE_NAMES } from "../src/exec/github-owner.js";
import type { ExecutionKind } from "../src/exec/types.js";

const label = fc.stringMatching(/^[a-z0-9]{1,10}$/);
const pathPart = fc.stringMatching(/^[A-Za-z0-9._~-]{1,12}$/);

const httpUrl = fc
  .tuple(
    fc.constantFrom("http", "https", "HTTPS"),
    fc.array(label, { minLength: 1, maxLength: 3 }),
    fc.constantFrom("com", "dev", "io"),
    fc.array(pathPart, { maxLength: 4 }),
    fc.option(fc.stringMatching(/^[a-z]{1,5}=[a-z0-9]{1,5}$/), { nil: undefined }),
  )
  .map(([scheme, labels, tld, path, query]) => {
    const tail = path.length > 0 ? `/${path.join("/")}` : "";
    return `${scheme}://${labels.join(".")}.${tld}${tail}${query === undefined ? "" : `?${query}`}`;
  });

const owner = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/).filter((o) => !GITHUB_ROUTE_NAMES.has(o));
const repo = fc.stringMatching(/^[a-z][a-z0-9_.-]{0,10}$/).filter((r) => r !== "." && r !== "..");

interface Generated {
  words: string[];
  rawUrl: string;
  execution: ExecutionKind;
}

const command: fc.Arbitrary<Generated> = fc.oneof(
  fc.tuple(httpUrl, fc.constantFrom("curl -fsSL", "wget -qO-", "iwr -useb", "irm"), fc.constantFrom("sh", "bash", "sudo bash", "iex", "python3 -")).map(
    ([u, dl, sh]) => ({ words: [...dl.split(" "), u, "|", ...sh.split(" ")], rawUrl: u, execution: "pipe-to-shell" as const }),
  ),
  fc.tuple(httpUrl, fc.constantFrom(`"`, `'`)).map(([u, q]) => ({
    words: ["curl", "-sL", `${q}${u}${q}`, "|", "zsh"],
    rawUrl: u,
    execution: "pipe-to-shell" as const,
  })),
  httpUrl.map((u) => ({ words: ["git", "clone", "--depth", "1", u], rawUrl: u, execution: "git-clone" as const })),
  httpUrl.map((u) => ({ words: ["git", "submodule", "add", u, "vendor/x"], rawUrl: u, execution: "git-clone" as const })),
  fc.tuple(httpUrl, fc.constantFrom("npm install", "pnpm add", "yarn add", "bun i", "pip install", "pipx install", "uv pip install")).map(
    ([u, pm]) => ({ words: [...pm.split(" "), u], rawUrl: u, execution: "package-install" as const }),
  ),
  fc.tuple(owner, repo).map(([o, r]) => ({
    words: ["npm", "i", `github:${o}/${r}`],
    rawUrl: `github:${o}/${r}`,
    execution: "package-install" as const,
  })),
  fc.tuple(owner, repo, fc.constantFrom("", "/cmd/x", "/v2")).map(([o, r, p]) => ({
    words: ["go", "install", `github.com/${o}/${r}${p}@latest`],
    rawUrl: `github.com/${o}/${r}${p}@latest`,
    execution: "package-install" as const,
  })),
  httpUrl.map((u) => ({ words: ["cargo", "install", "--git", u], rawUrl: u, execution: "package-install" as const })),
);

const gap = fc.constantFrom(" ", "  ", "\t", " \\\n  ", " \\\r\n ", " `\n  ", " ^\n ");

/** Join words with generated gaps; return the text. */
function assemble(words: string[], gaps: string[]): string {
  let text = words[0] ?? "";
  for (let i = 1; i < words.length; i++) text += (gaps[(i - 1) % gaps.length] ?? " ") + words[i];
  return text;
}

const block = fc.tuple(
  fc.array(fc.tuple(command, fc.array(gap, { minLength: 1, maxLength: 6 })), { minLength: 1, maxLength: 4 }),
  fc.constantFrom("\n", "\r\n", " && ", "; ", " || "),
  fc.constantFrom("", "$ ", "  ", "PS C:\\> "),
);

describe("property 8: detector offsets", () => {
  it("every match slices to its rawUrl, and generated commands are found", () => {
    fc.assert(
      fc.property(block, ([cmds, sep, prompt]) => {
        const lines = cmds.map(([c, gaps]) => assemble(c.words, gaps));
        const text = prompt + lines.join(sep);
        for (const context of ["shell-block", "inline-code"] as const) {
          const matches = findCodeRuns(text, context);
          for (const m of matches) expect(text.slice(m.start, m.end)).toBe(m.rawUrl);
          if (context === "shell-block") {
            const found = matches.map((m) => `${m.execution} ${m.rawUrl}`);
            for (const [c] of cmds) expect(found).toContain(`${c.execution} ${c.rawUrl}`);
          }
        }
      }),
      { numRuns: 400 },
    );
  });

  it("holds for arbitrary text", () => {
    const noisy = fc.array(
      fc.oneof(
        fc.string({ maxLength: 20 }),
        fc.constantFrom("curl ", "| sh", "https://a.dev/x", '"$(', ")", "<(", "\\\n", "`\n", "^\n", "git clone ", "iex (", "github:o/r", "'", '"', "#", "\n"),
      ),
      { maxLength: 30 },
    );
    fc.assert(
      fc.property(noisy, (parts) => {
        const text = parts.join("");
        for (const context of ["shell-block", "inline-code"] as const) {
          for (const m of findCodeRuns(text, context)) expect(text.slice(m.start, m.end)).toBe(m.rawUrl);
        }
        for (const m of findWorkflowUses(text)) expect(text.slice(m.start, m.end)).toBe(m.rawUrl);
      }),
      { numRuns: 500 },
    );
  });

  it("workflow matches slice to their rawUrl", () => {
    const line = fc.tuple(
      fc.constantFrom("", "  ", "      - ", "    -   "),
      fc.constantFrom("", "'", '"'),
      owner,
      repo,
      fc.constantFrom("", "/path/to", "/.github/workflows/ci.yml"),
      fc.stringMatching(/^[a-z0-9.]{1,8}$/),
      fc.constantFrom("", " # note", "   "),
    );
    fc.assert(
      fc.property(fc.array(line, { minLength: 1, maxLength: 5 }), fc.constantFrom("\n", "\r\n"), (lines, eol) => {
        const text = lines.map(([ind, q, o, r, p, ref, tail]) => `${ind}uses: ${q}${o}/${r}${p}@${ref}${q}${tail}`).join(eol);
        const matches = findWorkflowUses(text);
        expect(matches).toHaveLength(lines.length);
        matches.forEach((m, i) => {
          const [, , o, r] = lines[i] ?? [];
          expect(text.slice(m.start, m.end)).toBe(m.rawUrl);
          expect(m.url).toBe(`https://github.com/${o}/${r}`);
        });
      }),
      { numRuns: 300 },
    );
  });
});
