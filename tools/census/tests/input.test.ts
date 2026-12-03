import { describe, expect, it } from "vitest";
import { CensusInputError, inputDigest, parseInput } from "../src/input.js";

const enc = new TextEncoder();

function bytes(value: unknown): Uint8Array {
  return enc.encode(JSON.stringify(value));
}

const valid = {
  selectedAt: "2026-12-03",
  method: "GitHub search: top repositories by stars",
  repos: ["octo-org/hello.world", "a/b_c-d", "Some-Owner/Repo"],
};

function errorOf(fn: () => unknown): CensusInputError {
  try {
    fn();
  } catch (err) {
    if (err instanceof CensusInputError) return err;
    throw err;
  }
  throw new Error("expected CensusInputError");
}

describe("parseInput", () => {
  it("accepts a valid input and returns its fields", () => {
    expect(parseInput(bytes(valid))).toEqual(valid);
  });

  it("accepts an empty repository list", () => {
    expect(parseInput(bytes({ ...valid, repos: [] })).repos).toEqual([]);
  });

  it.each([
    ["no slash", "owner"],
    ["two slashes", "a/b/c"],
    ["empty owner", "/repo"],
    ["empty name", "owner/"],
    ["owner with leading hyphen", "-owner/repo"],
    ["owner with double hyphen", "own--er/repo"],
    ["owner too long", `${"a".repeat(40)}/repo`],
    ["owner with dot", "own.er/repo"],
    ["name starting with dot", "owner/.git"],
    ["name dot-dot", "owner/.."],
    ["name starting with hyphen", "owner/-repo"],
    ["name with space", "owner/re po"],
    ["name with url chars", "owner/repo?x=1"],
    ["name too long", `owner/${"r".repeat(101)}`],
    ["leading whitespace", " owner/repo"],
    ["path traversal", "../etc"],
  ])("rejects a bad slug: %s", (_label, slug) => {
    const err = errorOf(() => parseInput(bytes({ ...valid, repos: [slug] })));
    expect(err.path).toBe("repos[0]");
  });

  it("rejects a non-string slug", () => {
    expect(errorOf(() => parseInput(bytes({ ...valid, repos: [42] }))).path).toBe("repos[0]");
  });

  it("rejects duplicates, ignoring case", () => {
    const err = errorOf(() =>
      parseInput(bytes({ ...valid, repos: ["a/b", "c/d", "A/B"] })),
    );
    expect(err.path).toBe("repos[2]");
    expect(err.rule).toBe("duplicate");
  });

  it("rejects input over 1 MiB", () => {
    const big = new Uint8Array(1024 * 1024 + 1).fill(0x20);
    expect(errorOf(() => parseInput(big)).rule).toBe("too-large");
  });

  it("rejects more than 2000 repositories", () => {
    const repos = Array.from({ length: 2001 }, (_, i) => `o${i}/r`);
    expect(errorOf(() => parseInput(bytes({ ...valid, repos }))).rule).toBe("too-many");
  });

  it("accepts exactly 2000 repositories", () => {
    const repos = Array.from({ length: 2000 }, (_, i) => `o${i}/r`);
    expect(parseInput(bytes({ ...valid, repos })).repos).toHaveLength(2000);
  });

  it("rejects a method that contains a slug from repos, ignoring case", () => {
    const err = errorOf(() =>
      parseInput(bytes({ ...valid, method: "top repos, such as OCTO-ORG/Hello.World" })),
    );
    expect(err.path).toBe("method");
    expect(err.rule).toBe("names-repository");
  });

  it.each([
    ["missing", { method: valid.method, repos: valid.repos }],
    ["not a date", { ...valid, selectedAt: "yesterday" }],
    ["impossible date", { ...valid, selectedAt: "2026-02-30" }],
    ["timestamp", { ...valid, selectedAt: "2026-12-03T00:00:00Z" }],
  ])("rejects selectedAt: %s", (_label, value) => {
    expect(errorOf(() => parseInput(bytes(value))).path).toBe("selectedAt");
  });

  it.each([
    ["empty", ""],
    ["control character", "top\u0000repos"],
    ["too long", "m".repeat(1001)],
  ])("rejects method: %s", (_label, method) => {
    expect(errorOf(() => parseInput(bytes({ ...valid, method }))).path).toBe("method");
  });

  it.each([
    ["not JSON", enc.encode("{nope")],
    ["array", bytes([])],
    ["null", bytes(null)],
    ["invalid UTF-8", new Uint8Array([0x7b, 0xff, 0x7d])],
  ])("rejects a document that is %s", (_label, input) => {
    expect(errorOf(() => parseInput(input)).path).toBe("$");
  });

  it("rejects unknown fields, including __proto__", () => {
    expect(errorOf(() => parseInput(bytes({ ...valid, extra: 1 }))).rule).toBe("unknown-field");
    const proto = enc.encode(
      '{"selectedAt":"2026-12-03","method":"m","repos":[],"__proto__":{"x":1}}',
    );
    expect(errorOf(() => parseInput(proto)).rule).toBe("unknown-field");
  });

  it("rejects repos that is not an array", () => {
    expect(errorOf(() => parseInput(bytes({ ...valid, repos: "a/b" }))).path).toBe("repos");
  });

  it("never puts a slug in an error message", () => {
    const canary = "canaryowner7q/canary-repo-zx";
    const cases = [
      { ...valid, repos: [canary, canary] },
      { ...valid, repos: [canary], method: `see ${canary}` },
      { ...valid, repos: [`${canary}/x`] },
    ];
    for (const value of cases) {
      const err = errorOf(() => parseInput(bytes(value)));
      expect(err.message).not.toContain("canary");
    }
  });
});

describe("inputDigest", () => {
  it("is a sha256 hex string and stable across key order", () => {
    const a = inputDigest(valid);
    const b = inputDigest({ repos: valid.repos, method: valid.method, selectedAt: valid.selectedAt });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
  });

  it("changes when any field changes", () => {
    const base = inputDigest(valid);
    expect(inputDigest({ ...valid, selectedAt: "2026-12-04" })).not.toBe(base);
    expect(inputDigest({ ...valid, method: "other" })).not.toBe(base);
    expect(inputDigest({ ...valid, repos: valid.repos.slice(1) })).not.toBe(base);
  });
});
