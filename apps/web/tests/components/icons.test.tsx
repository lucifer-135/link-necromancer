import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Verdict } from "@link-necromancer/core/pure";
import { VERDICT_PRECEDENCE } from "@link-necromancer/core/pure";
import { VERDICT_WORDS, VerdictIcon } from "../../components/icons/VerdictIcon";

const VERDICTS = [...VERDICT_PRECEDENCE] as Verdict[];

/** The drawing inside the <svg>, without the title. */
function drawing(html: string): string {
  return html.replace(/<svg[^>]*>/, "").replace(/<title>[^<]*<\/title>/, "").replace("</svg>", "");
}

describe("VerdictIcon", () => {
  it("draws one distinct icon per verdict", () => {
    const drawings = VERDICTS.map((v) => drawing(renderToStaticMarkup(<VerdictIcon verdict={v} />)));
    for (const d of drawings) expect(d.length).toBeGreaterThan(0);
    expect(new Set(drawings).size).toBe(VERDICTS.length);
  });

  it.each(VERDICTS)("%s uses a 24 × 24 viewBox, currentColor and a 2 px round stroke", (verdict) => {
    const html = renderToStaticMarkup(<VerdictIcon verdict={verdict} />);
    const svg = html.match(/<svg[^>]*>/)?.[0] ?? "";
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain('stroke="currentColor"');
    expect(svg).toContain('fill="none"');
    expect(svg).toContain('stroke-width="2"');
    expect(svg).toContain('stroke-linecap="round"');
    expect(svg).toContain('stroke-linejoin="round"');
    // No fixed colour anywhere: every paint is currentColor or none.
    for (const m of html.matchAll(/(?:fill|stroke)="([^"]*)"/g)) expect(["currentColor", "none"]).toContain(m[1]);
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,6}|rgb\(|gradient|filter|style=/);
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
    expect(html.indexOf("<title>")).toBeLessThan(html.indexOf("<path") === -1 ? html.indexOf("<circle") : html.indexOf("<path"));
  });

  it("takes a custom title as text, escaped", () => {
    const html = renderToStaticMarkup(<VerdictIcon verdict="ghost" standalone title={'<b>"x"</b>'} />);
    expect(html).toContain("<title>&lt;b&gt;&quot;x&quot;&lt;/b&gt;</title>");
  });

  it("renders at 16 px by default and passes a class through", () => {
    const html = renderToStaticMarkup(<VerdictIcon verdict="alive" className="text-alive shrink-0" />);
    expect(html).toContain('width="16"');
    expect(html).toContain('height="16"');
    expect(html).toContain('class="text-alive shrink-0"');
    expect(renderToStaticMarkup(<VerdictIcon verdict="alive" size={24} />)).toContain('width="24"');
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
