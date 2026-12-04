import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const actionYml = readFileSync(new URL("../action.yml", import.meta.url), "utf8");

/** Fenced ```yaml blocks of the README. */
function yamlBlocks(md: string): string[] {
  return [...md.matchAll(/^```ya?ml\r?\n([\s\S]*?)^```/gm)].map((m) => m[1]!);
}

/** Each `run:` value with its indented continuation lines. */
function runBlocks(yaml: string): string[] {
  const lines = yaml.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:- )?run:(.*)$/.exec(lines[i]!);
    if (!m) continue;
    const indent = m[1]!.length;
    const body = [m[2]!];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]!;
      if (next.trim() !== "" && next.length - next.trimStart().length <= indent) break;
      body.push(next);
    }
    out.push(body.join("\n"));
  }
  return out;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * Lines whose plain scalar value would stop YAML from parsing: a `key: value`
 * or `- key: value` line whose value does not start with a quote, `|`, `>`,
 * `[` or `{`, and that contains `: ` or ` #`. Lines inside a block scalar
 * (`key: |` or `key: >`) are not checked.
 */
function plainScalarViolations(yaml: string): string[] {
  const out: string[] = [];
  let blockColumn: number | undefined;
  for (const line of yaml.split(/\r?\n/)) {
    if (blockColumn !== undefined) {
      if (line.trim() === "" || indentOf(line) > blockColumn) continue;
      blockColumn = undefined;
    }
    const m = /^(\s*)(- )?([A-Za-z0-9_.-]+):(?:[ \t]+(.*))?$/.exec(line);
    if (!m) continue;
    const value = (m[4] ?? "").trimEnd();
    if (value === "") continue;
    if (/^[|>]/.test(value)) {
      blockColumn = m[1]!.length + (m[2]?.length ?? 0);
      continue;
    }
    if (/^["'[{]/.test(value)) continue;
    if (value.includes(": ") || value.includes(" #")) out.push(line.trim());
  }
  return out;
}

/** Names declared directly under a top-level `inputs:` or `outputs:` key. */
function declared(section: "inputs" | "outputs"): string[] {
  const lines = actionYml.split(/\r?\n/);
  const start = lines.indexOf(`${section}:`);
  const names: string[] = [];
  for (let i = start + 1; i < lines.length && /^\s/.test(lines[i]!); i++) {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(lines[i]!);
    if (m) names.push(m[1]!);
  }
  return names;
}

describe("packages/action/README.md", () => {
  const blocks = yamlBlocks(readme);

  it("has example workflows", () => {
    expect(blocks.length).toBeGreaterThanOrEqual(2);
  });

  it("never puts ${{ }} inside a run: block of an example", () => {
    const runs = blocks.flatMap(runBlocks);
    expect(runs.length).toBeGreaterThan(0);
    for (const r of runs) expect(r).not.toContain("${{");
  });

  it("never triggers an example workflow on pull_request_target", () => {
    for (const b of blocks) expect(b).not.toContain("pull_request_target");
  });

  it("the plain scalar check flags an unquoted colon and skips block scalars and quoted values", () => {
    const sample = ["- name: Report", '  run: echo "a: b"', "  other: |", '    echo "x: y"', '  ok: "a: b"'].join("\n");
    expect(plainScalarViolations(sample)).toEqual(['run: echo "a: b"']);
  });

  it("keeps every plain scalar value free of ': ' and ' #', so GitHub can parse each example", () => {
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks.flatMap(plainScalarViolations)).toEqual([]);
  });

  it("has a pull_request example with fetch-depth 2 and a schedule/workflow_dispatch example with fetch-depth 0, both uploading SARIF", () => {
    const pr = blocks.find((b) => /^\s+pull_request:/m.test(b) && /mode: pr\b/.test(b));
    const patrol = blocks.find((b) => /^\s+schedule:/m.test(b) && /^\s+workflow_dispatch:/m.test(b) && /mode: patrol\b/.test(b));
    expect(pr).toBeDefined();
    expect(patrol).toBeDefined();
    expect(pr).toMatch(/fetch-depth: 2\b/);
    expect(patrol).toMatch(/fetch-depth: 0\b/);
    for (const b of [pr!, patrol!]) {
      expect(b).toContain("github/codeql-action/upload-sarif");
      expect(b).toContain("/packages/action@v1");
    }
    expect(patrol).toContain("secrets.NECROMANCER_TOKEN");
  });

  it("documents every input and output in action.yml", () => {
    const inputs = declared("inputs");
    const outputs = declared("outputs");
    expect(inputs).toEqual(expect.arrayContaining(["mode", "token", "config", "fail-on", "sarif-file", "lock-check"]));
    expect(outputs).toEqual(["sarif-file", "findings", "failed", "resurrection-pr"]);
    for (const name of [...inputs, ...outputs]) expect(readme).toContain(`\`${name}\``);
  });

  it("documents the permissions, the token limitation and the repository setting", () => {
    for (const p of ["contents: write", "pull-requests: write", "security-events: write"]) expect(readme).toContain(p);
    expect(readme).toContain("NECROMANCER_TOKEN");
    expect(readme).toContain("Allow GitHub Actions to create and approve pull requests");
    expect(readme).toMatch(/fine-grained personal access token/);
    expect(readme).toContain("CODEOWNERS");
  });

  it("documents the exit codes", () => {
    for (const code of ["`0`", "`1`", "`2`"]) expect(readme).toContain(code);
  });
});
