/**
 * The order of the wall: the lines repeated and mixed with a seeded
 * generator, so the server and the browser render the same wall.
 */

import { WALL_LINES } from "./wall-lines";

export const WALL_SEED = 1868;

/** How many entries fill a 1920 × 1080 viewport with room to spare. */
export const WALL_COUNT = 320;

export interface WallEntry {
  text: string;
  /** Size step: 0 small, 1 middle, 2 large. */
  size: 0 | 1 | 2;
}

/** mulberry32: a small, fast seeded generator; the same seed gives the same sequence everywhere. */
function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `count` entries: every line once per round, each round shuffled, never one line twice in a row. */
export function wallEntries(seed: number, count: number, lines: readonly string[] = WALL_LINES): WallEntry[] {
  const random = generator(seed);
  const out: WallEntry[] = [];
  while (out.length < count) {
    const round = [...lines];
    for (let i = round.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [round[i], round[j]] = [round[j], round[i]];
    }
    // The first of a round may not repeat the last of the one before.
    if (out.length > 0 && round[0] === out[out.length - 1].text && round.length > 1) [round[0], round[1]] = [round[1], round[0]];
    for (const text of round) {
      if (out.length === count) break;
      const r = random();
      out.push({ text, size: r < 0.62 ? 0 : r < 0.9 ? 1 : 2 });
    }
  }
  return out;
}
