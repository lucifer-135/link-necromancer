import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NowStatementView } from "../../components/NowStatement";
import { NowPanel, PassageText, ThenPanel } from "../../components/TextSide";
import { alignTexts } from "../../lib/compare/align";
import type { MissingWhy, NowSide, ThenSide } from "../../lib/compare/comparison";
import { nowStatement } from "../../lib/compare/now-statement";
import { finding } from "../helpers/scan-data";

const live = { source: "live" } as const;
const saved = { source: "saved", savedAt: "2026-01-10T08:00:00.000Z" } as const;
const thenText = (text: string): ThenSide => ({ kind: "text", capturedAt: "2019-03-04T10:15:00.000Z", snapshotUrl: "https://web.archive.org/web/20190304101500id_/https://a.example/", text });
const statement = nowStatement(finding({ verdict: "zombie", reasonCode: "content-drift", evidence: { httpStatus: 200 } }));
const nowText = (text: string): NowSide => ({ kind: "text", checkedAt: "2026-01-10T08:00:00.000Z", text, statement });

describe("ThenPanel and NowPanel", () => {
  it("marks passages no longer on the page and new passages, with hidden prefixes", () => {
    const a = alignTexts("Install with make. Run the command below.", "Install with the new tool. Run the command below.");
    const then = renderToStaticMarkup(<ThenPanel then={thenText("Install with make. Run the command below.")} alignment={a} />);
    const now = renderToStaticMarkup(<NowPanel now={nowText("Install with the new tool. Run the command below.")} alignment={a} provenance={live} />);
    expect(then).toContain('class="run-gone"');
    expect(then).toContain('<span class="sr-only">no longer on the page: </span>');
    expect(then).not.toContain("run-new");
    expect(now).toContain('class="run-new"');
    expect(now).toContain('<span class="sr-only">new: </span>');
    expect(now).not.toContain("run-gone");
    expect(then).toContain("Then");
    expect(then).toContain("archived 4 March 2019");
    expect(now).toContain("Now");
    expect(now).toContain("today");
  });

  it("says when the now side is saved data", () => {
    expect(renderToStaticMarkup(<NowPanel now={nowText("x")} provenance={saved} />)).toContain("checked 10 January 2026");
  });

  it("shows the live page's first words in quotation marks after the headline, as text, never as a link", () => {
    const quoted = {
      headline: "A different site. The page now shows gambling content that the archived copy did not have.",
      evidence: [],
      showsText: false,
      quote: "Bet at https://bets.example.net/win today <b>now</b>",
    };
    const html = renderToStaticMarkup(<NowStatementView statement={quoted} />);
    const headline = html.indexOf(quoted.headline);
    const quote = html.indexOf("“Bet at https://bets.example.net/win today &lt;b&gt;now&lt;/b&gt;”");
    expect(headline).toBeGreaterThanOrEqual(0);
    expect(quote).toBeGreaterThan(headline);
    expect(html).not.toContain("href");
    expect(html).not.toContain("<b>");
    expect(renderToStaticMarkup(<NowStatementView statement={{ ...quoted, quote: undefined }} />)).not.toContain("“");
  });

  it("breaks long addresses in the now statement instead of running out of the pane", () => {
    const long = { headline: `The page moved to https://example.com/${"a".repeat(200)}.`, evidence: [], showsText: false };
    expect(renderToStaticMarkup(<NowStatementView statement={long} />)).toMatch(/<p class="[^"]*\[overflow-wrap:anywhere\][^"]*">The page moved/);
    const text: NowSide = { kind: "text", checkedAt: "2026-01-10T08:00:00.000Z", text: "x", statement: long };
    expect(renderToStaticMarkup(<NowPanel now={text} provenance={live} />)).toMatch(/<p class="[^"]*\[overflow-wrap:anywhere\][^"]*">The page moved/);
    const fetching: NowSide = { kind: "fetching", statement: long };
    expect(renderToStaticMarkup(<NowPanel now={fetching} provenance={live} />)).toMatch(/<p class="[^"]*\[overflow-wrap:anywhere\][^"]*">The page moved/);
  });

  it("shows a short excerpt cut at a word, with an ellipsis and no Show all, when asked", () => {
    const words = Array.from({ length: 100 }, (_, i) => `word${i}`).join(" ");
    const html = renderToStaticMarkup(<PassageText side="then" text={words} excerptWords={60} />);
    expect(html).toContain("word59…");
    expect(html).not.toContain("word60");
    expect(html).not.toContain("Show all");
    expect(renderToStaticMarkup(<PassageText side="then" text="a short text" excerptWords={60} />)).not.toContain("…");
  });

  it("shows both texts unmarked with a note when they differ throughout", () => {
    const html = renderToStaticMarkup(<ThenPanel then={thenText("a b c")} alignment={{ status: "too-different" }} />);
    expect(html).toContain("The texts differ throughout; passages are not marked one by one.");
    expect(html).not.toContain("run-gone");
    expect(renderToStaticMarkup(<NowPanel now={nowText("x y z")} alignment={{ status: "too-different" }} provenance={live} />)).not.toContain("run-new");
  });

  it("cuts texts at 20,000 characters with Show all", () => {
    const text = `${"a".repeat(20_000)}TAIL`;
    const html = renderToStaticMarkup(<PassageText side="then" text={text} />);
    expect(html).toContain("<details");
    expect(html).toContain("<summary");
    expect(html).toContain("Show all");
    const [head, tail] = html.split("<details");
    expect(head).toContain("a".repeat(20_000));
    expect(head).not.toContain("TAIL");
    expect(tail).toContain("TAIL");
    expect(renderToStaticMarkup(<PassageText side="then" text="short" />)).not.toContain("<details");
  });

  it("cuts marked runs at the same place", () => {
    const runs = [
      { text: "x".repeat(19_990), change: "same" as const },
      { text: "y".repeat(20), change: "removed" as const },
    ];
    const html = renderToStaticMarkup(<PassageText side="then" runs={runs} />);
    expect(html.match(/class="run-gone"/g)?.length).toBe(2);
    expect(html).toContain("Show all");
  });

  it("property 12: a lock then side shows the recorded facts and no page text", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), (s) => {
        const runs = alignTexts(`old ${s}`, `new ${s}`);
        const html = renderToStaticMarkup(
          <ThenPanel then={{ kind: "lock", lock: { writtenAt: "2019-03-12", title: "Guide", finalUrl: "https://a.example/guide", snapshotUrl: "https://web.archive.org/web/2019/https://a.example/", hasFingerprint: true }, estimate: 0.42 }} alignment={runs} />,
        );
        expect(html).toContain("links.lock kept a fingerprint of this page, not its text.");
        expect(html).toContain("About 42% of the text changed (estimate from the fingerprint)");
        expect(html).toContain("Guide");
        expect(html).toContain("12 March 2019");
        expect(html).toContain('href="https://web.archive.org/web/2019/https://a.example/"');
        expect(html).not.toContain("run-gone");
        expect(html).not.toContain("font-serif text-quote");
      }),
      { numRuns: 30 },
    );
  });

  it("links a lock snapshot only on web.archive.org", () => {
    const html = renderToStaticMarkup(<ThenPanel then={{ kind: "lock", lock: { snapshotUrl: "https://evil.example/x", hasFingerprint: false } }} />);
    expect(html).not.toContain("href");
    expect(html).not.toContain("kept a fingerprint");
  });

  it.each<[MissingWhy, string]>([
    ["no-date", "The date this link was added is unknown, so no archived copy can be chosen."],
    ["no-capture-near-date", "No archived copy exists within 365 days of the date this link was added."],
    ["no-record", "No record that this page ever existed."],
    ["archive-unavailable", "Not compared: the archive was slow or unavailable"],
    ["over-budget", "Not compared yet"],
    ["not-yet", "Not compared with the archive yet."],
  ])("explains a missing then side: %s", (why, copy) => {
    expect(renderToStaticMarkup(<ThenPanel then={{ kind: "missing", why }} />)).toContain(copy);
  });

  it("offers Try again when the archive was unavailable", () => {
    const html = renderToStaticMarkup(<ThenPanel then={{ kind: "missing", why: "archive-unavailable" }} onRetry={() => undefined} />);
    expect(html).toContain("Try again");
    expect(renderToStaticMarkup(<ThenPanel then={{ kind: "missing", why: "no-record" }} onRetry={() => undefined} />)).not.toContain("Try again");
  });

  it("states the archive pacing while fetching", () => {
    expect(renderToStaticMarkup(<ThenPanel then={{ kind: "fetching" }} />)).toContain("Fetching the archived copy (archive requests are paced 2 s apart)");
  });

  it("property 19: page text renders escaped on both sides", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (a, b) => {
        const t = `<script>alert(1)</script>${a}`;
        const n = `<img src=x onerror=alert(2)>${b}`;
        const al = alignTexts(t, n);
        const html =
          renderToStaticMarkup(<ThenPanel then={thenText(t)} alignment={al} />) +
          renderToStaticMarkup(<NowPanel now={nowText(n)} alignment={al} provenance={live} />) +
          renderToStaticMarkup(<ThenPanel then={{ kind: "lock", lock: { title: t, finalUrl: n, hasFingerprint: true } }} />);
        expect(html).not.toContain("<script");
        expect(html).not.toContain("<img");
      }),
      { numRuns: 50 },
    );
  });
});

describe("NowStatementView", () => {
  it("states what took the page's place with its evidence", () => {
    const s = nowStatement(finding({ evidence: { httpStatus: 404, redirectChain: [{ url: "https://moved.example/x", status: 301 }] } }));
    const html = renderToStaticMarkup(<NowStatementView statement={s} />);
    expect(html).toContain("Nothing. The server answers 404 Not Found.");
    expect(html).toContain("HTTP status");
    expect(html).toContain('href="https://moved.example/x"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain('target="_blank"');
  });

  it("shows the unknown statement without saying Nothing", () => {
    const s = nowStatement(finding({ verdict: "unknown", reasonCode: "http-429", evidence: { httpStatus: 429 } }));
    const html = renderToStaticMarkup(<NowStatementView statement={s} />);
    expect(html).toContain("This does not mean it is gone.");
    expect(html).not.toContain("Nothing.");
  });

  it("renders a vampire redirect as text with a copy button", () => {
    const s = nowStatement(finding({ verdict: "vampire", reasonCode: "hostile-redirect", evidence: { redirectChain: [{ url: "https://evil.example/", status: 302 }] } }));
    const html = renderToStaticMarkup(<NowStatementView statement={s} />);
    expect(html).not.toContain("href");
    expect(html).toContain("Copy");
  });
});
