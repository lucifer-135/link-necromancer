import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "../app");
const theme = readFileSync(join(appDir, "theme.css"), "utf8");
const globals = readFileSync(join(appDir, "globals.css"), "utf8");

// ── Helpers (all regexes are single-pass with no nested quantifiers) ────────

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

// ── The design table (design.md, Colour tokens) ─────────────────────────────

const SURFACES = ["ground", "panel", "raised", "gone-bg", "new-bg"] as const;

const DESIGN: Record<string, { hex: string; ratios?: number[]; floor?: number }> = {
  ground: { hex: "#0F1113" },
  panel: { hex: "#15181C" },
  raised: { hex: "#1E2227" },
  "gone-bg": { hex: "#2A2419" },
  "new-bg": { hex: "#14222E" },
  ink: { hex: "#E6E4DF", ratios: [14.89, 14.01, 12.58, 12.11, 12.73], floor: 4.5 },
  muted: { hex: "#A7ABB1", ratios: [8.2, 7.72, 6.93, 6.67, 7.01], floor: 4.5 },
  then: { hex: "#E8D5AE", ratios: [13.12, 12.35, 11.09, 10.67, 11.22], floor: 4.5 },
  gone: { hex: "#B8A27E", ratios: [7.67, 7.21, 6.48, 6.23, 6.55], floor: 4.5 },
  cold: { hex: "#9CC3E6", ratios: [10.24, 9.63, 8.65, 8.33, 8.75], floor: 4.5 },
  rule: { hex: "#69727C", ratios: [3.87, 3.65, 3.27, 3.15, 3.31], floor: 3 },
  focus: { hex: "#F4F4F4", ratios: [17.2, 16.19, 14.54, 13.99, 14.71], floor: 3 },
  vampire: { hex: "#FF7A7A", ratios: [7.49, 7.05, 6.33, 6.09, 6.41], floor: 4.5 },
  ghost: { hex: "#BCC8DA", ratios: [11.18, 10.53, 9.45, 9.09, 9.56], floor: 4.5 },
  zombie: { hex: "#9FD46E", ratios: [10.92, 10.27, 9.23, 8.88, 9.33], floor: 4.5 },
  wanderer: { hex: "#82B6FF", ratios: [9.09, 8.55, 7.68, 7.39, 7.77], floor: 4.5 },
  alive: { hex: "#F2C14E", ratios: [11.27, 10.61, 9.53, 9.17, 9.64], floor: 4.5 },
  unknown: { hex: "#BBB0CC", ratios: [9.19, 8.64, 7.76, 7.47, 7.85], floor: 4.5 },
};

const tokens = colorTokens(stripComments(theme));

describe("colour tokens", () => {
  it("defines exactly the design tokens with the design values", () => {
    expect([...tokens.keys()].sort()).toEqual(Object.keys(DESIGN).sort());
    for (const [name, { hex }] of Object.entries(DESIGN)) expect(tokens.get(name), name).toBe(hex);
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

  it("styles gone and new runs with colour, background and underline", () => {
    const gone = blockAt(css, css.indexOf(".run-gone")).body;
    expect(gone).toContain("color: var(--color-gone)");
    expect(gone).toContain("background-color: var(--color-gone-bg)");
    expect(gone).toContain("text-decoration-line: underline");
    expect(gone).toContain("text-decoration-style: dashed");
    expect(gone).toContain("text-decoration-color: var(--color-rule)");

    const fresh = blockAt(css, css.indexOf(".run-new")).body;
    expect(fresh).toContain("color: var(--color-cold)");
    expect(fresh).toContain("background-color: var(--color-new-bg)");
    expect(fresh).toContain("text-decoration-style: solid");
    expect(fresh).not.toContain("animation");
  });

  it("fades from then to gone over 500 ms, once", () => {
    const frames = blockAt(css, css.indexOf("@keyframes fade-to-gone")).body;
    expect(frames.replace(/\s+/g, " ")).toContain("from { color: var(--color-then); } to { color: var(--color-gone); }");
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
