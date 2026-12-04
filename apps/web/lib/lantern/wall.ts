/**
 * The wall's rows, as in the approved prototype: lines from 19 to 53 px, each
 * slightly turned and shifted, some words struck through. The words are our
 * own lines (`wall-lines.ts`), repeated and mixed with a seeded generator, so
 * the server and the browser render the same wall.
 */

import { WALL_LINES } from "./wall-lines";

export const WALL_SEED = 1868;

/** Rows are drawn until this height in px: a 1440 px high screen with room to spare. */
export const WALL_HEIGHT = 1600;

/** Each row holds at least this many px of font size in characters (`WALL_REACH / size` characters): wider than a 2560 px screen. */
export const WALL_REACH = 5800;

/** Share of words struck through. */
const STRUCK = 0.035;

export interface WallPart {
  text: string;
  struck: boolean;
}

export interface WallRow {
  /** Distance from the top of the wall, px. */
  top: number;
  /** Font size, px: 19 to 53, small sizes most often. */
  size: number;
  /** Shift to the left, px: 0 to -89. */
  shift: number;
  /** Turn in degrees, at most 0.45 either way. */
  turn: number;
  /** Strength of the row, 0.55 to 1. */
  opacity: number;
  /** The row's text in runs; a struck run is one word. */
  parts: WallPart[];
  /** The lines this row is made of, in order. */
  lines: string[];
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

/** Every line once per round, each round shuffled, never one line twice in a row. */
function lineSource(random: () => number, lines: readonly string[]): () => string {
  let round: string[] = [];
  let last: string | undefined;
  return () => {
    if (round.length === 0) {
      round = [...lines];
      for (let i = round.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [round[i], round[j]] = [round[j], round[i]];
      }
      if (round.length > 1 && round[0] === last) [round[0], round[1]] = [round[1], round[0]];
    }
    const next = round.shift() ?? "";
    last = next;
    return next;
  };
}

/** The rows of the wall down to `height` px. */
export function wallRows(seed: number, height: number = WALL_HEIGHT, lines: readonly string[] = WALL_LINES): WallRow[] {
  const random = generator(seed);
  const nextLine = lineSource(random, lines);
  const rows: WallRow[] = [];
  let top = 0;
  while (rows.length === 0 || top < height) {
    const size = Math.round(19 + random() * random() * 34);
    const used: string[] = [];
    const parts: WallPart[] = [];
    let length = 0;
    let plain = "";
    while (length < WALL_REACH / size) {
      const line = nextLine();
      used.push(line);
      for (const word of line.split(" ")) {
        if (random() < STRUCK) {
          if (plain !== "") parts.push({ text: plain, struck: false });
          parts.push({ text: word, struck: true });
          plain = " ";
        } else {
          plain += `${word} `;
        }
        length += word.length + 1;
      }
    }
    if (plain.trim() !== "") parts.push({ text: plain, struck: false });
    rows.push({
      top,
      size,
      shift: -Math.floor(random() * 90),
      turn: Number(((random() - 0.5) * 0.9).toFixed(2)),
      opacity: Number((0.55 + random() * 0.45).toFixed(2)),
      parts,
      lines: used,
    });
    top += size * 1.16;
  }
  return rows;
}
