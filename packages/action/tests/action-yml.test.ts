import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// No YAML parser is approved, so these checks match the file line by line.
const text = readFileSync(new URL("../action.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const lines = text.split("\n");

/** Returns the lines of the top-level block `name:` (indented children only). */
function topBlock(name: string): string[] {
  const start = lines.findIndex((line) => line === `${name}:`);
  expect(start, `top-level "${name}:" block`).toBeGreaterThanOrEqual(0);
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line !== "" && !line.startsWith(" ") && !line.startsWith("#")) break;
    body.push(line);
  }
  return body;
}

/** Returns the lines under a two-space-indented key inside a block. */
function entry(block: string[], key: string): string[] {
  const start = block.findIndex((line) => line === `  ${key}:`);
  expect(start, `entry "${key}"`).toBeGreaterThanOrEqual(0);
  const body: string[] = [];
  for (const line of block.slice(start + 1)) {
    if (/^ {2}\S/.test(line)) break;
    body.push(line);
  }
  return body;
}

function field(body: string[], key: string): string | undefined {
  const prefix = `    ${key}: `;
  const line = body.find((l) => l.startsWith(prefix));
  return line === undefined ? undefined : line.slice(prefix.length).trim();
}

describe("action.yml", () => {
  const inputs = topBlock("inputs");
  const outputs = topBlock("outputs");
  const runs = topBlock("runs");

  it("declares exactly the R9.5 inputs plus lock-check", () => {
    const names = inputs.filter((l) => /^ {2}\S/.test(l)).map((l) => l.trim().replace(/:$/, ""));
    expect(names.sort()).toEqual(["config", "fail-on", "lock-check", "mode", "sarif-file", "token"]);
  });

  it("defaults lock-check to false", () => {
    const lockCheck = entry(inputs, "lock-check");
    expect(field(lockCheck, "required")).toBe("false");
    expect(field(lockCheck, "default")).toBe('"false"');
  });

  it("makes mode required with no default", () => {
    const mode = entry(inputs, "mode");
    expect(field(mode, "required")).toBe("true");
    expect(field(mode, "default")).toBeUndefined();
    expect(field(mode, "description")).toMatch(/pr/);
    expect(field(mode, "description")).toMatch(/patrol/);
  });

  it("gives token, config and sarif-file their defaults", () => {
    expect(field(entry(inputs, "token"), "default")).toBe("${{ github.token }}");
    expect(field(entry(inputs, "config"), "default")).toBe("necromancer.config.json");
    expect(field(entry(inputs, "sarif-file"), "default")).toBe("necromancer.sarif");
  });

  it("leaves fail-on optional so the base-commit config applies", () => {
    const failOn = entry(inputs, "fail-on");
    expect(field(failOn, "required")).toBe("false");
    expect(field(failOn, "default")).toBeUndefined();
    for (const value of ["vampire", "ghost", "zombie", "none"]) {
      expect(field(failOn, "description")).toContain(value);
    }
  });

  it("declares exactly the R9.6 outputs", () => {
    const names = outputs.filter((l) => /^ {2}\S/.test(l)).map((l) => l.trim().replace(/:$/, ""));
    expect(names.sort()).toEqual(["failed", "findings", "resurrection-pr", "sarif-file"]);
    for (const name of names) {
      expect(field(entry(outputs, name), "description")).toBeTruthy();
    }
  });

  it("runs on node24 from the committed bundle", () => {
    expect(runs).toContain("  using: node24");
    expect(runs).toContain("  main: dist/index.mjs");
  });
});
