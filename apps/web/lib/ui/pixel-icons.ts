/**
 * Pixel icons (design, Icons): the approved drawings in `pixel-icons.json`,
 * letter maps on a 24 × 24 grid, shaded with light from the upper left and
 * turned once into one SVG path per colour.
 *
 * The file has `tones` (one letter per material, four colours from dark to
 * light) and `icons` (24 rows of 24 letters each; `.` is empty).
 *
 * Shading rule for a pixel with the letter c: `run(dx, dy)` counts the steps
 * in that direction until the letter is not c or the grid ends, from 1 up to
 * 5. lit is the smaller of the runs to the left and up, shade the smaller of
 * the runs to the right and down. The tone is 2; it is 3 when lit is 1 and
 * shade more than 1; otherwise, when shade is 1, it is 0 if lit is more than
 * 2 and else 1; otherwise, when shade is 2 and lit more than 2, it is 1.
 */

import drawings from "./pixel-icons.json";

export const GRID = 24;

/** Sizes the icons are shown at: whole multiples of the grid, so every pixel stays sharp. */
export const ICON_SIZES = [24, 48, 72, 96] as const;
export type IconSize = (typeof ICON_SIZES)[number];

export type IconName = "vampire" | "ghost" | "zombie" | "wanderer" | "alive" | "unknown" | "skull" | "lantern";

const NAMES: readonly IconName[] = ["vampire", "ghost", "zombie", "wanderer", "alive", "unknown", "skull", "lantern"];

/** The longest run counted. */
const MAX_RUN = 5;

function readTones(raw: Record<string, readonly string[]>): Readonly<Record<string, readonly string[]>> {
  const out: Record<string, readonly string[]> = {};
  for (const [letter, tones] of Object.entries(raw)) {
    if (tones.length !== 4 || !tones.every((t) => /^#[0-9A-F]{6}$/.test(t))) throw new Error(`tones of ${letter} must be four colours`);
    out[letter] = Object.freeze([...tones]);
  }
  return Object.freeze(out);
}

/** Four colours per material letter, dark to light. */
export const TONES = readTones(drawings.tones);

function readMaps(raw: Record<string, readonly string[]>): Readonly<Record<IconName, readonly string[]>> {
  const out = {} as Record<IconName, readonly string[]>;
  for (const name of NAMES) {
    const map = raw[name];
    if (map === undefined || map.length !== GRID) throw new Error(`${name} must have ${GRID} rows`);
    for (const row of map) {
      if (row.length !== GRID) throw new Error(`${name} rows must have ${GRID} letters`);
      for (const letter of row) if (letter !== "." && TONES[letter] === undefined) throw new Error(`${name} uses unknown letter ${letter}`);
    }
    out[name] = Object.freeze([...map]);
  }
  return Object.freeze(out);
}

/** The approved drawings. */
export const MAPS = readMaps(drawings.icons);

/** Steps from (x, y) in direction (dx, dy) while the letter stays the same: from 1 up to 5. */
export function run(map: readonly string[], x: number, y: number, dx: number, dy: number): number {
  const c = map[y]?.[x];
  let n = 1;
  while (n < MAX_RUN && map[y + dy * n]?.[x + dx * n] === c) n += 1;
  return n;
}

/** The tone (0 dark to 3 light) of the pixel at (x, y). */
function toneAt(map: readonly string[], x: number, y: number): number {
  const lit = Math.min(run(map, x, y, -1, 0), run(map, x, y, 0, -1));
  const shadow = Math.min(run(map, x, y, 1, 0), run(map, x, y, 0, 1));
  if (lit === 1 && shadow > 1) return 3;
  if (shadow === 1) return lit > 2 ? 0 : 1;
  if (shadow === 2 && lit > 2) return 1;
  return 2;
}

/** The colour of every pixel after shading: rows of hex values, `undefined` where empty. */
export function shade(map: readonly string[]): (string | undefined)[][] {
  return map.map((row, y) =>
    [...row].map((letter, x) => {
      if (letter === ".") return undefined;
      const tones = TONES[letter];
      if (tones === undefined) throw new Error(`unknown letter ${letter}`);
      return tones[toneAt(map, x, y)];
    }),
  );
}

export interface ColourPath {
  fill: string;
  d: string;
}

/** One path per colour, each pixel run on a row as one rectangle, in order of first appearance. */
export function toPaths(pixels: (string | undefined)[][]): ColourPath[] {
  const byColour = new Map<string, string[]>();
  pixels.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const c = row[x];
      let end = x + 1;
      while (end < row.length && row[end] === c) end += 1;
      if (c !== undefined) {
        const parts = byColour.get(c) ?? [];
        parts.push(`M${x} ${y}h${end - x}v1h-${end - x}z`);
        byColour.set(c, parts);
      }
      x = end;
    }
  });
  return [...byColour].map(([fill, parts]) => ({ fill, d: parts.join("") }));
}

/** Every icon's paths, computed once when the module loads. */
export const ICON_PATHS: Readonly<Record<IconName, readonly ColourPath[]>> = Object.freeze(
  Object.fromEntries(NAMES.map((name) => [name, Object.freeze(toPaths(shade(MAPS[name])))])) as Record<IconName, readonly ColourPath[]>,
);

/** Letters of the lantern's flame: everything in it that is not its brass or wood. */
const FRAME = new Set([".", "m", "a"]);

/** Colours of the lantern's flame and lit glass: they flicker while a scan runs. */
export const FLAME_TONES: ReadonlySet<string> = new Set(
  [...new Set(MAPS.lantern.join(""))].filter((l) => !FRAME.has(l)).flatMap((l) => TONES[l] ?? []),
);
