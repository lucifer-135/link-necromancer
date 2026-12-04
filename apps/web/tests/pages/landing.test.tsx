import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forLanding } from "../../lib/compare/comparison";
import { featuredRepair } from "../../lib/landing/story";
import { featuredHeading, loadFeaturedLink, validateFeatured, validateSavedScan } from "../../lib/scan/demo";

const redirect = vi.hoisted(() =>
  vi.fn((path: string): never => {
    throw new Error(`redirect:${path}`);
  }),
);
vi.mock("next/navigation", () => ({ redirect, useRouter: () => ({ push: () => undefined }) }));

const { default: Home } = await import("../../app/page");

const webDir = join(dirname(fileURLToPath(import.meta.url)), "../..");
const saved = validateSavedScan(JSON.parse(readFileSync(join(webDir, "demo/saved-scan.json"), "utf8")));
const link = validateFeatured(JSON.parse(readFileSync(join(webDir, "demo/featured.json"), "utf8")));
const featured = forLanding(loadFeaturedLink(link));

const PITCH = "Links die quietly. Link Necromancer shows what the page said when you linked it, and brings it back.";
const SECRET = "s".repeat(48);
const REPO = "octocat/link-necromancer";

async function landing(params: Record<string, string | string[] | undefined> = {}): Promise<string> {
  const element: ReactElement = await Home({ searchParams: Promise.resolve(params) });
  return renderToStaticMarkup(element);
}

function scansOn(): void {
  vi.stubEnv("NECRO_SERVER_SECRET", SECRET);
  vi.stubEnv("GITHUB_TOKEN", "ghp_landingTestToken");
}

/** The figure's bodies, in order. */
const bodies = (html: string): string[] => html.match(/<svg[^>]*class="figure-pos[\s\S]*?<\/svg>/g) ?? [];

const escapeHtml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#x27;");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

function order(html: string, parts: string[]): void {
  let last = -1;
  for (const p of parts) {
    const i = html.indexOf(p, last + 1);
    expect(i, p).toBeGreaterThan(last);
    last = i;
  }
}

const tmp = mkdtempSync(join(tmpdir(), "landing-page-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("NECRO_SERVER_SECRET", "");
  vi.stubEnv("GITHUB_TOKEN", "");
  vi.stubEnv("NEXT_PUBLIC_ACTION_REPO", "");
  redirect.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("landing page /", () => {
  it("puts the header, the headline, the rest of the pitch, the form, the wipe, then the sections and the footer", async () => {
    scansOn();
    const html = await landing();
    order(html, [
      "<header",
      ">Link Necromancer<",
      ">Open the demo scan</a>",
      "</header>",
      ">Links die<br/>quietly.</h1>",
      ">Link Necromancer shows what the page said when you linked it, and brings it back.</p>",
      "<form",
      escapeHtml(featuredHeading(link)),
      "8 Things You Need to Know Before a System Design Interview",
      escapeHtml(featured.now.statement.headline),
      ">What happened to the page</h2>",
      ">It writes the repair</h2>",
      ">Use it where your links are</h2>",
      "<footer",
    ]);
  });

  it("states the pitch once, word for word, as the headline and the line after it", async () => {
    const html = await landing();
    expect(html.match(/<h1[^>]*>(.*?)<\/h1>\s*<p[^>]*>([^<]*)<\/p>/)?.slice(1).map(text).join(" ")).toBe(PITCH);
    expect(text(html).split("Links die quietly.").length - 1).toBe(1);
    expect(html.match(/<h1/g)?.length).toBe(1);
  });

  it("sets the headline in Jacquard 24 on two lines, 168, 120 or 72 px, underlined in the lamp colour past the letters", async () => {
    const html = await landing();
    const h1 = /<h1 class="([^"]*)"/.exec(html)?.[1] ?? "";
    const classes = h1.split(" ");
    for (const c of [
      "underline",
      "decoration-lamp",
      "font-display",
      "text-px72",
      "md:text-px120",
      "hero:text-px168",
      "leading-[0.95]",
      "decoration-[3px]",
      "md:decoration-[5px]",
      "hero:decoration-[7px]",
      "[text-decoration-skip-ink:auto]",
    ])
      expect(classes, c).toContain(c);
    expect(h1).not.toMatch(/font-(?:semibold|bold)|tracking-/);
    // An underline drawn by text-decoration follows each line box, so each of the two lines gets its own line.
    expect(h1).not.toMatch(/\bblock\b|border-b/);
    expect(html).toMatch(/<h1[^>]*>Links die<br\/>quietly\.<\/h1>/);
  });

  it("builds the first screen like the picture: wide padding, at least 100svh minus 72 px, no plates", async () => {
    const html = await landing();
    const page = /<div class="([^"]*)"><div class="lantern-figure/.exec(html)?.[1]?.split(" ") ?? [];
    for (const c of ["relative", "w-full", "px-[clamp(20px,7vw,110px)]"]) expect(page, c).toContain(c);
    expect(html).not.toContain("max-w-6xl");
    const header = /<header class="([^"]*)"/.exec(html)?.[1]?.split(" ") ?? [];
    expect(header).toContain("pt-10");
    const first = /<div class="([^"]*)" data-first-screen="">/.exec(html);
    expect(first).not.toBeNull();
    // With the 88 px header (40 px padding and the 48 px lantern) the first screen is 100svh minus 72 px.
    expect((first?.[1] ?? "").split(" ")).toContain("min-h-[calc(100svh-160px)]");
    const screen = html.slice(html.indexOf("<header"), html.indexOf("<section"));
    expect(screen).toContain("<h1");
    expect(screen).toContain("<form");
    // No dark rectangle behind the text: the wall's mask makes it faint instead.
    expect(screen).not.toMatch(/\bplate\b/);
    expect(html).toMatch(/<div class="wall" data-mode="landing"/);
  });

  it("sets the pitch at 25 px, then the 540 × 60 field with its 60 px Scan button", async () => {
    scansOn();
    const html = await landing();
    expect(html).toMatch(/<p class="[^"]*\btext-xl\b[^"]*\bfont-normal\b[^"]*">Link Necromancer shows/);
    const input = /<input[^>]*name="repoUrl"[^>]*>/.exec(html)?.[0] ?? "";
    expect(input).toMatch(/class="[^"]*\bsm:w-\[540px\][^"]*"/);
    expect(input).toMatch(/class="[^"]*\bsm:h-15\b/);
    const scan = /<button type="submit"[^>]*>/.exec(html)?.[0] ?? "";
    expect(scan).toMatch(/\bbg-lamp\b/);
    expect(scan).toMatch(/\bsm:h-15\b/);
  });

  it("ends the first screen with one row of the six verdict icons at 72 px and their names", async () => {
    const html = await landing();
    const row = /<ul aria-label="Verdicts"[^>]*>([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? "";
    const items = [...row.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
    expect(items.map((i) => text(i).trim())).toEqual(["Vampire", "Ghost", "Zombie", "Wanderer", "Alive", "Unknown"]);
    for (const i of items) {
      expect(i).toMatch(/<svg[^>]*width="72"[^>]*height="72"/);
      expect(i).toContain('aria-hidden="true"');
    }
    order(html, ["<form", '<ul aria-label="Verdicts"', "<section"]);
  });

  it("stands the page in front of the wall, with one light and the figure", async () => {
    const html = await landing();
    const wall = /<div[^>]*class="wall[^"]*"[^>]*>/.exec(html)?.[0] ?? "";
    expect(wall).toContain('aria-hidden="true"');
    expect(wall).toContain('inert=""');
    expect(html.match(/class="lantern-dark/g)).toHaveLength(1);
    expect(html).toMatch(/<div[^>]*class="lantern-dark[^"]*"[^>]*data-mode="landing"/);
    expect(html.match(/class="figure-pos/g)).toHaveLength(3);
    const figure = /<div[^>]*class="lantern-figure[^"]*"[^>]*>/.exec(html)?.[0] ?? "";
    expect(figure).toContain('aria-hidden="true"');
    expect(figure).toMatch(/class="lantern-figure hidden lg:block"/);
    // The figure of the prototype in each of its three places, starting at 74% of the width and scale 0.46. Its eyes are not in it.
    const bodies = html.match(/<svg[^>]*class="figure-pos[\s\S]*?<\/svg>/g) ?? [];
    expect(bodies).toHaveLength(3);
    for (const svg of bodies) {
      expect(svg).toContain('viewBox="0 0 360 900"');
      expect(svg).toMatch(/<path class="figure-body"/);
      expect(svg).not.toContain("figure-eye");
    }
    expect(bodies[0]).toContain("data-current");
    expect(bodies[0]).toMatch(/width="166" height="414"/);
    expect(bodies[0]).toMatch(/style="left:calc\(74% - 83px\)/);
    expect(bodies.map((b) => /width="(\d+)"/.exec(b)?.[1])).toEqual(["166", "252", "378"]);    // It stands in the page's own box, from the page's top, so it scrolls away with the first screen.
    expect(html).toMatch(/<div class="relative [^"]*"><div class="lantern-figure/);
    for (const style of html.match(/<svg[^>]*class="(?:figure|eye)-pos[^>]*>/g) ?? []) expect(style).toMatch(/style="left:calc\(\d+% - [\d.]+px\);top:calc\(100svh \+ 40px - \d+px\)"/);
    // The wall comes before the page's text and is outside the reading order: no link or button in it.
    const wallEnd = html.indexOf("</div>", html.indexOf('class="wall'));
    expect(html.slice(html.indexOf('class="wall'), wallEnd)).not.toMatch(/<a |<button/);
    expect(html.indexOf('class="wall')).toBeLessThan(html.indexOf("<header"));
  });

  it("draws the two eyes in their own layer after the dark layer and before the page's text, one pair for each place, small, in the lamp colour", async () => {
    const html = await landing();
    const layer = /<div class="lantern-eyes hidden lg:block" aria-hidden="true">([\s\S]*?)<\/div>/.exec(html);
    expect(layer).not.toBeNull();
    // The layer is a sibling of the figure, not inside it, and follows the dark layer in the document.
    expect(html.indexOf('class="lantern-dark')).toBeLessThan(html.indexOf('class="lantern-eyes'));
    expect(html.indexOf('class="lantern-eyes')).toBeLessThan(html.indexOf("<header"));
    const figureEnd = html.indexOf('class="lantern-eyes');
    expect(html.slice(html.indexOf('class="lantern-figure'), figureEnd)).not.toContain("figure-eye");
    const pairs = layer?.[1].match(/<svg[^>]*class="eye-pos[\s\S]*?<\/svg>/g) ?? [];
    expect(pairs).toHaveLength(3);
    for (const [i, svg] of pairs.entries()) {
      expect(svg).toContain(`data-index="${i}"`);
      expect(svg).toContain('viewBox="0 0 360 900"');
      expect(svg.match(/<ellipse[^>]*class="figure-eye"/g)).toHaveLength(2);
      expect(svg).not.toContain("figure-body");
    }
    expect(pairs[0]).toContain("data-current");
    expect(pairs[1]).not.toContain("data-current");
    // Each pair has the size and place of its figure.
    const geometry = (svg: string) => [/width="(\d+)"/.exec(svg)?.[1], /height="(\d+)"/.exec(svg)?.[1], /style="([^"]*)"/.exec(svg)?.[1]];
    expect(pairs.map(geometry)).toEqual(bodies(html).map(geometry));
    // Nothing the visitor reads is in the layer.
    expect(layer?.[1]).not.toMatch(/<a |<button|<p|<h\d/);
  });

  it("gives the pitch, the links of the header and the names beside the icons a ground of their own", async () => {
    const html = await landing();
    expect(html).toMatch(/<p class="[^"]*\bground-text\b[^"]*">Link Necromancer shows/);
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    expect(header).toMatch(/<a href="[^"]*" class="[^"]*\bground-text\b[^"]*">Open the demo scan<\/a>/);
    const row = /<ul aria-label="Verdicts"[^>]*>([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? "";
    const items = row.match(/<li[^>]*>/g) ?? [];
    expect(items).toHaveLength(6);
    for (const li of items) expect(li).toMatch(/class="[^"]*\bground-text\b/);
    // The headline and the form keep to the wall's mask.
    expect(/<h1 class="([^"]*)"/.exec(html)?.[1]).not.toContain("ground-text");
  });

  it("puts a plate with soft edges behind the time wipe and every section after the first screen", async () => {
    const html = await landing();
    for (const id of ["verdicts-heading", "repair-heading", "surfaces-heading"]) {
      expect(html, id).toMatch(new RegExp(`<section aria-labelledby="${id}" class="[^"]*\\bplate\\b`));
    }
    expect(html).toMatch(/<section aria-labelledby="[^"]*" class="plate [^"]*max-w-\[1400px\]/);
  });

  it("shows the product name in Jacquard 24 beside the lantern in the header", async () => {
    const html = await landing();
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    expect(header).toMatch(/<svg[^>]*data-icon="lantern"[^>]*aria-hidden="true"/);
    expect(header).toMatch(/<p class="[^"]*font-display[^"]*text-px24[^"]*"/);
    expect(header).toContain(">Link Necromancer<");
  });

  it("features a real link without naming its repository, with the address as plain text", async () => {
    const html = await landing();
    expect(featuredHeading(link)).toBe("A popular interview guide on GitHub linked this page on 20 September 2017.");
    expect(html).toContain(escapeHtml(featured.header.url));
    for (const name of [link.repo.owner, link.repo.repo, link.plan.occurrences[0].file]) expect(html).not.toContain(name);
  });

  it("never makes the hijacked page's address clickable", async () => {
    const html = await landing();
    const host = new URL(link.plan.targets[0].url).hostname;
    expect(featured.header.verdict).toBe("vampire");
    for (const m of html.matchAll(/href="([^"]*)"/g)) {
      const href = m[1].replaceAll("&amp;", "&");
      if (href.startsWith("/")) continue;
      expect(new URL(href).hostname, href).not.toBe(host);
    }
  });

  it("drags through time with one native range input, and puts the dates on its scale", async () => {
    const html = await landing();
    expect(html.match(/<input[^>]*type="range"/g)).toHaveLength(1);
    expect(html).toMatch(/<label[^>]*>Drag through time<\/label>/);
    for (const d of ["Linked 20 September 2017", "Archived 11 August 2018", "Checked 3 December 2026"]) expect(html).toContain(d);
    // The scale replaces the separate date line on this page.
    expect(html).not.toContain(`<ol aria-label="Dates in this link&#x27;s life" style`);
    expect(html).not.toContain("Open the full demo scan");
  });

  it("quotes the hijacker's first words after the plain sentence, as plain text", async () => {
    const html = await landing();
    const quote = featured.now.statement.quote ?? "";
    expect(quote).toBe("Best Offshore Sportsbook for US Players 2025: Top-Rated Betting Sites Online In 2025");
    order(html, [escapeHtml(featured.now.statement.headline), `“${escapeHtml(quote)}”`]);
  });

  it("names the four verdicts, each with its glyph in its colour and one sentence from the product", async () => {
    const html = await landing();
    const start = html.indexOf(">What happened to the page</h2>");
    const section = html.slice(start, html.indexOf("</section>", start));
    const sentences = {
      vampire: "Somebody else controls this address now, or could buy it today.",
      ghost: "The page is gone.",
      zombie: "The address still answers, but the page you linked is not there.",
      wanderer: "The page moved to a new address.",
    };
    order(section, ["Vampire", "Ghost", "Zombie", "Wanderer"]);
    for (const [verdict, sentence] of Object.entries(sentences)) {
      expect(section).toMatch(/<svg[^>]*width="48"/);
      expect(section).toMatch(new RegExp(`<span class="[^"]*text-${verdict}[^"]*">${verdict[0].toUpperCase()}`));
      expect(section.replace(/<[^>]+>/g, "")).toContain(sentence);
    }
    expect(section).not.toMatch(/text-(alive|unknown)/);
  });

  it("shows the repair as a two-line diff: the old address removed and the archived copy added", async () => {
    const html = await landing();
    const repair = featuredRepair(link);
    expect(repair).toBeDefined();
    const start = html.indexOf(">It writes the repair</h2>");
    const section = html.slice(start, html.indexOf("</section>", start));
    const lines = [...section.matchAll(/<(?:del|ins)[^>]*>(.*?)<\/(?:del|ins)>/g)].map((m) => text(m[1]).trim());
    expect(lines).toEqual([`- ${repair?.removed}`, `+ ${repair?.fix.url}`]);
    expect(section).toContain("Nothing else in the file changes.");
    expect(section).not.toContain("href=");
  });

  it("lists where to use it, linking each folder only when NEXT_PUBLIC_ACTION_REPO is set", async () => {
    const without = await landing();
    const start = without.indexOf(">Use it where your links are</h2>");
    const section = without.slice(start, without.indexOf("</section>", start));
    order(section, ["necro scan", "GitHub Action", "MCP server", "Kiro Power"]);
    expect(section).not.toContain("href=");

    vi.stubEnv("NEXT_PUBLIC_ACTION_REPO", REPO);
    const html = await landing();
    for (const folder of ["packages/cli", "packages/action", "packages/mcp", "powers/link-necromancer"])
      expect(html).toContain(`href="https://github.com/${REPO}/tree/HEAD/${folder}"`);
  });

  it("leaves the census out when demo/census.json does not exist", async () => {
    vi.spyOn(process, "cwd").mockReturnValue(join(tmp, "no-census"));
    const html = await landing();
    expect(html).not.toContain("census");
    expect(html).not.toContain("Measured");
  });

  it("shows three or four census totals with the date and the sample size when demo/census.json holds them", async () => {
    const root = join(tmp, "with-census");
    mkdirSync(join(root, "demo"), { recursive: true });
    const census = {
      censusVersion: 1,
      date: "2027-01-15",
      sample: { repos: 10, scanned: 8, failed: 2, method: "Test sample.", selectedAt: "2027-01-14" },
      totals: { checked: 4321, dead: 37, byVerdict: { vampire: 3 }, reposWithDead: 6 },
    };
    writeFileSync(join(root, "demo", "census.json"), JSON.stringify(census));
    vi.spyOn(process, "cwd").mockReturnValue(root);
    const html = await landing();
    const start = html.indexOf("<section aria-labelledby=\"census-heading\"");
    expect(start).toBeGreaterThan(-1);
    const section = text(html.slice(start, html.indexOf("</section>", start)));
    for (const n of ["4,321", "37", "3", "6"]) expect(section).toContain(n);
    expect(section).toContain("15 January 2027");
    expect(section).toContain("8 of 10");
    expect(html.indexOf("census-heading")).toBeGreaterThan(html.indexOf(">Use it where your links are</h2>"));
  });

  it("works with scans off: the wipe stays, Scan is disabled and the message is beside it", async () => {
    const html = await landing();
    expect(html).toContain(escapeHtml(featuredHeading(link)));
    expect(html).toMatch(/<button type="submit" disabled=""/);
    expect(html).toContain("Scans are off on this server. You can still open the demo scan.");
    expect(html).not.toMatch(/NECRO_SERVER_SECRET|GITHUB_TOKEN/);
  });

  it("puts Try it on under the field with the Kiro repository and the demo link, and only the demo link when scans are off", async () => {
    scansOn();
    const on = await landing();
    expect(on.indexOf("Try it on")).toBeGreaterThan(on.indexOf("<form"));
    expect(on.indexOf("Try it on")).toBeLessThan(on.indexOf(">What happened to the page</h2>"));
    expect(on).toMatch(/Try it on[^<]*<button type="button"[^>]*>kirodotdev\/Kiro<\/button>/);
    expect(on).toContain(`href="/scan/${saved.plan.repo.owner}/${saved.plan.repo.repo}"`);
    vi.stubEnv("NECRO_SERVER_SECRET", "");
    const off = await landing();
    expect(off).toContain("Try it on");
    expect(off).not.toContain("kirodotdev/Kiro");
  });

  it("has one filled button, Scan, when scans are on, and none when they are off", async () => {
    scansOn();
    const filled = (html: string) => [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]).filter((b) => /\bbg-lamp\b/.test(b));
    const on = filled(await landing());
    expect(on).toHaveLength(1);
    expect(on[0]).toContain('type="submit"');
    vi.stubEnv("NECRO_SERVER_SECRET", "");
    expect(filled(await landing())).toHaveLength(0);
  });

  it("has no coloured or italic single word in a heading", async () => {
    const html = await landing();
    for (const h of html.matchAll(/<h[1-6][^>]*>(.*?)<\/h[1-6]>/g)) expect(h[1], h[0]).not.toMatch(/<(span|em|i|mark|strong|b|a|svg)\b/);
  });

  it("shows no raw code word in the verdict guide", async () => {
    const html = await landing();
    const start = html.indexOf(">What happened to the page</h2>");
    const section = text(html.slice(start, html.indexOf("</section>", start)));
    expect(section).not.toMatch(/\b(?:404|410|200|NXDOMAIN|soft-404|fragment|http-to-https)\b/i);
  });

  it("enables Scan when the server is configured, and never shows a secret", async () => {
    scansOn();
    const html = await landing();
    expect(html).toMatch(/<button type="submit"[^>]*>Scan<\/button>/);
    expect(html).not.toContain("Scans are off");
    expect(html).not.toContain(SECRET);
    expect(html).not.toContain("ghp_landingTestToken");
  });

  it("sends a form submitted without JavaScript to the scan page", async () => {
    scansOn();
    await expect(landing({ repoUrl: "https://github.com/octocat/Hello-World" })).rejects.toThrow("redirect:/scan/octocat/Hello-World");
    expect(redirect).toHaveBeenCalledTimes(1);
  });

  it("keeps an invalid submitted value in the field and does not redirect", async () => {
    scansOn();
    const html = await landing({ repoUrl: "https://gitlab.com/octocat/x" });
    expect(redirect).not.toHaveBeenCalled();
    expect(html).toContain('value="https://gitlab.com/octocat/x"');
  });

  it("fills the field from ?edit= without redirecting, so a scan page can send a URL back to edit", async () => {
    scansOn();
    const html = await landing({ edit: "https://github.com/octocat/missing-repo" });
    expect(redirect).not.toHaveBeenCalled();
    expect(html).toContain('value="https://github.com/octocat/missing-repo"');
  });

  it("links the demo scan in the header to the saved repository's scan page", async () => {
    const html = await landing();
    const { owner, repo } = saved.plan.repo;
    expect(html).toMatch(new RegExp(`<a href="/scan/${owner}/${repo}"[^>]*>Open the demo scan</a>`));
  });

  it("links the source only when NEXT_PUBLIC_ACTION_REPO names a valid repository", async () => {
    const without = await landing();
    expect(without).toContain("Apache-2.0");
    expect(without).not.toContain('href="https://github.com/');
    expect(without).not.toContain("Source on GitHub");
    vi.stubEnv("NEXT_PUBLIC_ACTION_REPO", REPO);
    const withRepo = await landing();
    expect(withRepo).toMatch(new RegExp(`<a href="https://github.com/${REPO}"[^>]*>Source on GitHub</a>`));
    vi.stubEnv("NEXT_PUBLIC_ACTION_REPO", "-bad/x");
    expect(await landing()).not.toContain('href="https://github.com/');
  });

  it("keeps the page flat and plain: no gradients, shadows, capitals labels, arrows, joining dots or emoji", async () => {
    const html = await landing();
    // The one light is drawn by app/lantern.css; the markup itself carries no gradient or glow.
    expect(html).not.toMatch(/gradient|shadow|glow|blur|uppercase|tracking-/i);
    expect(text(html)).not.toMatch(/[→←↗·•]|->/);
    expect(text(html)).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(html).not.toMatch(/tombstone|grave|cemetery|coffin/i);
    const source = readFileSync(join(webDir, "app/page.tsx"), "utf8");
    expect(source).not.toMatch(/gradient|shadow|glow|blur|#[0-9a-f]{3,6}\b/i);
  });

  it("sets the tool's words in sans and only the page's own words in serif", async () => {
    const html = await landing();
    const serif = [...html.matchAll(/<(\w+)[^>]*class="[^"]*font-serif[^"]*"[^>]*>(.*?)<\/\1>/g)].map((m) => text(m[2]).trim());
    expect(serif.length).toBeGreaterThan(0);
    const archive = link.finding.evidence.seance?.archiveText ?? "";
    const title = link.finding.evidence.seance?.archiveTitle ?? "";
    for (const s of serif) expect(title === s || archive.startsWith(s.replace(/…$/, "")), s).toBe(true);
  });

  it("sends only the rendered page to the browser, not the saved files", () => {
    const page = readFileSync(join(webDir, "app/page.tsx"), "utf8");
    expect(page).not.toContain('"use client"');
    expect(page).toMatch(/export const dynamic = "force-dynamic"/);
    for (const file of ["components/RepoForm.tsx", "components/ActionInstall.tsx", "components/ScanScreen.tsx", "components/landing/TimeWipe.tsx"]) {
      const source = readFileSync(join(webDir, file), "utf8");
      expect(source, file).not.toMatch(/^import[^;]*saved-scan\.json/m);
      expect(source, file).not.toMatch(/^import[^;]*featured\.json/m);
    }
  });
});
