/**
 * Tests for validateConfig and the include/exclude fields in src/config.ts.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  CONFIG_LIMITS,
  DEFAULT_NECRO_CONFIG,
  NecroError,
  resolveConfig,
  validateConfig,
} from "../src/config.js";

function invalid(value: unknown): NecroError {
  try {
    validateConfig(value);
  } catch (err) {
    expect(err).toBeInstanceOf(NecroError);
    const e = err as NecroError;
    expect(e.code).toBe("INVALID_CONFIG");
    return e;
  }
  throw new Error("validateConfig did not throw");
}

describe("validateConfig: accepted input", () => {
  it("accepts an empty object", () => {
    expect(validateConfig({})).toEqual({});
  });

  it("accepts every documented key and returns an equal config", () => {
    const full = {
      ignoreUrls: ["^https://internal\\.", "localhost"],
      include: ["**/*.md"],
      exclude: ["**/node_modules/**"],
      seance: { enabled: true, driftThreshold: 0.6, maxLinks: 100 },
      fix: { minConfidence: 0.9, pinDrift: false, style: "annotate" },
      failOnMinConfidence: 0.8,
      format: "sarif",
      concurrency: { global: 16, perHost: 2 },
      timeoutMs: 10000,
      failOn: "none",
    };
    expect(validateConfig(full)).toEqual(full);
  });

  it("ignores $schema and leaves it out of the result", () => {
    expect(validateConfig({ $schema: "./necromancer.schema.json", timeoutMs: 5000 })).toEqual({
      timeoutMs: 5000,
    });
  });

  it("accepts the repository's own necromancer.config.json shape", () => {
    const cfg = {
      $schema: "./necromancer.schema.json",
      failOn: "vampire",
      failOnMinConfidence: 0.8,
      concurrency: { global: 16, perHost: 2 },
      timeoutMs: 10000,
      seance: { driftThreshold: 0.6, maxLinks: 100 },
      fix: { minConfidence: 0.9, style: "replace" },
      ignoreUrls: [],
    };
    expect(() => validateConfig(cfg)).not.toThrow();
  });

  it("returns fresh arrays and objects, not the input's", () => {
    const input = { ignoreUrls: ["a"], seance: { maxLinks: 3 } };
    const out = validateConfig(input);
    expect(out.ignoreUrls).not.toBe(input.ignoreUrls);
    expect(out.seance).not.toBe(input.seance);
  });

  it("accepts the range boundaries", () => {
    expect(() =>
      validateConfig({
        seance: { driftThreshold: 0, maxLinks: 1 },
        fix: { minConfidence: 1 },
        failOnMinConfidence: 0,
        timeoutMs: CONFIG_LIMITS.timeoutMs.min,
        concurrency: { global: CONFIG_LIMITS.concurrencyGlobal.max, perHost: 1 },
      }),
    ).not.toThrow();
  });
});

describe("validateConfig: rejected input names the key", () => {
  it("rejects non-objects", () => {
    for (const v of [null, undefined, 1, "x", true, [], [{}]]) {
      expect(invalid(v).message).toMatch(/config/i);
    }
  });

  it("rejects an unknown top-level key", () => {
    expect(invalid({ ignoreUrl: [] }).message).toContain("ignoreUrl");
  });

  it("rejects an unknown nested key with its path", () => {
    expect(invalid({ seance: { drift: 0.5 } }).message).toContain("seance.drift");
    expect(invalid({ concurrency: { hosts: 2 } }).message).toContain("concurrency.hosts");
  });

  it("rejects wrong types", () => {
    expect(invalid({ timeoutMs: "10000" }).message).toContain("timeoutMs");
    expect(invalid({ seance: { enabled: "yes" } }).message).toContain("seance.enabled");
    expect(invalid({ seance: [] }).message).toContain("seance");
    expect(invalid({ fix: null }).message).toContain("fix");
    expect(invalid({ ignoreUrls: "x" }).message).toContain("ignoreUrls");
    expect(invalid({ ignoreUrls: [1] }).message).toContain("ignoreUrls[0]");
    expect(invalid({ include: [null] }).message).toContain("include[0]");
    expect(invalid({ exclude: {} }).message).toContain("exclude");
    expect(invalid({ $schema: 1 }).message).toContain("$schema");
  });

  it("rejects enum values outside the set", () => {
    expect(invalid({ format: "xml" }).message).toContain("format");
    expect(invalid({ failOn: "dead" }).message).toContain("failOn");
    expect(invalid({ fix: { style: "rewrite" } }).message).toContain("fix.style");
  });

  it("rejects numbers out of range, NaN and Infinity", () => {
    expect(invalid({ seance: { driftThreshold: 1.5 } }).message).toContain("seance.driftThreshold");
    expect(invalid({ seance: { driftThreshold: -0.1 } }).message).toContain("seance.driftThreshold");
    expect(invalid({ fix: { minConfidence: Number.NaN } }).message).toContain("fix.minConfidence");
    expect(invalid({ failOnMinConfidence: Infinity }).message).toContain("failOnMinConfidence");
    expect(invalid({ timeoutMs: 999 }).message).toContain("timeoutMs");
    expect(invalid({ timeoutMs: CONFIG_LIMITS.timeoutMs.max + 1 }).message).toContain("timeoutMs");
    expect(invalid({ timeoutMs: 1500.5 }).message).toContain("timeoutMs");
    expect(invalid({ seance: { maxLinks: 0 } }).message).toContain("seance.maxLinks");
    expect(invalid({ seance: { maxLinks: 2.5 } }).message).toContain("seance.maxLinks");
    expect(invalid({ concurrency: { global: 0 } }).message).toContain("concurrency.global");
    expect(
      invalid({ concurrency: { perHost: CONFIG_LIMITS.concurrencyPerHost.max + 1 } }).message,
    ).toContain("concurrency.perHost");
  });

  it("accepts ignoreUrls wildcard patterns that would not compile as regular expressions", () => {
    expect(validateConfig({ ignoreUrls: ["ok", "(unclosed"] })).toEqual({ ignoreUrls: ["ok", "(unclosed"] });
  });

  it("limits the number and length of ignoreUrls patterns", () => {
    const many = Array.from({ length: CONFIG_LIMITS.maxPatterns + 1 }, (_, i) => `p${i}`);
    expect(invalid({ ignoreUrls: many }).message).toContain("ignoreUrls");
    const long = "a".repeat(CONFIG_LIMITS.maxPatternLength + 1);
    expect(invalid({ ignoreUrls: [long] }).message).toContain("ignoreUrls[0]");
    expect(() =>
      validateConfig({ ignoreUrls: ["a".repeat(CONFIG_LIMITS.maxPatternLength)] }),
    ).not.toThrow();
  });

  it("limits the number and length of include/exclude globs and rejects empty ones", () => {
    const many = Array.from({ length: CONFIG_LIMITS.maxPatterns + 1 }, (_, i) => `p${i}/**`);
    expect(invalid({ include: many }).message).toContain("include");
    expect(invalid({ exclude: ["x".repeat(CONFIG_LIMITS.maxPatternLength + 1)] }).message).toContain(
      "exclude[0]",
    );
    expect(invalid({ include: [""] }).message).toContain("include[0]");
  });

  it("rejects control characters in patterns", () => {
    expect(invalid({ include: ["a\u0000b"] }).message).toContain("include[0]");
    expect(invalid({ ignoreUrls: ["a\nb"] }).message).toContain("ignoreUrls[0]");
  });

  it("rejects prototype keys at every level", () => {
    for (const key of ["__proto__", "constructor", "prototype"]) {
      const top = JSON.parse(`{"${key}": {"polluted": true}}`) as unknown;
      expect(invalid(top).message).toContain(key);
      const nested = JSON.parse(`{"seance": {"${key}": {"polluted": true}}}`) as unknown;
      expect(invalid(nested).message).toContain(`seance.${key}`);
    }
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("does not echo a hostile key unbounded or with control characters", () => {
    const key = `evil\u001b[31m${"k".repeat(5000)}`;
    const msg = invalid({ [key]: 1 }).message;
    expect(msg.length).toBeLessThanOrEqual(300);
    expect(msg.includes("\u001b")).toBe(false);
  });

  it("rejects objects with a non-plain prototype", () => {
    class Weird {
      timeoutMs = 5000;
    }
    expect(invalid(new Weird()).message).toMatch(/config/i);
    expect(invalid({ seance: new Map() }).message).toContain("seance");
  });
});

describe("validateConfig: property", () => {
  it("returns a config or throws NecroError INVALID_CONFIG for any JSON value", () => {
    fc.assert(
      fc.property(fc.jsonValue(), (v) => {
        try {
          validateConfig(v);
          return true;
        } catch (err) {
          return err instanceof NecroError && err.code === "INVALID_CONFIG";
        }
      }),
      { numRuns: 300 },
    );
  });

  it("accepts any config built from valid parts", () => {
    const arb = fc.record(
      {
        timeoutMs: fc.integer({ min: CONFIG_LIMITS.timeoutMs.min, max: CONFIG_LIMITS.timeoutMs.max }),
        failOnMinConfidence: fc.double({ min: 0, max: 1, noNaN: true }),
        seance: fc.record(
          {
            enabled: fc.boolean(),
            driftThreshold: fc.double({ min: 0, max: 1, noNaN: true }),
            maxLinks: fc.integer({ min: 1, max: CONFIG_LIMITS.maxLinks.max }),
          },
          { requiredKeys: [] },
        ),
        ignoreUrls: fc.array(fc.stringMatching(/^[a-z0-9.]{1,20}$/), { maxLength: 10 }),
      },
      { requiredKeys: [] },
    );
    fc.assert(
      fc.property(arb, (cfg) => {
        expect(validateConfig(cfg)).toEqual(cfg);
      }),
      { numRuns: 200 },
    );
  });
});

describe("resolveConfig with include/exclude", () => {
  it("passes include and exclude through when given", () => {
    const r = resolveConfig({ include: ["docs/**"], exclude: ["docs/old/**"] });
    expect(r.include).toEqual(["docs/**"]);
    expect(r.exclude).toEqual(["docs/old/**"]);
  });

  it("adds no include/exclude keys when they are not given", () => {
    const r = resolveConfig({});
    expect("include" in r).toBe(false);
    expect("exclude" in r).toBe(false);
    expect(r).toEqual(DEFAULT_NECRO_CONFIG);
  });
});
