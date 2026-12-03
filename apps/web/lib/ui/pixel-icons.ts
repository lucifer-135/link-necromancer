/**
 * Pixel icons (design, Icons): letter maps on a 24 × 24 grid, shaded with
 * light from the upper left, and turned once into one SVG path per colour.
 *
 * Shading rule: a filled pixel whose upper or left neighbour is outside the
 * shape (empty, a hole or an outline) is lit; one whose lower or right
 * neighbour is outside is in shade; a pixel that is both, or neither, keeps
 * its base tone. Holes and outlines keep their tone.
 */

export const GRID = 24;

/** Sizes the icons are shown at: whole multiples of the grid, so every pixel stays sharp. */
export const ICON_SIZES = [24, 48, 72, 96] as const;
export type IconSize = (typeof ICON_SIZES)[number];

export type IconName = "vampire" | "ghost" | "zombie" | "wanderer" | "alive" | "unknown" | "skull" | "lantern";

/** Base tones by letter. `.` is empty. */
export const TONES: Readonly<Record<string, string>> = Object.freeze({
  w: "#EDE3D0", // bone, sheet, wax
  r: "#D9452F", // lip, blood
  g: "#8FB548", // rotting skin
  n: "#8A6A44", // wood, cloth
  s: "#4E3B28", // soil
  b: "#6F98C9", // painted board
  m: "#A89880", // iron
  a: "#B8904F", // brass
  y: "#F6B948", // flame, lit glass
  f: "#FFF1C4", // the flame's heart
  e: "#100B09", // a hole: eyes, keyhole
  o: "#3A2A1E", // wick
});

/** Letters that stay flat and count as outside the shape for their neighbours. */
const OUTSIDE = new Set([".", "e", "o"]);

/** Tones of the flame are listed in FLAME_TONES, at the end of this module. */

export const MAPS: Readonly<Record<IconName, readonly string[]>> = {
  vampire: [
    "........................",
    "........................",
    "........................",
    "........................",
    "........................",
    "........................",
    "....rrrrr......rrrrr....",
    "...rrrrrrrr..rrrrrrrr...",
    "..rrrrrrrrrrrrrrrrrrrr..",
    ".rrrrrrrrrrrrrrrrrrrrrr.",
    ".rrrrrrrrrrrrrrrrrrrrrr.",
    "..rrrrrrrrrrrrrrrrrrrr..",
    "....wwwwwwwwwwwwwwww....",
    ".....wwwwwwwwwwwwwww....",
    ".....ww..........ww.....",
    ".....ww..........ww.....",
    ".....ww..........ww.....",
    "......w..........w......",
    "......w..........w......",
    "......r.................",
    "......r.................",
    "........................",
    "........................",
    "........................",
  ],
  ghost: [
    "........................",
    "........................",
    ".........wwwwww.........",
    ".......wwwwwwwwww.......",
    "......wwwwwwwwwwww......",
    ".....wwwwwwwwwwwwww.....",
    "....wwwwwwwwwwwwwwww....",
    "....wwwwwwwwwwwwwwww....",
    "....wwweewwwwwweewww....",
    "....wwweewwwwwweewww....",
    "....wwweewwwwwweewww....",
    "....wwwwwwwwwwwwwwww....",
    "....wwwwwwweewwwwwww....",
    "....wwwwwweeeewwwwww....",
    "....wwwwwweeeewwwwww....",
    "....wwwwwwwwwwwwwwww....",
    "....wwwwwwwwwwwwwwww....",
    "....wwwwwwwwwwwwwwww....",
    "....wwwwwwwwwwwwwwww....",
    "....wwwwwwwwwwwwwwww....",
    "....wwwwwwwwwwwwwwww....",
    "....www..ww..ww..www....",
    "....ww...w....w...ww....",
    "........................",
  ],
  zombie: [
    "........................",
    "........................",
    "..........gg............",
    ".......gg.gg.gg.........",
    ".......gg.gg.gg.........",
    ".......gg.gg.gg.gg......",
    ".......gg.gg.gg.gg......",
    ".......gg.gg.gg.gg......",
    ".......ggggggggggg......",
    "...gg..ggggggggggg......",
    "...ggg.ggggggggggg......",
    "....gggggggggggggg......",
    ".....ggggggggggggg......",
    "......gggggggggggg......",
    ".......gggggggggg.......",
    ".......gggggggggg.......",
    ".......nnnnnnnnnn.......",
    ".......nnnnnnnnnn.......",
    "...ssssssssssssssssss...",
    "..ssssssssssssssssssss..",
    ".ssssssssssssssssssssss.",
    "........................",
    "........................",
    "........................",
  ],
  wanderer: [
    "........................",
    "........................",
    "...........nn...........",
    "....bbbbbbbbbbbbb.......",
    "....bbbbbbbbbbbbbb......",
    "....bbbbbbbbbbbbbbb.....",
    "....bbbbbbbbbbbbbbbb....",
    "....bbbbbbbbbbbbbbb.....",
    "....bbbbbbbbbbbbbb......",
    "....bbbbbbbbbbbbb.......",
    "...........nn...........",
    "...........nn...........",
    "...........nn...........",
    "...........nn...........",
    "...........nn...........",
    "...........nn...........",
    "...........nn...........",
    "...........nn...........",
    "...........nn...........",
    "...........nn...........",
    ".........ssssss.........",
    "........ssssssss........",
    "........................",
    "........................",
  ],
  alive: [
    "........................",
    "........................",
    "...........yy...........",
    "..........yyyy..........",
    ".........yyyyyy.........",
    ".........yyffyy.........",
    ".........yyffyy.........",
    "..........yyyy..........",
    "...........oo...........",
    ".........wwwwww.........",
    ".........wwwwww.........",
    ".........wwwwww.........",
    ".........wwwwww.........",
    ".........wwwwww.........",
    ".........wwwwww.........",
    ".........wwwwww.........",
    ".........wwwwww.........",
    ".........wwwwww.........",
    ".........wwwwww.........",
    ".........wwwwww.........",
    ".......aaaaaaaaaa.......",
    "......aaaaaaaaaaaa......",
    "........................",
    "........................",
  ],
  unknown: [
    "........................",
    "........................",
    "........mmmmmmmm........",
    "......mmmmmmmmmmmm......",
    ".....mmmmmmmmmmmmmm.....",
    "....mmmmmmmmmmmmmmmm....",
    "...mmmmmmmmmmmmmmmmmm...",
    "...mmmmmmmmeemmmmmmmm...",
    "..mmmmmmmmeeeemmmmmmmm..",
    "..mmmmmmmmeeeemmmmmmmm..",
    "..mmmmmmmmeeeemmmmmmmm..",
    "..mmmmmmmmmeemmmmmmmmm..",
    "..mmmmmmmmmeemmmmmmmmm..",
    "..mmmmmmmmmeemmmmmmmmm..",
    "..mmmmmmmmeeeemmmmmmmm..",
    "..mmmmmmmmeeeemmmmmmmm..",
    "...mmmmmmmmmmmmmmmmmm...",
    "...mmmmmmmmmmmmmmmmmm...",
    "....mmmmmmmmmmmmmmmm....",
    ".....mmmmmmmmmmmmmm.....",
    "......mmmmmmmmmmmm......",
    "........mmmmmmmm........",
    "........................",
    "........................",
  ],
  skull: [
    "........................",
    "........................",
    "........wwwwwwww........",
    "......wwwwwwwwwwww......",
    ".....wwwwwwwwwwwwww.....",
    "....wwwwwwwwwwwwwwww....",
    "....wwwwwwwwwwwwwwww....",
    "....wwwwwwwwwwwwwwww....",
    "....wweeeewwwweeeeww....",
    "....wweeeewwwweeeeww....",
    "....wweeeewwwweeeeww....",
    "....wwweewwwwwweewww....",
    "....wwwwwwweewwwwwww....",
    ".....wwwwweeeewwwww.....",
    "......wwwwwwwwwwww......",
    ".......wwwwwwwwww.......",
    ".......wwwewwewww.......",
    ".......wwwewwewww.......",
    "........wwwwwwww........",
    "........................",
    "........................",
    "........................",
    "........................",
    "........................",
  ],
  lantern: [
    "........................",
    "..........aaaa..........",
    ".........aa..aa.........",
    ".........aa..aa.........",
    "........aaaaaaaa........",
    ".......aaaaaaaaaa.......",
    "......aaaaaaaaaaaa......",
    "......aayyyyyyyyaa......",
    "......aayyyyyyyyaa......",
    "......aayyyffyyyaa......",
    "......aayyffffyyaa......",
    "......aayyffffyyaa......",
    "......aayffffffyaa......",
    "......aayffffffyaa......",
    "......aayyffffyyaa......",
    "......aayyyyyyyyaa......",
    "......aayyyyyyyyaa......",
    "......aaaaaaaaaaaa......",
    ".......aaaaaaaaaa.......",
    "......aaaaaaaaaaaa......",
    ".....aaaaaaaaaaaaaa.....",
    "........................",
    "........................",
    "........................",
  ],
};

function channels(hex: string): number[] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** `hex` moved a share `t` of the way towards `to`. */
export function mix(hex: string, to: string, t: number): string {
  const a = channels(hex);
  const b = channels(to);
  return `#${a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

export const LIGHT = (hex: string) => mix(hex, "#FFFFFF", 0.35);
export const SHADE = (hex: string) => mix(hex, "#000000", 0.35);

function tonesOf(hex: string | undefined): string[] {
  return hex === undefined ? [] : [hex, LIGHT(hex), SHADE(hex)];
}

/** The colour of every pixel after shading: rows of hex values, `undefined` where empty. */
export function shade(map: readonly string[]): (string | undefined)[][] {
  const at = (x: number, y: number) => map[y]?.[x] ?? ".";
  return map.map((row, y) =>
    [...row].map((letter, x) => {
      if (letter === ".") return undefined;
      const base = TONES[letter];
      if (base === undefined) throw new Error(`unknown letter ${letter}`);
      if (OUTSIDE.has(letter)) return base;
      const lit = OUTSIDE.has(at(x, y - 1)) || OUTSIDE.has(at(x - 1, y));
      const dark = OUTSIDE.has(at(x, y + 1)) || OUTSIDE.has(at(x + 1, y));
      if (lit && !dark) return LIGHT(base);
      if (dark && !lit) return SHADE(base);
      return base;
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
  Object.fromEntries((Object.keys(MAPS) as IconName[]).map((name) => [name, Object.freeze(toPaths(shade(MAPS[name])))])) as Record<
    IconName,
    readonly ColourPath[]
  >,
);

/** Tones of the flame and lit glass: the lantern's flame flickers while a scan runs. */
export const FLAME_TONES: ReadonlySet<string> = new Set(["y", "f"].flatMap((l) => tonesOf(TONES[l])));
