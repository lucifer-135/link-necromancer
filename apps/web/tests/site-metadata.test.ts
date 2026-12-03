import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildCsp, config } from "../proxy";
import { PITCH, SITE_METADATA } from "../lib/site-metadata";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(APP, path), "utf8");

describe("page metadata", () => {
  it("uses the product pitch word for word as the description", () => {
    expect(PITCH).toBe("Links die quietly. Link Necromancer shows what the page said when you linked it, and brings it back.");
    expect(SITE_METADATA.title).toBe("Link Necromancer");
    expect(SITE_METADATA.description).toBe(PITCH);
  });

  it("has Open Graph and Twitter card fields for link previews", () => {
    expect(SITE_METADATA.openGraph).toMatchObject({ type: "website", siteName: "Link Necromancer", title: "Link Necromancer", description: PITCH });
    expect(SITE_METADATA.twitter).toMatchObject({ card: "summary_large_image", title: "Link Necromancer", description: PITCH });
  });

  it("hard-codes no web address and leaves the preview image to app/opengraph-image.png", () => {
    expect(JSON.stringify(SITE_METADATA)).not.toMatch(/https?:\/\//);
    expect(SITE_METADATA.metadataBase).toBeUndefined();
    expect(JSON.stringify(SITE_METADATA.openGraph)).not.toContain("images");
    expect(JSON.stringify(SITE_METADATA.twitter)).not.toContain("images");
  });

  it("is the root layout's metadata", () => {
    expect(read("app/layout.tsx")).toMatch(/export const metadata: Metadata = SITE_METADATA;/);
  });
});

describe("app/icon.svg", () => {
  const svg = read("app/icon.svg");
  const theme = read("app/theme.css");
  const token = (name: string) => new RegExp(`--color-${name}:\\s*(#[0-9A-Fa-f]{6})`).exec(theme)?.[1];

  it("exists under the Next.js file convention, so the page links an icon and asks for no /favicon.ico", () => {
    expect(existsSync(join(APP, "app/icon.svg"))).toBe(true);
    expect(existsSync(join(APP, "app/favicon.ico"))).toBe(false);
  });

  it("is a 24 × 24 glyph drawn with round 2 px-style strokes in the theme colours", () => {
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24"/);
    expect(svg).toContain('stroke-linecap="round"');
    expect(svg).toContain('stroke-linejoin="round"');
    const colours = [...svg.matchAll(/#[0-9A-Fa-f]{6}/g)].map((m) => m[0].toUpperCase());
    expect(colours.length).toBeGreaterThan(0);
    const allowed = ["ground", "ghost", "ink"].map((n) => token(n)?.toUpperCase());
    for (const c of colours) expect(allowed).toContain(c);
  });

  it("stays readable at 16 px: strokes at least 2 units of 24, so at least 1.33 px", () => {
    const widths = [...svg.matchAll(/stroke-width="([\d.]+)"/g)].map((m) => Number(m[1]));
    expect(widths.length).toBeGreaterThan(0);
    for (const w of widths) expect(w).toBeGreaterThanOrEqual(2);
  });

  it("holds nothing the content security policy would block, and the policy allows it", () => {
    expect(svg).not.toMatch(/<script|<style|style=|on\w+=|href=|<image|<foreignObject/i);
    const csp = buildCsp("n", false);
    expect(csp).toContain("img-src 'self'");
    expect(csp).toContain("default-src 'self'");
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    expect(matcher.test("/icon.svg")).toBe(true);
  });
});
