/**
 * Tests for src/node/config-file.ts: the JSON-only necromancer.config.json parser.
 */

import { promises as fsp } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_NECRO_CONFIG, NecroError } from "../src/config.js";
import { matchesAny } from "../src/node/glob.js";
import {
  CONFIG_FILE_NAME,
  DEFAULT_EXCLUDE,
  DEFAULT_INCLUDE,
  MAX_CONFIG_BYTES,
  parseConfigText,
} from "../src/node/index.js";

const here = dirname(fileURLToPath(import.meta.url));

function invalid(text: string): NecroError {
  try {
    parseConfigText(text, "necromancer.config.json");
  } catch (err) {
    if (err instanceof NecroError) return err;
    throw err;
  }
  throw new Error("expected parseConfigText to throw");
}

describe("parseConfigText defaults", () => {
  it("gives an empty object every default, including include and exclude", () => {
    const { config, warnings } = parseConfigText("{}", CONFIG_FILE_NAME);
    expect(warnings).toEqual([]);
    expect(DEFAULT_INCLUDE).toEqual(["**/*.{md,mdx,html,htm}", "**/package.json", ".github/workflows/*.{yml,yaml}"]);
    expect(DEFAULT_EXCLUDE).toEqual(["**/node_modules/**", "**/.git/**", ".necromancer/**"]);
    expect(config).toEqual({ ...DEFAULT_NECRO_CONFIG, include: [...DEFAULT_INCLUDE], exclude: [...DEFAULT_EXCLUDE] });
  });

  it("selects workflow files by default, so uses: lines are read", () => {
    expect(matchesAny(".github/workflows/ci.yml", DEFAULT_INCLUDE)).toBe(true);
    expect(matchesAny(".github/workflows/release.yaml", DEFAULT_INCLUDE)).toBe(true);
    expect(matchesAny("config/settings.yml", DEFAULT_INCLUDE)).toBe(false);
  });

  it("merges nested values onto defaults", () => {
    const { config } = parseConfigText(
      JSON.stringify({ seance: { driftThreshold: 0.7 }, include: ["docs/**/*.md"], failOn: "ghost" }),
      "x",
    );
    expect(config.seance).toEqual({ ...DEFAULT_NECRO_CONFIG.seance, driftThreshold: 0.7 });
    expect(config.include).toEqual(["docs/**/*.md"]);
    expect(config.exclude).toEqual([...DEFAULT_EXCLUDE]);
    expect(config.failOn).toBe("ghost");
  });

  it("accepts the repository's own config file", async () => {
    const text = await fsp.readFile(join(here, "..", "..", "..", CONFIG_FILE_NAME), "utf8");
    const { warnings } = parseConfigText(text, CONFIG_FILE_NAME);
    expect(warnings).toEqual([]);
  });

  it("accepts a UTF-8 byte order mark", () => {
    expect(parseConfigText("\uFEFF{}", "x").warnings).toEqual([]);
  });
});

describe("parseConfigText warnings", () => {
  it("ignores $schema and warns about unknown keys, nested ones included", () => {
    const { warnings, config } = parseConfigText(
      JSON.stringify({ $schema: "./s.json", colour: "red", seance: { enabled: false, foo: 1 } }),
      "cfg.json",
    );
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("colour");
    expect(warnings[1]).toContain("seance.foo");
    expect(config.seance.enabled).toBe(false);
    expect(config).not.toHaveProperty("colour");
    expect(config).not.toHaveProperty("$schema");
  });
});

describe("parseConfigText errors", () => {
  it.each<[string, unknown]>([
    ["include", { include: "**/*.md" }],
    ["include", { include: [1] }],
    ["include", { include: [""] }],
    ["exclude", { exclude: [null] }],
    ["failOn", { failOn: "wanderers" }],
    ["failOn", { failOn: "alive" }],
    ["failOn", { failOn: 1 }],
    ["seance.driftThreshold", { seance: { driftThreshold: "0.6" } }],
    ["seance.driftThreshold", { seance: { driftThreshold: 1.5 } }],
    ["seance.maxLinks", { seance: { maxLinks: 0 } }],
    ["seance.maxLinks", { seance: { maxLinks: 2.5 } }],
    ["seance.enabled", { seance: { enabled: "yes" } }],
    ["seance", { seance: [] }],
    ["fix.minConfidence", { fix: { minConfidence: -0.1 } }],
    ["fix.pinDrift", { fix: { pinDrift: 1 } }],
    ["fix.style", { fix: { style: "rewrite" } }],
    ["failOnMinConfidence", { failOnMinConfidence: Number.NaN }],
    ["format", { format: "pretty" }],
    ["concurrency.global", { concurrency: { global: 0 } }],
    ["concurrency.perHost", { concurrency: { perHost: "2" } }],
    ["timeoutMs", { timeoutMs: 999 }],
    ["timeoutMs", { timeoutMs: 30_001 }],
    ["ignoreUrls", { ignoreUrls: "x" }],
    ["ignoreUrls", { ignoreUrls: ["a\u0007b"] }],
    ["ignoreUrls", { ignoreUrls: ["a".repeat(501)] }],
    ["ignoreUrls", { ignoreUrls: Array.from({ length: 201 }, () => "x") }],
  ])("throws INVALID_CONFIG naming %s", (key, value) => {
    const err = invalid(JSON.stringify(value));
    expect(err.code).toBe("INVALID_CONFIG");
    expect(err.message).toContain(key);
  });

  it("throws INVALID_CONFIG for invalid JSON, a non-object root and oversized text", () => {
    expect(invalid("{ nope").code).toBe("INVALID_CONFIG");
    expect(invalid("[]").code).toBe("INVALID_CONFIG");
    expect(invalid("null").code).toBe("INVALID_CONFIG");
    expect(invalid(" ".repeat(MAX_CONFIG_BYTES + 1) + "{}").code).toBe("INVALID_CONFIG");
  });

  it.each(['{"__proto__": {"polluted": true}}', '{"seance": {"__proto__": {"polluted": true}}}', '{"constructor": 1}'])(
    "rejects prototype keys without polluting objects: %s",
    (text) => {
      expect(invalid(text).code).toBe("INVALID_CONFIG");
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    },
  );

  it("names the source file in error messages", () => {
    expect(invalid('{"timeoutMs": 1}').message).toContain("necromancer.config.json");
  });
});

describe("config-file module never loads code", () => {
  it("contains no dynamic import, require or eval", async () => {
    const source = await fsp.readFile(join(here, "..", "src", "node", "config-file.ts"), "utf8");
    expect(source).not.toMatch(/\bimport\s*\(/);
    expect(source).not.toMatch(/\brequire\s*\(/);
    expect(source).not.toMatch(/\bcreateRequire\b/);
    expect(source).not.toMatch(/\beval\s*\(|new\s+Function\b/);
  });
});
