import { readFileSync } from "node:fs";
import { DEFAULT_NECRO_CONFIG } from "@link-necromancer/core";
import { DEFAULT_EXCLUDE, DEFAULT_INCLUDE } from "@link-necromancer/core/node";
import { describe, expect, it } from "vitest";
import { usage } from "../src/args.js";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

describe("packages/cli/README.md", () => {
  it("documents every command and every flag in the usage text", () => {
    const text = usage();
    const commands = [...text.matchAll(/^\s+necro (\w+)/gm)].map((m) => m[1]!);
    expect(commands).toEqual(["scan", "fix", "check", "baseline", "lock", "help"]);
    for (const c of commands) expect(readme).toContain(`necro ${c}`);
    const flags = [...new Set([...text.matchAll(/--[a-z][a-z-]+/g)].map((m) => m[0]))];
    expect(flags.length).toBeGreaterThan(8);
    for (const f of flags) expect(readme).toContain(`\`${f}`);
  });

  it("documents every config key with its default", () => {
    const flat = Object.entries(DEFAULT_NECRO_CONFIG).filter(([, v]) => typeof v !== "object" || Array.isArray(v));
    const keys = ["$schema", "include", "exclude", ...flat.map(([k]) => k)];
    for (const k of keys) expect(readme).toContain(`\`${k}\``);
    for (const [, v] of flat) {
      if (!Array.isArray(v)) expect(readme).toContain(`\`${JSON.stringify(v)}\``);
    }
    for (const [k, v] of Object.entries(DEFAULT_NECRO_CONFIG)) {
      if (typeof v === "object" && v !== null && !Array.isArray(v)) {
        for (const [sub, value] of Object.entries(v)) {
          expect(readme).toContain(`\`${k}.${sub}\``);
          expect(readme).toContain(`\`${JSON.stringify(value)}\``);
        }
      }
    }
    for (const g of [...DEFAULT_INCLUDE, ...DEFAULT_EXCLUDE]) expect(readme).toContain(g);
  });

  it("documents the exit codes, the baseline workflow and --changed-since", () => {
    for (const code of ["`0`", "`1`", "`2`"]) expect(readme).toContain(code);
    expect(readme).toContain(".necromancer/baseline.json");
    expect(readme).toMatch(/--changed-since/);
  });
});
