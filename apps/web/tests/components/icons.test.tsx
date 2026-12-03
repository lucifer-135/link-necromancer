import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Verdict } from "@link-necromancer/core/pure";
import { VERDICT_PRECEDENCE } from "@link-necromancer/core/pure";
import { LanternMark, lanternSvg } from "../../components/icons/LanternMark";
import { RunsCodeIcon, VERDICT_WORDS, VerdictIcon } from "../../components/icons/VerdictIcon";
import { FLAME_TONES, GRID, ICON_PATHS, ICON_SIZES, LIGHT, MAPS, SHADE, TONES, shade, toPaths } from "../../lib/ui/pixel-icons";

const VERDICTS = [...VERDICT_PRECEDENCE] as Verdict[];
const webDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** The drawing inside the <svg>, without the title. */
function drawing(html: string): string {
  return html.replace(/<svg[^>]*>/, "").replace(/<title>[^<]*<\/title>/, "").replace("</svg>", "");
}

function expectPixelSvg(html: string): void {
  const svg = html.match(/<svg[^>]*>/)?.[0] ?? "";
  expect(svg).toContain(`viewBox="0 0 ${GRID} ${GRID}"`);
  expect(svg).toContain('shape-rendering="crispEdges"');
  const fills = [...drawing(html).matchAll(/<path[^>]*fill="([^"]*)"/g)].map((m) => m[1]);
  expect(fills.length).toBeGreaterThan(1);
  // One path per colour.
  expect(new Set(fills).size).toBe(fills.length);
  expect(html).not.toMatch(/stroke|gradient|filter|style=/);
}

describe("pixel maps", () => {
  it.each(Object.keys(MAPS))("%s is 24 rows of 24 known letters", (name) => {
    const map = MAPS[name as keyof typeof MAPS];
    expect(map).toHaveLength(GRID);
    for (const row of map) {
      expect(row).toHaveLength(GRID);
      for (const letter of row) if (letter !== ".") expect(TONES[letter], letter).toBeDefined();
    }
  });

  it("lights edges facing up and left and shades edges facing down and right", () => {
    const px = shade(["....", ".ww.", ".ww.", "...."]);
    expect(px[1][1]).toBe(LIGHT(TONES.w));
    expect(px[2][2]).toBe(SHADE(TONES.w));
    // Lit from above but shaded from the right: both, so the base tone.
    expect(px[1][2]).toBe(TONES.w);
    expect(px[0][0]).toBeUndefined();
  });

  it("treats holes as outside, so a carved eye has a lit lower wall", () => {
    const px = shade(["wwww", "wwww", "weww", "wwww", "wwww"]);
    expect(px[2][1]).toBe(TONES.e);
    expect(px[3][1]).toBe(LIGHT(TONES.w));
    expect(px[1][1]).toBe(SHADE(TONES.w));
  });

  it("merges a row of one colour into one rectangle and groups each colour into one path", () => {
    expect(toPaths([["#000000", "#000000", undefined, "#FFFFFF"], ["#000000", undefined, undefined, undefined]])).toEqual([
      { fill: "#000000", d: "M0 0h2v1h-2zM0 1h1v1h-1z" },
      { fill: "#FFFFFF", d: "M3 0h1v1h-1z" },
    ]);
  });

  it("computes the paths once, when the module loads", () => {
    expect(Object.isFrozen(ICON_PATHS)).toBe(true);
    expect(Object.keys(ICON_PATHS).sort()).toEqual(["alive", "ghost", "lantern", "skull", "unknown", "vampire", "wanderer", "zombie"]);
  });

  it("shows icons only at whole multiples of the grid", () => {
    expect([...ICON_SIZES]).toEqual([24, 48, 72, 96]);
  });
});

describe("VerdictIcon", () => {
  it("draws one distinct icon per verdict", () => {
    const drawings = VERDICTS.map((v) => drawing(renderToStaticMarkup(<VerdictIcon verdict={v} />)));
    expect(new Set(drawings).size).toBe(VERDICTS.length);
  });

  it.each(VERDICTS)("%s is a crisp pixel drawing in its own colours", (verdict) => {
    expectPixelSvg(renderToStaticMarkup(<VerdictIcon verdict={verdict} />));
  });

  it.each(VERDICTS)("%s beside its word is hidden from assistive technology", (verdict) => {
    const html = renderToStaticMarkup(<VerdictIcon verdict={verdict} />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('focusable="false"');
    expect(html).not.toContain("role=");
    expect(html).not.toContain("<title>");
  });

  it.each(VERDICTS)("%s standalone is an image named by its title", (verdict) => {
    const html = renderToStaticMarkup(<VerdictIcon verdict={verdict} standalone />);
    expect(html).toContain('role="img"');
    expect(html).not.toContain("aria-hidden");
    expect(html).toContain(`<title>${VERDICT_WORDS[verdict]}</title>`);
    expect(html.indexOf("<title>")).toBeLessThan(html.indexOf("<path"));
  });

  it("takes a custom title as text, escaped", () => {
    const html = renderToStaticMarkup(<VerdictIcon verdict="ghost" standalone title={'<b>"x"</b>'} />);
    expect(html).toContain("<title>&lt;b&gt;&quot;x&quot;&lt;/b&gt;</title>");
  });

  it("renders at 24 px by default and passes a class through", () => {
    const html = renderToStaticMarkup(<VerdictIcon verdict="alive" className="shrink-0" />);
    expect(html).toContain('width="24"');
    expect(html).toContain('height="24"');
    expect(html).toContain('class="shrink-0"');
    expect(renderToStaticMarkup(<VerdictIcon verdict="alive" size={48} />)).toContain('width="48"');
  });

  it("has a word for every verdict", () => {
    expect(VERDICT_WORDS).toEqual({
      vampire: "Vampire",
      ghost: "Ghost",
      zombie: "Zombie",
      wanderer: "Wanderer",
      alive: "Alive",
      unknown: "Unknown",
    });
  });
});

describe("RunsCodeIcon", () => {
  it("is a skull, different from every verdict icon", () => {
    const html = renderToStaticMarkup(<RunsCodeIcon />);
    expectPixelSvg(html);
    for (const v of VERDICTS) expect(drawing(html)).not.toBe(drawing(renderToStaticMarkup(<VerdictIcon verdict={v} />)));
  });

  it("is hidden beside its words and named when standalone", () => {
    expect(renderToStaticMarkup(<RunsCodeIcon />)).toContain('aria-hidden="true"');
    const alone = renderToStaticMarkup(<RunsCodeIcon standalone />);
    expect(alone).toContain('role="img"');
    expect(alone).toContain("<title>Runs code</title>");
  });
});

describe("LanternMark", () => {
  it("is the pixel lantern", () => {
    const html = renderToStaticMarkup(<LanternMark />);
    expectPixelSvg(html);
    expect(html).toContain('data-icon="lantern"');
    expect(html).toContain('aria-hidden="true"');
  });

  it("flickers only its flame, and only when asked", () => {
    expect(renderToStaticMarkup(<LanternMark />)).not.toContain("lantern-flicker");
    const html = renderToStaticMarkup(<LanternMark flicker />);
    const flickering = [...html.matchAll(/<path[^>]*fill="([^"]*)"[^>]*class="lantern-flicker"/g)].map((m) => m[1]);
    expect(flickering.length).toBeGreaterThan(0);
    for (const fill of flickering) expect(FLAME_TONES.has(fill), fill).toBe(true);
  });

  it("is the favicon, drawn from the same paths on a ground square", () => {
    const icon = readFileSync(join(webDir, "app/icon.svg"), "utf8");
    expect(icon.trim()).toBe(lanternSvg().trim());
    expect(icon).toContain('shape-rendering="crispEdges"');
    for (const p of ICON_PATHS.lantern) expect(icon).toContain(`fill="${p.fill}" d="${p.d}"`);
  });
});
