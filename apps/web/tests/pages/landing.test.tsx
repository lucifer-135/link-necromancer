import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { savedLabel } from "../../components/LedgerRow";
import { checkedLine, featuredHeading, loadFeaturedLink, validateFeatured, validateSavedScan } from "../../lib/scan/demo";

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
const featured = loadFeaturedLink(link);

const PITCH = "Links die quietly. Link Necromancer shows what the page said when you linked it, and brings it back.";
const SECRET = "s".repeat(48);

async function landing(params: Record<string, string | string[] | undefined> = {}): Promise<string> {
  const element: ReactElement = await Home({ searchParams: Promise.resolve(params) });
  return renderToStaticMarkup(element);
}

function scansOn(): void {
  vi.stubEnv("NECRO_SERVER_SECRET", SECRET);
  vi.stubEnv("GITHUB_TOKEN", "ghp_landingTestToken");
}

const escapeHtml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#x27;");

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("NECRO_SERVER_SECRET", "");
  vi.stubEnv("GITHUB_TOKEN", "");
  vi.stubEnv("NEXT_PUBLIC_ACTION_REPO", "");
  redirect.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("landing page /", () => {
  it("puts the name, the pitch, the form, then the featured comparison, its checked line and the demo link", async () => {
    scansOn();
    const html = await landing();
    const at = (s: string) => {
      const i = html.indexOf(s);
      expect(i, s).toBeGreaterThanOrEqual(0);
      return i;
    };
    const name = at(">Link Necromancer</h1>");
    const pitch = at(PITCH);
    const form = at("<form");
    const heading = at(escapeHtml(featuredHeading(link)));
    const line = at(escapeHtml(checkedLine(link)));
    const demo = at(">Open the full demo scan</a>");
    expect(name).toBeLessThan(pitch);
    expect(pitch).toBeLessThan(form);
    expect(form).toBeLessThan(heading);
    expect(heading).toBeLessThan(line);
    expect(line).toBeLessThan(demo);
  });

  it("states the pitch once, word for word, and no other marketing prose", async () => {
    const html = await landing();
    expect(html.split(PITCH).length - 1).toBe(1);
    // One <h1>, the comparison heading as the only <h2>, and no other sections.
    expect(html.match(/<h1/g)?.length).toBe(1);
    expect(html.match(/<h2/g)?.length).toBe(1);
    expect(html.match(/<section aria-labelledby/g)?.length).toBe(1);
    expect(html.match(/<footer/g)?.length).toBe(1);
    expect(html).not.toMatch(/<(img|video|canvas|ul class="[^"]*feature)/);
  });

  it("features a real link without naming its repository, with the date it was linked", async () => {
    const html = await landing();
    expect(featuredHeading(link)).toMatch(/^A popular interview guide on GitHub linked this page on \d{1,2} [A-Z][a-z]+ \d{4}\.$/);
    expect(html).toContain(`<h2 id="comparison-heading" tabindex="-1" class="max-w-quote font-serif text-lg text-ink">${escapeHtml(featuredHeading(link))}</h2>`);
    for (const name of [link.repo.owner, link.repo.repo, link.plan.occurrences[0].file]) expect(html).not.toContain(name);
  });

  it("quotes the first words of the hijacked page as plain text after the now sentence", async () => {
    const html = await landing();
    const quote = featured.now.statement.quote;
    expect(link.finding.reasonCode).toBe("page-hijacked");
    expect(quote).toBe("Best Offshore Sportsbook for US Players 2025: Top-Rated Betting Sites Online In 2025");
    const sentence = html.indexOf(escapeHtml(featured.now.statement.headline));
    const quoted = html.indexOf(`“${escapeHtml(quote ?? "")}”`);
    expect(sentence).toBeGreaterThanOrEqual(0);
    expect(quoted).toBeGreaterThan(sentence);
    // Plain text: no element starts inside the quotation marks.
    expect(html.slice(quoted, html.indexOf("”", quoted))).not.toContain("<");
  });

  it("leaves out what a first-time visitor cannot use: Changed from, the redirect row and the drift marks", async () => {
    const html = await landing();
    // The full comparison (the scan page) has all three.
    expect(featured.header.changedFrom).toBeDefined();
    expect(featured.evidence.some((l) => l.label === "Redirect")).toBe(true);
    expect(html).not.toContain("Changed from");
    expect(html).not.toContain(">Redirect<");
    expect(html).not.toMatch(/mark for|marks:|strong drift/);
    expect(html).toContain("100% of the text changed<");
  });

  it("renders the featured comparison from the saved file on the server, labelled saved", async () => {
    const html = await landing();
    expect(featured.then.kind).toBe("text");
    expect(html).toContain(">Then</span>");
    expect(html).toContain(">Now</span>");
    expect(html).toContain(escapeHtml(featured.header.reason));
    expect(html).toContain(escapeHtml(savedLabel({ source: "saved", savedAt: link.savedAt }) ?? "Saved"));
    expect(html).not.toContain("Today");
    expect(html).toContain(`<ol aria-label="Dates in this link`);
  });

  it("shows a short excerpt of each side, cut at a word with an ellipsis, and no inner scrollbar", async () => {
    const html = await landing();
    const sides = [...html.matchAll(/<div role="region" aria-label="(Then|Now)"[^>]*>/g)].map((m) => m[0]);
    expect(sides).toHaveLength(2);
    for (const s of sides) {
      expect(s).not.toContain("overflow-y-auto");
      expect(s).not.toContain("max-h-");
      expect(s).not.toContain("tabindex");
    }
    expect(html).not.toContain("Show all");
    if (featured.then.kind === "text" && featured.then.text.split(/\s+/).length > 60) expect(html).toContain("…");
  });

  it("never makes a hijacked page's address clickable; the archived copy stays a link", async () => {
    const html = await landing();
    const host = new URL(link.plan.targets[0].url).hostname;
    if (featured.header.verdict === "vampire") {
      for (const m of html.matchAll(/href="([^"]*)"/g)) {
        const href = m[1].replaceAll("&amp;", "&");
        if (href.startsWith("/")) continue;
        expect(new URL(href).hostname, href).not.toBe(host);
      }
    }
    if (featured.then.kind === "text") expect(html).toMatch(/href="https:\/\/web\.archive\.org\/web\/[^"]+"[^>]*>Archived copy/);
  });

  it("links the demo scan to the saved repository's scan page", async () => {
    const html = await landing();
    const { owner, repo } = saved.plan.repo;
    expect(html).toContain(`href="/scan/${owner}/${repo}"`);
  });

  it("works with scans off: the comparison stays, Scan is disabled and the message is beside it", async () => {
    const html = await landing();
    expect(html).toContain(escapeHtml(featuredHeading(link)));
    expect(html).toMatch(/<button type="submit" disabled=""/);
    expect(html).toContain("Scans are off: this server has no NECRO_SERVER_SECRET or GITHUB_TOKEN set. See apps/web/README.md.");
  });

  it("enables Scan when the server is configured, and never shows a secret", async () => {
    scansOn();
    const html = await landing();
    expect(html).toMatch(/<button type="submit"[^>]*>Scan<\/button>/);
    expect(html).not.toMatch(/<button type="submit" disabled/);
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

  it("links the source only when NEXT_PUBLIC_ACTION_REPO names a valid repository", async () => {
    const without = await landing();
    expect(without).toContain("Apache-2.0");
    expect(without).not.toContain('href="https://github.com/');
    vi.stubEnv("NEXT_PUBLIC_ACTION_REPO", "octocat/link-necromancer");
    const withRepo = await landing();
    expect(withRepo).toContain('href="https://github.com/octocat/link-necromancer"');
    vi.stubEnv("NEXT_PUBLIC_ACTION_REPO", "-bad/x");
    expect(await landing()).not.toContain('href="https://github.com/');
  });

  it("uses only design tokens: no gradients, shadows, glows or blur", async () => {
    const html = await landing();
    expect(html).not.toMatch(/gradient|shadow|glow|blur|drop-shadow/i);
    const source = readFileSync(join(webDir, "app/page.tsx"), "utf8");
    expect(source).not.toMatch(/gradient|shadow|glow|blur|#[0-9a-f]{3,6}\b/i);
  });

  it("sends only the rendered comparison to the browser, not the saved file", () => {
    const page = readFileSync(join(webDir, "app/page.tsx"), "utf8");
    expect(page).not.toContain('"use client"');
    expect(page).toMatch(/export const dynamic = "force-dynamic"/);
    // No client component imports the saved file statically.
    for (const file of ["components/RepoForm.tsx", "components/ActionInstall.tsx", "components/ScanScreen.tsx"]) {
      const source = readFileSync(join(webDir, file), "utf8");
      expect(source, file).not.toMatch(/^import[^;]*saved-scan\.json/m);
      expect(source, file).not.toMatch(/^import[^;]*featured\.json/m);
    }
  });
});
