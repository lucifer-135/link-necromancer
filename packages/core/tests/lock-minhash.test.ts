/**
 * Tests for src/lock/minhash.ts: MinHash fingerprints of 5-word shingles.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  SKETCH_HASHES,
  decodeSketch,
  encodeSketch,
  estimateJaccard,
  fmix32,
  fnv1a32,
  sketchShingles,
  sketchText,
} from "../src/lock/minhash.js";
import { LockError } from "../src/lock/error.js";
import { shingles } from "../src/seance/shingle.js";
import type { Fingerprint } from "../src/lock/types.js";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

function fingerprintOf(set: ReadonlySet<string>): Fingerprint {
  const sketch = sketchShingles(set);
  return {
    algorithm: "minhash-v1",
    shingleSize: 5,
    hashes: 128,
    shingleCount: set.size,
    sketch: sketch === null ? "" : encodeSketch(sketch),
  };
}

const TEXT_A =
  "Install the toolkit with the package manager, then run the setup command to create a config file in your project root.";
const TEXT_B =
  "Welcome to our new home page. Everything has moved, please browse the menu to find the latest products and offers.";

describe("hash primitives", () => {
  it("fnv1a32 matches the published FNV-1a test vectors", () => {
    const enc = new TextEncoder();
    expect(fnv1a32(enc.encode(""), 0x811c9dc5)).toBe(0x811c9dc5);
    expect(fnv1a32(enc.encode("a"), 0x811c9dc5)).toBe(0xe40c292c);
    expect(fnv1a32(enc.encode("foobar"), 0x811c9dc5)).toBe(0xbf9cf968);
  });

  it("fmix32 maps 0 to 0 and returns unsigned 32-bit values", () => {
    expect(fmix32(0)).toBe(0);
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 0xffffffff }), (n) => {
        const v = fmix32(n);
        expect(Number.isInteger(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(0xffffffff);
      }),
    );
  });
});

describe("sketchShingles and sketchText", () => {
  it("returns null for the empty set", () => {
    expect(sketchShingles(new Set())).toBeNull();
  });

  it("returns 128 hashes for a non-empty set", () => {
    const s = sketchShingles(new Set(["a b c d e"]));
    expect(s).toBeInstanceOf(Uint32Array);
    expect(s?.length).toBe(SKETCH_HASHES);
    expect(SKETCH_HASHES).toBe(128);
  });

  it("gives an empty sketch and count 0 for text with no words", () => {
    expect(sketchText("  ... !! ")).toEqual({
      algorithm: "minhash-v1",
      shingleSize: 5,
      hashes: 128,
      shingleCount: 0,
      sketch: "",
    });
  });

  it("counts shingles with core shingles(text, 5) and encodes 684 characters", () => {
    const fp = sketchText(TEXT_A);
    expect(fp.shingleCount).toBe(shingles(TEXT_A, 5).size);
    expect(fp.sketch).toHaveLength(684);
    expect(fp.sketch).toMatch(/^[A-Za-z0-9+/]{683}=$/);
  });

  it("is deterministic and ignores case and punctuation like the shingler", () => {
    expect(sketchText(TEXT_A)).toEqual(sketchText(TEXT_A));
    expect(sketchText("The Quick, brown fox jumps over!").sketch).toBe(
      sketchText("the quick brown fox jumps over").sketch,
    );
  });
});

describe("encodeSketch and decodeSketch", () => {
  it("round-trips big-endian uint32 values", () => {
    const s = new Uint32Array(128);
    s[0] = 0x01020304;
    s[127] = 0xffffffff;
    const b64 = encodeSketch(s);
    expect(b64.startsWith("AQIDBA")).toBe(true);
    expect(decodeSketch(b64)).toEqual(s);
  });

  it("rejects a 683-character or 685-character string with LockError", () => {
    const good = encodeSketch(new Uint32Array(128).fill(7));
    expect(() => decodeSketch(good.slice(1))).toThrow(LockError);
    expect(() => decodeSketch(good + "A")).toThrow(LockError);
    expect(() => decodeSketch("")).toThrow(LockError);
  });

  it("rejects non-base64 characters and non-canonical padding bits", () => {
    const good = encodeSketch(new Uint32Array(128).fill(7));
    expect(() => decodeSketch("*" + good.slice(1))).toThrow(LockError);
    expect(() => decodeSketch(good.slice(0, 682) + "B=")).toThrow(LockError);
    expect(() => decodeSketch(good.slice(0, 683) + "A")).toThrow(LockError);
  });

  it("rejects wrong-length input to encodeSketch", () => {
    expect(() => encodeSketch(new Uint32Array(127))).toThrow(RangeError);
  });
});

describe("estimateJaccard", () => {
  it("is 1 for two empty fingerprints", () => {
    expect(estimateJaccard(sketchText(""), sketchText(""))).toBe(1);
  });

  it("is 0 when exactly one side is empty", () => {
    expect(estimateJaccard(sketchText(""), sketchText(TEXT_A))).toBe(0);
    expect(estimateJaccard(sketchText(TEXT_A), sketchText(""))).toBe(0);
  });

  it("is 1 for identical text", () => {
    expect(estimateJaccard(sketchText(TEXT_A), sketchText(TEXT_A))).toBe(1);
  });

  it("is near 0 for unrelated text", () => {
    expect(estimateJaccard(sketchText(TEXT_A), sketchText(TEXT_B))).toBeLessThan(0.1);
  });

  it("throws LockError for a fingerprint with a corrupt sketch", () => {
    const bad: Fingerprint = { ...sketchText(TEXT_A), sketch: "AAAA" };
    expect(() => estimateJaccard(bad, sketchText(TEXT_A))).toThrow(LockError);
  });
});

describe("property 5: fingerprint accuracy (fast-check)", () => {
  // Shingle sets A and B with sizes 0..400 and any overlap from 0% to 100%.
  const sets = fc
    .record({
      shared: fc.integer({ min: 0, max: 400 }),
      onlyA: fc.integer({ min: 0, max: 400 }),
      onlyB: fc.integer({ min: 0, max: 400 }),
      salt: fc.string({ maxLength: 8 }),
    })
    .map(({ shared, onlyA, onlyB, salt }) => {
      const s = Math.min(shared, 400);
      const a = Math.min(onlyA, 400 - s);
      const b = Math.min(onlyB, 400 - s);
      const A = new Set<string>();
      const B = new Set<string>();
      for (let i = 0; i < s; i++) {
        A.add(`${salt} shared ${i} w x y`);
        B.add(`${salt} shared ${i} w x y`);
      }
      for (let i = 0; i < a; i++) A.add(`${salt} left ${i} w x y`);
      for (let i = 0; i < b; i++) B.add(`${salt} right ${i} w x y`);
      return { A, B, shared: s };
    });

  it("stays within 0.15 of the true Jaccard, is symmetric and lies in [0, 1]", () => {
    fc.assert(
      fc.property(sets, ({ A, B, shared }) => {
        const union = A.size + B.size - shared;
        const truth = union === 0 ? 1 : shared / union;
        const fa = fingerprintOf(A);
        const fb = fingerprintOf(B);
        const est = estimateJaccard(fa, fb);
        expect(est).toBeGreaterThanOrEqual(0);
        expect(est).toBeLessThanOrEqual(1);
        expect(estimateJaccard(fb, fa)).toBe(est);
        expect(Math.abs(est - truth)).toBeLessThanOrEqual(0.15);
        expect(estimateJaccard(fa, fingerprintOf(new Set(A)))).toBe(1);
      }),
      { seed: 20260312, numRuns: 300 },
    );
  });
});

describe("browser safety", () => {
  it("minhash and serialize import no Node built-ins, directly or transitively", () => {
    const seen = new Set<string>();
    const nodeImports: string[] = [];
    const visit = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      const src = readFileSync(file, "utf8");
      const specs = [...src.matchAll(/(?:import|export)[^"']*?from\s*["']([^"']+)["']/g)].map(
        (m) => m[1] as string,
      );
      for (const spec of specs) {
        if (spec.startsWith(".")) {
          visit(resolve(dirname(file), spec.replace(/\.js$/, ".ts")));
        } else if (spec.startsWith("node:") || /^(fs|path|url|crypto|buffer|os)$/.test(spec)) {
          nodeImports.push(`${file}: ${spec}`);
        }
      }
      if (/\bBuffer\./.test(src) || /\bprocess\./.test(src)) {
        nodeImports.push(`${file}: Node global`);
      }
    };
    visit(resolve(SRC, "lock/minhash.ts"));
    visit(resolve(SRC, "lock/serialize.ts"));
    expect(nodeImports).toEqual([]);
  });
});
