/**
 * MinHash fingerprints of 5-word shingles (browser-safe: no Node built-ins).
 *
 * For each shingle (UTF-8 bytes):
 *   h1 = fnv1a32(bytes, 0x811c9dc5)
 *   h2 = fnv1a32(bytes, 0x01000193) | 1
 *   for i in 0..127: sketch[i] = min(sketch[i], fmix32(h1 + i * h2))
 *
 * The Jaccard estimate is the share of positions where both sketches agree.
 * Two empty fingerprints give 1 and one empty fingerprint gives 0, matching
 * `shingleJaccard`.
 */

import { shingles } from "../seance/shingle.js";
import { LockError } from "./error.js";
import type { Fingerprint } from "./types.js";

export const SKETCH_HASHES = 128;
const SKETCH_BYTES = SKETCH_HASHES * 4;
/** Base64 length of 512 bytes: 170 full groups plus one 2-byte group with one '='. */
const SKETCH_CHARS = 684;
/** The last data character of a 2-byte group carries 4 bits, so its low 2 bits are zero. */
const SKETCH_RE = /^[A-Za-z0-9+/]{682}[AEIMQUYcgkosw048]=$/;

const FNV_PRIME = 0x01000193;
const encoder = new TextEncoder();

/** 32-bit FNV-1a over `bytes`, starting from `basis`. */
export function fnv1a32(bytes: Uint8Array, basis: number): number {
  let h = basis >>> 0;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, FNV_PRIME) >>> 0;
  }
  return h;
}

/** MurmurHash3 32-bit finaliser. */
export function fmix32(n: number): number {
  let h = n >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** MinHash sketch of a shingle set, or null for the empty set. */
export function sketchShingles(set: ReadonlySet<string>): Uint32Array | null {
  if (set.size === 0) return null;
  const sketch = new Uint32Array(SKETCH_HASHES).fill(0xffffffff);
  for (const shingle of set) {
    const bytes = encoder.encode(shingle);
    const h1 = fnv1a32(bytes, 0x811c9dc5);
    const h2 = (fnv1a32(bytes, 0x01000193) | 1) >>> 0;
    for (let i = 0; i < SKETCH_HASHES; i++) {
      const v = fmix32((h1 + Math.imul(i, h2)) >>> 0);
      if (v < (sketch[i] as number)) sketch[i] = v;
    }
  }
  return sketch;
}

/** Fingerprint of a page's main text, using core `shingles(text, 5)`. */
export function sketchText(mainText: string): Fingerprint {
  const set = shingles(mainText, 5);
  const sketch = sketchShingles(set);
  return {
    algorithm: "minhash-v1",
    shingleSize: 5,
    hashes: 128,
    shingleCount: set.size,
    sketch: sketch === null ? "" : encodeSketch(sketch),
  };
}

/** Estimated Jaccard similarity of two fingerprints, in [0, 1]. */
export function estimateJaccard(a: Fingerprint, b: Fingerprint): number {
  const emptyA = a.shingleCount === 0;
  const emptyB = b.shingleCount === 0;
  if (emptyA && emptyB) return 1;
  if (emptyA || emptyB) return 0;
  const sa = decodeSketch(a.sketch);
  const sb = decodeSketch(b.sketch);
  let equal = 0;
  for (let i = 0; i < SKETCH_HASHES; i++) {
    if (sa[i] === sb[i]) equal++;
  }
  return equal / SKETCH_HASHES;
}

/** Base64 of the sketch as 128 big-endian uint32 values (684 characters). */
export function encodeSketch(s: Uint32Array): string {
  if (s.length !== SKETCH_HASHES) {
    throw new RangeError(`Sketch must have ${SKETCH_HASHES} values, got ${s.length}`);
  }
  const bytes = new Uint8Array(SKETCH_BYTES);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < SKETCH_HASHES; i++) view.setUint32(i * 4, s[i] as number, false);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Decode a canonical 684-character sketch; throws LockError otherwise. */
export function decodeSketch(b64: string): Uint32Array {
  if (b64.length !== SKETCH_CHARS) {
    throw new LockError(
      `sketch must be ${SKETCH_CHARS} base64 characters, got ${b64.length}`,
      "$",
      "sketch",
    );
  }
  if (!SKETCH_RE.test(b64)) {
    throw new LockError("sketch is not canonical base64", "$", "sketch");
  }
  const binary = atob(b64);
  const view = new DataView(new ArrayBuffer(SKETCH_BYTES));
  for (let i = 0; i < SKETCH_BYTES; i++) view.setUint8(i, binary.charCodeAt(i));
  const out = new Uint32Array(SKETCH_HASHES);
  for (let i = 0; i < SKETCH_HASHES; i++) out[i] = view.getUint32(i * 4, false);
  return out;
}
