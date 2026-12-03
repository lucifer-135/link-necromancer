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

// The night ground: the visited-link purple #551A8B taken down to night, with a panel and a raised step of the same hue.
const DESIGN: Record<string, { hex: string; ratios?: number[]; floor?: number }> = {
  ground: { hex: "#1B1030" },
  panel: { hex: "#231739" },
  raised: { hex: "#2E2147" },
  "gone-bg": { hex: "#33241E" },
  "new-bg": { hex: "#17213F" },
  ink: { hex: "#EEEAF4", ratios: [15.22, 14.13, 12.43, 12.54, 13.36], floor: 4.5 },
  muted: { hex: "#B9B0CB", ratios: [8.71, 8.09, 7.11, 7.18, 7.64], floor: 4.5 },
  then: { hex: "#E8D5AE", ratios: [12.52, 11.62, 10.22, 10.31, 10.98], floor: 4.5 },
  gone: { hex: "#BFA884", ratios: [7.86, 7.3, 6.42, 6.48, 6.9], floor: 4.5 },
  cold: { hex: "#A3C6EA", ratios: [10.16, 9.43, 8.3, 8.37, 8.92], floor: 4.5 },
  rule: { hex: "#8A7BA6", ratios: [4.7, 4.36, 3.84, 3.87, 4.12], floor: 3 },
  focus: { hex: "#F4F4F4", ratios: [16.41, 15.24, 13.4, 13.52, 14.4], floor: 3 },
  "link-night": { hex: "#B3BEFF", ratios: [10.08, 9.36, 8.23, 8.31, 8.84], floor: 4.5 },
  vampire: { hex: "#FF7A7A", ratios: [7.15, 6.64, 5.84, 5.89, 6.27], floor: 4.5 },
  ghost: { hex: "#BCC8DA", ratios: [10.67, 9.91, 8.71, 8.79, 9.36], floor: 4.5 },
  zombie: { hex: "#9FD46E", ratios: [10.41, 9.67, 8.5, 8.58, 9.14], floor: 4.5 },
  wanderer: { hex: "#82B6FF", ratios: [8.67, 8.05, 7.08, 7.14, 7.61], floor: 4.5 },
  alive: { hex: "#F2C14E", ratios: [10.76, 9.99, 8.78, 8.86, 9.44], floor: 4.5 },
  unknown: { hex: "#BBB0CC", ratios: [8.76, 8.14, 7.16, 7.22, 7.69], floor: 4.5 },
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

  it("keeps the ground in the hue of a visited link (#551A8B), very dark", () => {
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
      expect(Math.abs(hue(hex) - hue("#551A8B")), surface).toBeLessThan(12);
      expect(luminance(hex), surface).toBeLessThan(0.04);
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

    it("primary buttons (ground on ink) pass 4.5:1", () => {
      expect(contrast(tokens.get("ground") ?? "", tokens.get("ink") ?? "")).toBeGreaterThanOrEqual(4.5);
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

  it("draws a 2 px focus outline with a 2 px offset", () => {
    const focus = blockAt(css, css.indexOf(":focus-visible")).body;
    expect(focus).toContain("outline: 2px solid var(--color-focus)");
    expect(focus).toContain("outline-offset: 2px");
  });

  it("sets the page ground and ink", () => {
    const html = blockAt(css, css.indexOf("html {")).body;
    expect(html).toContain("background-color: var(--color-ground)");
    expect(html).toContain("color: var(--color-ink)");
  });
});
