import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "../app");
const theme = readFileSync(join(appDir, "theme.css"), "utf8");
const globals = readFileSync(join(appDir, "globals.css"), "utf8");

// Every regex in these helpers is single-pass with no nested quantifiers.
function stripComments(css: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    if (css.startsWith("/*", i)) {
      const end = css.indexOf("*/", i + 2);
      i = end === -1 ? css.length : end + 2;
    } else {
      out += css[i];
      i += 1;
    }
  }
  return out;
}

function colorTokens(css: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const m of css.matchAll(/--color-([a-z-]+):\s*(#[0-9A-Fa-f]{6})\s*;/g)) tokens.set(m[1], m[2].toUpperCase());
  return tokens;
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The body of the block opened by the first `{` at or after `start`. */
function blockAt(css: string, start: number): { body: string; end: number } {
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return { body: css.slice(open + 1, i), end: i + 1 };
    }
  }
  throw new Error("unbalanced braces");
}

const SURFACES = ["ground", "panel", "raised", "gone-bg", "new-bg"] as const;

// A warm near-black ground in front of the wall, with a solid field (panel) and a raised step.
const DESIGN: Record<string, { hex: string; ratios?: number[]; floor?: number }> = {
  ground: { hex: "#100B09" },
  panel: { hex: "#1B130E" },
  raised: { hex: "#2A1E16" },
  "gone-bg": { hex: "#2E1D15" },
  "new-bg": { hex: "#132034" },
  ink: { hex: "#F5ECDC", ratios: [16.68, 15.63, 13.83, 13.75, 13.95], floor: 4.5 },
  muted: { hex: "#C9B79C", ratios: [10, 9.37, 8.29, 8.24, 8.36], floor: 4.5 },
  then: { hex: "#E8D5AE", ratios: [13.56, 12.7, 11.24, 11.18, 11.34], floor: 4.5 },
  gone: { hex: "#BFA884", ratios: [8.52, 7.98, 7.06, 7.02, 7.13], floor: 4.5 },
  cold: { hex: "#A3C6EA", ratios: [11.01, 10.32, 9.12, 9.08, 9.21], floor: 4.5 },
  rule: { hex: "#7F6A4C", ratios: [3.79, 3.55, 3.14, 3.12, 3.17], floor: 3 },
  lamp: { hex: "#F6B948", ratios: [11.13, 10.43, 9.22, 9.17, 9.31], floor: 4.5 },
  "link-night": { hex: "#B3BEFF", ratios: [10.92, 10.23, 9.05, 9, 9.13], floor: 4.5 },
  // The wall's lines: decoration behind the page, never text to read; bright, and faint under text through the wall's mask.
  wall: { hex: "#D9A75F" },
  vampire: { hex: "#FF6B4E", ratios: [6.95, 6.51, 5.76, 5.73, 5.81], floor: 4.5 },
  ghost: { hex: "#EDE3D0", ratios: [15.36, 14.4, 12.73, 12.67, 12.85], floor: 4.5 },
  zombie: { hex: "#A8CC5A", ratios: [10.66, 9.99, 8.84, 8.79, 8.92], floor: 4.5 },
  wanderer: { hex: "#9FC0E8", ratios: [10.41, 9.75, 8.63, 8.58, 8.71], floor: 4.5 },
  alive: { hex: "#F2C14E", ratios: [11.65, 10.92, 9.66, 9.61, 9.75], floor: 4.5 },
  unknown: { hex: "#A89880", ratios: [6.95, 6.52, 5.76, 5.73, 5.82], floor: 4.5 },
};

// The white page of the landing wipe: text and links on paper, the browser's own link blue.
const PAPER: Record<string, { hex: string; ratio?: number; floor?: number }> = {
  paper: { hex: "#FFFFFF" },
  // Background of passages no longer on the archived page, on paper
  "paper-gone-bg": { hex: "#F4EAD5" },
  "paper-ink": { hex: "#14121A", ratio: 18.56, floor: 4.5 },
  "paper-muted": { hex: "#5B5866", ratio: 6.92, floor: 4.5 },
  link: { hex: "#0000EE", ratio: 9.4, floor: 4.5 },
};

const tokens = colorTokens(stripComments(theme));

describe("colour tokens", () => {
  it("defines exactly the design tokens with the design values", () => {
    expect([...tokens.keys()].sort()).toEqual([...Object.keys(DESIGN), ...Object.keys(PAPER)].sort());
    for (const [name, { hex }] of Object.entries({ ...DESIGN, ...PAPER })) expect(tokens.get(name), name).toBe(hex);
  });

  it("keeps the ground warm and nearly black", () => {
    const hue = (hex: string) => {
      const n = Number.parseInt(hex.slice(1), 16);
      const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const d = max - min;
      const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      return (h * 60 + 360) % 360;
    };
    for (const surface of ["ground", "panel", "raised"]) {
      const hex = tokens.get(surface) ?? "";
      expect(hue(hex), surface).toBeGreaterThan(10);
      expect(hue(hex), surface).toBeLessThan(40);
      expect(luminance(hex), surface).toBeLessThan(0.02);
    }
  });

  describe("text on the white page", () => {
    for (const [name, spec] of Object.entries(PAPER)) {
      if (spec.ratio === undefined) continue;
      it(`${name} meets ${spec.floor}:1 on paper and matches the design table`, () => {
        const ratio = contrast(tokens.get(name) ?? "", tokens.get("paper") ?? "");
        expect(ratio).toBeGreaterThanOrEqual(spec.floor ?? 4.5);
        expect(Math.abs(ratio - (spec.ratio ?? 0))).toBeLessThan(0.01);
      });
    }
  });

  it("keeps the text and links of the white page readable on its marked passages, and its focus ring visible", () => {
    const bg = tokens.get("paper-gone-bg") ?? "";
    for (const name of ["paper-ink", "paper-muted", "link"]) expect(contrast(tokens.get(name) ?? "", bg), `${name} on paper-gone-bg`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens.get("paper-ink") ?? "", tokens.get("paper") ?? "")).toBeGreaterThanOrEqual(3);
    expect(contrast(tokens.get("paper-ink") ?? "", bg)).toBeGreaterThanOrEqual(3);
  });

  it("drops the default Tailwind palette so only these tokens exist", () => {
    expect(stripComments(theme)).toMatch(/--color-\*:\s*initial\s*;/);
  });

  describe("property 23: contrast floor", () => {
    for (const [name, spec] of Object.entries(DESIGN)) {
      if (!spec.ratios) continue;
      it(`${name} meets ${spec.floor}:1 on every surface and matches the design table`, () => {
        SURFACES.forEach((surface, i) => {
          const ratio = contrast(tokens.get(name) ?? "", tokens.get(surface) ?? "");
          expect(ratio, `${name} on ${surface}`).toBeGreaterThanOrEqual(spec.floor ?? 4.5);
          expect(Math.abs(ratio - (spec.ratios ?? [])[i]), `${name} on ${surface}`).toBeLessThan(0.01);
        });
      });
    }

    it("primary buttons (ground on lamp) pass 4.5:1", () => {
      expect(contrast(tokens.get("ground") ?? "", tokens.get("lamp") ?? "")).toBeGreaterThanOrEqual(4.5);
    });
  });
});

describe("type scale", () => {
  const css = stripComments(theme);
  it.each([
    ["xs", "0.8125rem", "1.4"],
    ["sm", "0.875rem", "1.5"],
    ["base", "1rem", "1.5"],
    ["quote", "1.125rem", "1.65"],
    ["lg", "1.25rem", "1.4"],
    ["xl", "1.5625rem", "1.3"],
  ])("text-%s is %s / %s", (name, size, lineHeight) => {
    expect(css).toContain(`--text-${name}: ${size};`);
    expect(css).toContain(`--text-${name}--line-height: ${lineHeight};`);
  });

  it("sets 600 weight on the sentence and title steps", () => {
    expect(css).toContain("--text-lg--font-weight: 600;");
    expect(css).toContain("--text-xl--font-weight: 600;");
  });

  it("drops the default type scale", () => {
    expect(css).toMatch(/--text-\*:\s*initial\s*;/);
  });

  it("limits quoted text to 68 characters per line", () => {
    expect(css).toContain("--container-quote: 68ch;");
  });
});

describe("run styles and motion", () => {
  const css = stripComments(theme);

  it("globals.css imports theme.css right after tailwindcss", () => {
    const lines = stripComments(globals)
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "");
    expect(lines.slice(0, 2)).toEqual(['@import "tailwindcss";', '@import "./theme.css";']);
  });

  it("defaults the gone-run colours to the dark ones and switches them on paper", () => {
    const root = blockAt(css, css.indexOf(":root {")).body;
    for (const v of ["--run-from: var(--color-then)", "--run-to: var(--color-gone)", "--run-bg: var(--color-gone-bg)", "--run-line: var(--color-rule)"]) expect(root).toContain(v);
    const paper = blockAt(css, css.indexOf(".on-paper {")).body;
    for (const v of ["--run-from: var(--color-paper-ink)", "--run-to: var(--color-paper-muted)", "--run-bg: var(--color-paper-gone-bg)", "--run-line: var(--color-paper-muted)"]) expect(paper).toContain(v);
    expect(blockAt(css, css.indexOf(".on-paper :focus-visible")).body).toContain("outline-color: var(--color-paper-ink)");
  });

  it("styles gone and new runs with colour, background and underline", () => {
    const gone = blockAt(css, css.indexOf(".run-gone")).body;
    expect(gone).toContain("color: var(--run-to)");
    expect(gone).toContain("background-color: var(--run-bg)");
    expect(gone).toContain("text-decoration-line: underline");
    expect(gone).toContain("text-decoration-style: dashed");
    expect(gone).toContain("text-decoration-color: var(--run-line)");

    const fresh = blockAt(css, css.indexOf(".run-new")).body;
    expect(fresh).toContain("color: var(--color-cold)");
    expect(fresh).toContain("background-color: var(--color-new-bg)");
    expect(fresh).toContain("text-decoration-style: solid");
    expect(fresh).not.toContain("animation");
  });

  it("fades from then to gone over 500 ms, once", () => {
    const frames = blockAt(css, css.indexOf("@keyframes fade-to-gone")).body;
    expect(frames.replace(/\s+/g, " ")).toContain("from { color: var(--run-from); } to { color: var(--run-to); }");
  });

  it("runs the fade only inside prefers-reduced-motion: no-preference", () => {
    const mediaStart = css.indexOf("@media (prefers-reduced-motion: no-preference)");
    expect(mediaStart).toBeGreaterThan(-1);
    const media = blockAt(css, mediaStart);
    expect(media.body).toContain("animation: fade-to-gone 500ms ease-out 1 both;");

    const outside = css.slice(0, mediaStart) + css.slice(media.end);
    expect(outside).not.toMatch(/animation/);
    expect(media.body.match(/animation/g)?.length).toBe(1);
  });

  it("starts the landing wipe in the dark only when script runs and motion is allowed; otherwise it stands in the middle", () => {
    const css = stripComments(globals);
    const base = blockAt(css, css.indexOf(".time-wipe {")).body;
    expect(base).toContain("--cut: 50%");
    const mediaStart = css.indexOf("@media (scripting: enabled) and (prefers-reduced-motion: no-preference)");
    expect(mediaStart).toBeGreaterThan(-1);
    const media = blockAt(css, mediaStart).body;
    expect(media).toMatch(/\.time-wipe\[data-intro="pending"\]\s*\{\s*--cut:\s*0%;?\s*\}/);
    expect(css.match(/--cut:\s*0%/g)?.length).toBe(1);
  });

  it("has no transition or other animation in theme.css or globals.css", () => {
    for (const css2 of [stripComments(theme), stripComments(globals)]) {
      expect(css2).not.toMatch(/transition/);
      const animations = [...css2.matchAll(/animation[a-z-]*\s*:\s*([^;]+);/g)].map((m) => m[1].trim());
      expect(animations.every((a) => a.startsWith("fade-to-gone "))).toBe(true);
    }
  });

  it("uses no gradients, shadows, blur or glow", () => {
    for (const css2 of [stripComments(theme), stripComments(globals)]) {
      expect(css2).not.toMatch(/gradient|shadow|blur|backdrop-filter|filter:/);
    }
  });

  it("draws a 2 px lamp focus outline with a 2 px offset", () => {
    const focus = blockAt(css, css.indexOf(":focus-visible")).body;
    expect(focus).toContain("outline: 2px solid var(--color-lamp)");
    expect(focus).toContain("outline-offset: 2px");
  });

  it("sets the page ground and ink", () => {
    const html = blockAt(css, css.indexOf("html {")).body;
    expect(html).toContain("background-color: var(--color-ground)");
    expect(html).toContain("color: var(--color-ink)");
  });
});

describe("the lantern's light (app/lantern.css)", () => {
  const lantern = stripComments(readFileSync(join(appDir, "lantern.css"), "utf8"));
  const rgb = (hex: string) => {
    const n = Number.parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const hex = (c: number[]) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
  /** `top` at `alpha` over `bottom`, in sRGB as a browser blends it. */
  const over = (top: string, alpha: number, bottom: string) => hex(rgb(bottom).map((b, i) => b * (1 - alpha) + rgb(top)[i] * alpha));

  const ground = tokens.get("ground") ?? "";
  const wall = tokens.get("wall") ?? "";
  const body = (selector: string) => blockAt(lantern, lantern.indexOf(`${selector} {`)).body;
  /** The light's colour stops of the prototype, in the order they are drawn. */
  const LIGHT_STOPS =
    "radial-gradient(circle closest-side, rgb(255 176 64 / 0.2) 0, rgb(150 84 24 / 0.16) 4.2%, rgb(40 22 12 / 0.6) 9.5%, rgb(16 11 9 / 0.93) 15%, rgb(16 11 9 / 0.965) 22%, rgb(16 11 9 / 0.97) 100%)";
  const warm = (css: string) => [...css.matchAll(/rgb\(255 176 64 \/ ([\d.]+)\)/g)].map((m) => Number(m[1]));
  /** Under the text of the first screen the wall stands at 28%; the brightest spot has the light's centre and its tint over it. */
  const faintWall = over(wall, 0.28, ground);
  const brightestUnderText = over("#FFB040", Math.max(...warm(body(".lantern-tint"))), over("#FFB040", Math.max(...warm(body(".lantern-dark"))), faintWall));

  it("is imported after the theme", () => {
    const lines = stripComments(globals)
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "");
    expect(lines.slice(0, 3)).toEqual(['@import "tailwindcss";', '@import "./theme.css";', '@import "./lantern.css";']);
  });

  it("draws the light as wide as the prototype: its stops on a 360vmax square", () => {
    const dark = body(".lantern-dark");
    expect(dark).toContain(`background: ${LIGHT_STOPS};`);
    expect(dark).toContain("width: 360vmax");
    expect(dark).toContain("height: 360vmax");
    expect(dark).toContain("left: -180vmax");
    expect(dark).toContain("top: -180vmax");
  });

  it("flickers with a faint warm tint", () => {
    expect(warm(body(".lantern-tint")).length).toBeGreaterThan(0);
    expect(Math.max(...warm(body(".lantern-tint")))).toBeLessThanOrEqual(0.08);
  });

  it("sets the wall bright and large, like the prototype", () => {
    expect(wall).toBe("#D9A75F");
    const w = body(".wall");
    expect(w).toContain("color: var(--color-wall)");
    expect(w).toContain("font-family: var(--font-fell)");
    expect(w).toContain("white-space: nowrap");
    expect(w).toContain("line-height: 1;");
    expect(body(".wall-line")).toContain("position: absolute");
    expect(body(".wall s")).toContain("text-decoration-thickness: 2px");
  });

  it("makes the wall faint under the first screen's text with a mask: 28% to 45% of the width, full at 72%", () => {
    expect(body('.wall[data-mode="landing"]')).toContain(
      "mask-image: linear-gradient(to right, rgb(0 0 0 / 0.28) 0, rgb(0 0 0 / 0.28) 45%, rgb(0 0 0) 72%)",
    );
    const narrow = lantern.indexOf("@media (max-width: 1023.98px)");
    expect(narrow).toBeGreaterThan(-1);
    const media = blockAt(lantern, narrow).body;
    const rule = blockAt(media, media.indexOf('.wall[data-mode="landing"]')).body;
    expect(rule).toContain("mask-image: none");
    expect(rule).toContain("opacity: 0.28");
  });

  it("keeps text readable against the brightest lit wall at 28%", () => {
    expect(contrast(tokens.get("ink") ?? "", brightestUnderText)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens.get("lamp") ?? "", brightestUnderText)).toBeGreaterThanOrEqual(3);
    // At full strength the lit wall is too bright for text: that is why the mask is there.
    expect(contrast(tokens.get("ink") ?? "", over("#FFB040", 0.2, wall))).toBeLessThan(4.5);
  });

  it("keeps the faint wall darker than any text token", () => {
    expect(contrast(faintWall, ground)).toBeGreaterThan(1.5);
    for (const name of ["ink", "muted", "then", "gone"]) expect(luminance(faintWall)).toBeLessThan(luminance(tokens.get(name) ?? ""));
  });

  it("gives every plate the ground and soft edges of the ground, so no rectangle is cut out of the wall", () => {
    const plate = body(".plate");
    expect(plate).toContain("background-color: var(--color-ground)");
    const shadow = /box-shadow: 0 0 (\d+)px (\d+)px var\(--color-ground\);/.exec(body(".plate::before"));
    expect(shadow).not.toBeNull();
    expect(Number(shadow?.[1])).toBeGreaterThanOrEqual(40);
    expect(Number(shadow?.[2])).toBeGreaterThanOrEqual(24);
  });

  it("draws the soft edge of a plate under the page's content, so it darkens only the wall and the figure, never an icon or a word", () => {
    // A shadow on the plate itself paints over the blocks before it (the icons ending the first screen).
    expect(body(".plate")).not.toMatch(/shadow/);
    expect(body(".plate")).toContain("position: relative");
    const edge = body(".plate::before");
    for (const d of ['content: ""', "position: absolute", "inset: 0", "z-index: -1", "pointer-events: none"]) expect(edge, d).toContain(d);
    // The pseudo-element follows the dark layer (also -1) in the document, so it paints above the dark layer, the figure and the wall.
    expect(body(".lantern-dark")).toContain("z-index: -1");
    expect(body(".lantern-figure")).toContain("z-index: -2");
    expect(body(".wall")).toContain("z-index: -3");
  });

  describe("the ground of text", () => {
    const rule = body(".ground-text");
    const shadows = rule
      .replace(/^[\s\S]*?text-shadow:/, "")
      .replace(/;[\s\S]*$/, "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
    const blurs = shadows.map((s) => Number(/^0 0 (\d+)px var\(--color-ground\)$/.exec(s)?.[1] ?? Number.NaN));

    /** The share of the ground a stroke of this width sees from the shadows at its centre: each shadow is the glyph blurred by a Gaussian of sigma = blur / 2. */
    const coverage = (stroke: number) => 1 - blurs.reduce((rest, b) => rest * (1 - Math.min(1, stroke / ((b / 2) * Math.sqrt(2 * Math.PI)))), 1);
    /** The brightest the wall gets behind text: full strength under the light's centre, with its tint over it. */
    const litWall = over("#FFB040", Math.max(...warm(body(".lantern-tint"))), over("#FFB040", Math.max(...warm(body(".lantern-dark"))), wall));

    it("is several soft shadows in the ground colour with no offset, so the ground has no edge to see", () => {
      expect(shadows.length).toBeGreaterThanOrEqual(6);
      for (const [i, s] of shadows.entries()) expect(Number.isFinite(blurs[i]), s).toBe(true);
      expect(Math.min(...blurs)).toBeGreaterThanOrEqual(2);
      // Sorted from the tightest to the widest, the widest not much larger than the words, so the wall stays visible between them.
      expect([...blurs].sort((a, b) => a - b)).toEqual(blurs);
      expect(Math.max(...blurs)).toBeLessThanOrEqual(48);
      expect(Math.max(...blurs)).toBeGreaterThanOrEqual(24);
    });

    it("holds the ink at 4.5 : 1 against the brightest lit wall, as the pitch, the header link and the names beside the icons need", () => {
      // Without the ground the lit wall is too bright for text.
      expect(contrast(tokens.get("ink") ?? "", litWall)).toBeLessThan(4.5);
      // A 2 px stroke is the thinnest the three texts have.
      for (const stroke of [2, 3]) {
        const lit = over(ground, coverage(stroke), litWall);
        expect(contrast(tokens.get("ink") ?? "", lit), `stroke ${stroke}`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it("is declared once and does not blur, move or animate anything", () => {
      expect(rule).not.toMatch(/animation|transition|filter|backdrop/);
      expect(lantern.match(/text-shadow/g)).toHaveLength(1);
    });
  });

  it("draws gradients only in the dark layer, its tint and the wall's mask", () => {
    const rules = [...lantern.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    for (const [, selector, b] of rules) {
      if (!/gradient/.test(b)) continue;
      expect(selector.trim(), selector).toMatch(/^\.(?:lantern-(?:dark|tint)|wall)\b/);
    }
    expect(lantern).toMatch(/radial-gradient/);
  });

  it("moves the light by transform only and darkens the scan page more", () => {
    const dark = body(".lantern-dark");
    expect(dark).toContain("transform: translate3d(var(--light-x), var(--light-y), 0)");
    expect(dark).toContain("pointer-events: none");
    expect(dark).toContain("position: fixed");
    const alphas = (b: string) => [...b.matchAll(/rgb\(16 11 9 \/ ([\d.]+)\)/g)].map((m) => Number(m[1]));
    const reading = body('.lantern-dark[data-mode="reading"]');
    expect(Math.max(...alphas(reading))).toBeGreaterThan(Math.max(...alphas(dark)));
  });

  it("flickers and blinks only with motion allowed: the flame by opacity, the eyes by transform", () => {
    const mediaStart = lantern.indexOf("@media (prefers-reduced-motion: no-preference)");
    expect(mediaStart).toBeGreaterThan(-1);
    const media = blockAt(lantern, mediaStart);
    expect(media.body).toMatch(/animation: lantern-flicker /);
    expect(blockAt(media.body, media.body.indexOf(".figure-eye {")).body).toMatch(/animation: eye-blink [\d.]+s [^;]*infinite;/);
    const outside = lantern.slice(0, mediaStart) + lantern.slice(media.end);
    expect(outside.replace(/@keyframes (?:lantern-flicker|eye-blink)/g, "")).not.toMatch(/animation/);
    const properties = (name: string) => [...blockAt(lantern, lantern.indexOf(`@keyframes ${name}`)).body.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
    expect(new Set(properties("lantern-flicker"))).toEqual(new Set(["opacity"]));
    expect(new Set(properties("eye-blink"))).toEqual(new Set(["transform"]));
    // The plate's soft edge and the ground of text are the only shadows, both in the ground colour; nothing blurs or moves.
    const without = (css: string, selector: string) => {
      const at = css.indexOf(`${selector} {`);
      return css.slice(0, at) + css.slice(blockAt(css, at).end);
    };
    const rest = without(without(lantern, ".plate::before"), ".ground-text");
    expect(rest).not.toMatch(/transition|shadow|blur|filter:/);
  });

  it("closes the eyes for a moment every few seconds: open for most of the cycle", () => {
    const cycle = Number(/animation: eye-blink ([\d.]+)s /.exec(lantern)?.[1]);
    expect(cycle).toBeGreaterThanOrEqual(3);
    expect(cycle).toBeLessThanOrEqual(8);
    const frames = blockAt(lantern, lantern.indexOf("@keyframes eye-blink")).body;
    const steps = [...frames.matchAll(/([\d.%, ]+)\{([^{}]*)\}/g)].map((m) => ({ at: m[1].trim(), body: m[2] }));
    const closed = steps.filter((s) => /scaleY\(0(?:\.\d+)?\)/.test(s.body));
    expect(closed.length).toBeGreaterThan(0);
    const open = steps.find((s) => /scaleY\(1\)/.test(s.body));
    expect(open?.at).toMatch(/^0%/);
  });
  it("keeps the wall and the figure out of the pointer's way and out of selection", () => {
    const w = body(".wall");
    expect(w).toContain("pointer-events: none");
    expect(w).toContain("user-select: none");
    const figure = body(".lantern-figure");
    expect(figure).toContain("pointer-events: none");
    expect(figure).toContain("position: absolute");
    expect(figure).toContain("z-index: -2");
  });

  it("draws the figure of the prototype: near black, with two eyes in the lamp colour", () => {
    expect(body(".figure-body")).toContain("fill: #050302");
    expect(body(".figure-eye")).toContain("fill: var(--color-lamp)");
    expect(body(".figure-pos")).toContain("opacity: 0");
    expect(body(".figure-pos[data-current]")).toContain("opacity: 1");
  });

  it("draws the eyes in a layer of their own above the dark layer and below every word and icon, so they are always seen", () => {
    const eyes = body(".lantern-eyes");
    for (const d of ["position: absolute", "inset: 0", "z-index: -1", "pointer-events: none"]) expect(eyes, d).toContain(d);
    // Not inside the figure's layer (-2, under the dark layer), and never above the page's own blocks (z-index 0 and up).
    expect(body(".lantern-figure")).toContain("z-index: -2");
    expect(body(".eye-pos")).toContain("opacity: 0");
    expect(body(".eye-pos[data-current]")).toContain("opacity: 1");
    expect(body(".figure-eye")).toContain("transform-box: fill-box");
    expect(body(".figure-eye")).toContain("transform-origin: center");
  });

  it("takes the figure and its eyes away together when a scan starts", () => {
    expect(lantern).toMatch(/\.lantern-figure\[data-gone\] \.figure-pos,\s*\.lantern-eyes\[data-gone\] \.eye-pos \{[^}]*opacity: 0/);
  });
});

