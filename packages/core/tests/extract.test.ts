/**
 * Tests for src/extract/ — extractUrls and the per-file-type handlers.
 *
 * Every test also checks the core byte-range invariant: the bytes of the
 * input Buffer at `byteRange` decode to exactly `rawUrl`.
 */

import { describe, it, expect } from "vitest";
import { extractUrls, extractUrlsWithSkipped, toPosixPath } from "../src/extract/index.js";
import { makeMockBlameProvider } from "../src/ports/mocks/blame.js";
import type { BlameProvider } from "../src/ports/blame.js";
import type { Occurrence } from "../src/types.js";
import type { NecroConfig } from "../src/config.js";
import { normalizeUrl } from "../src/normalize/index.js";
import * as fc from "fast-check";

const noBlame = makeMockBlameProvider(null);
const cfg: NecroConfig = {};

function bytesAt(buf: Buffer, r: { start: number; end: number }): string {
  return buf.subarray(r.start, r.end).toString("utf8");
}

function assertRanges(buf: Buffer, occs: Occurrence[]): void {
  for (const o of occs) {
    expect(bytesAt(buf, o.byteRange)).toBe(o.rawUrl);
    expect(o.nodeRange.start).toBeLessThanOrEqual(o.byteRange.start);
    expect(o.nodeRange.end).toBeGreaterThanOrEqual(o.byteRange.end);
  }
}

async function md(
  text: string,
  file = "docs/readme.md",
): Promise<{ buf: Buffer; occs: Occurrence[] }> {
  const buf = Buffer.from(text, "utf8");
  const occs = await extractUrls(buf, file, noBlame, cfg);
  assertRanges(buf, occs);
  return { buf, occs };
}

// ── Markdown ─────────────────────────────────────────────────────────────────

describe("markdown extraction", () => {
  it("extracts an inline link with byteRange, nodeRange, kind and linkText", async () => {
    const text = "See [the docs](https://example.org/docs) now.\n";
    const { buf, occs } = await md(text);
    expect(occs).toHaveLength(1);
    const o = occs[0];
    expect(o.kind).toBe("inline-link");
    expect(o.rawUrl).toBe("https://example.org/docs");
    expect(o.url).toBe("https://example.org/docs");
    expect(o.canonicalUrl).toBe("https://example.org/docs");
    expect(o.fragment).toBeUndefined();
    expect(o.linkText).toBe("the docs");
    expect(o.file).toBe("docs/readme.md");
    expect(o.line).toBe(1);
    expect(o.col).toBe(16);
    expect(bytesAt(buf, o.nodeRange)).toBe("[the docs](https://example.org/docs)");
    expect(o.openTagEnd).toBeUndefined();
    expect(o.linkedAt).toBeUndefined();
  });

  it("extracts images, autolinks, GFM literal URLs and reference definitions", async () => {
    const text = [
      "![logo](https://img.example.org/logo.png)",
      "",
      "Auto <https://auto.example.org/a> and bare https://lit.example.org/b here.",
      "",
      "Use [ref link][r].",
      "",
      '[r]: https://ref.example.org/c "Title"',
      "",
    ].join("\n");
    const { buf, occs } = await md(text);
    const byKind = Object.fromEntries(occs.map((o) => [o.rawUrl, o]));

    const img = byKind["https://img.example.org/logo.png"];
    expect(img.kind).toBe("image");
    expect(img.linkText).toBe("logo");
    expect(bytesAt(buf, img.nodeRange)).toBe("![logo](https://img.example.org/logo.png)");

    const auto = byKind["https://auto.example.org/a"];
    expect(auto.kind).toBe("autolink");
    expect(bytesAt(buf, auto.nodeRange)).toBe("<https://auto.example.org/a>");
    expect(auto.line).toBe(3);

    const lit = byKind["https://lit.example.org/b"];
    expect(lit.kind).toBe("autolink");
    expect(bytesAt(buf, lit.nodeRange)).toBe("https://lit.example.org/b");

    const def = byKind["https://ref.example.org/c"];
    expect(def.kind).toBe("inline-link");
    expect(def.linkText).toBe("r");
    expect(def.line).toBe(7);
    expect(bytesAt(buf, def.nodeRange)).toBe('[r]: https://ref.example.org/c "Title"');
    expect(occs).toHaveLength(4);
  });

  it("ignores URLs in fenced code blocks, indented code and inline code", async () => {
    const text = [
      "Text `https://inline-code.example.org/x` text.",
      "",
      "```",
      "https://fenced.example.org/y [a](https://fenced.example.org/z)",
      "```",
      "",
      "    https://indented.example.org/w",
      "",
      "~~~md",
      "<https://tilde.example.org/v>",
      "~~~",
      "",
      "[real](https://real.example.org/)",
      "",
    ].join("\n");
    const { occs } = await md(text);
    expect(occs.map((o) => o.rawUrl)).toEqual(["https://real.example.org/"]);
  });

  it("keeps balanced parentheses in URLs and stops at the closing paren", async () => {
    const text =
      "[Foo](https://en.wikipedia.org/wiki/Foo_(bar)) and (see https://en.wikipedia.org/wiki/Baz_(qux)).\n";
    const { occs } = await md(text);
    expect(occs.map((o) => o.rawUrl)).toEqual([
      "https://en.wikipedia.org/wiki/Foo_(bar)",
      "https://en.wikipedia.org/wiki/Baz_(qux)",
    ]);
  });

  it("records rawUrl as written for backslash escapes and HTML entities", async () => {
    const text =
      "[a](https://example.org/a\\_b?x=1&amp;y=2) [b](<https://example.org/with space>)\n";
    const { occs } = await md(text);
    expect(occs).toHaveLength(2);
    expect(occs[0].rawUrl).toBe("https://example.org/a\\_b?x=1&amp;y=2");
    expect(occs[0].url).toBe("https://example.org/a_b?x=1&y=2");
    expect(occs[1].rawUrl).toBe("https://example.org/with space");
    expect(occs[1].url).toBe("https://example.org/with space");
    expect(occs[1].canonicalUrl).toBe("https://example.org/with%20space");
  });

  it("keeps %25 escapes so the URL is checked at the address as written", async () => {
    const text =
      "[pct](https://en.wikipedia.org/wiki/100%25) and [twice](https://example.org/a%2520b)\n";
    const { occs } = await md(text);
    expect(occs).toHaveLength(2);
    expect(occs[0].url).toBe("https://en.wikipedia.org/wiki/100%25");
    expect(occs[0].canonicalUrl).toBe("https://en.wikipedia.org/wiki/100%25");
    expect(occs[1].url).toBe("https://example.org/a%2520b");
    expect(occs[1].canonicalUrl).toBe("https://example.org/a%2520b");
  });

  it("keeps percent escapes in bare URLs and HTML attributes", async () => {
    const html = '<a href="https://example.org/a%2520b">x</a>';
    const h = await extractUrls(Buffer.from(html), "i.html", noBlame, cfg);
    expect(h[0].canonicalUrl).toBe("https://example.org/a%2520b");
    const t = await extractUrls(
      Buffer.from("see https://en.wikipedia.org/wiki/100%25\n"),
      "notes.txt",
      noBlame,
      cfg,
    );
    expect(t[0].url).toBe("https://en.wikipedia.org/wiki/100%25");
    expect(t[0].canonicalUrl).toBe("https://en.wikipedia.org/wiki/100%25");
  });

  it("property: canonicalUrl equals normalizeUrl of the URL as written", async () => {
    // Entity references are decoded by Markdown, so the written text would not be the URL.
    const entity = /&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/;
    const urls = fc
      .webUrl({ withQueryParameters: true, withFragments: true })
      .filter((u) => !entity.test(u));
    await fc.assert(
      fc.asyncProperty(urls, async (url) => {
        let expected: string;
        try {
          expected = normalizeUrl(url);
        } catch {
          fc.pre(false);
          return;
        }
        const { occs } = await md(`See [link](<${url}>) here.\n`);
        expect(occs).toHaveLength(1);
        expect(occs[0].rawUrl).toBe(url);
        expect(occs[0].canonicalUrl).toBe(expected);
      }),
      { numRuns: 200 },
    );
  });

  it("handles several links on one line with correct columns", async () => {
    const text =
      "[a](https://a.example.org/1) [b](https://b.example.org/2) <https://c.example.org/3>\n";
    const { occs } = await md(text);
    expect(occs.map((o) => [o.rawUrl, o.line, o.col])).toEqual([
      ["https://a.example.org/1", 1, 5],
      ["https://b.example.org/2", 1, 34],
      ["https://c.example.org/3", 1, 60],
    ]);
  });

  it("handles a nested image inside a link", async () => {
    const text = "[![badge](https://img.example.org/b.svg)](https://ci.example.org/build)\n";
    const { buf, occs } = await md(text);
    expect(occs.map((o) => o.kind)).toEqual(["image", "inline-link"]);
    expect(occs[1].rawUrl).toBe("https://ci.example.org/build");
    expect(occs[1].linkText).toBe("badge");
    expect(bytesAt(buf, occs[1].nodeRange)).toBe(text.trimEnd());
    expect(occs[0].rawUrl).toBe("https://img.example.org/b.svg");
  });

  it("preserves byte offsets with a UTF-8 BOM, CRLF and non-ASCII text", async () => {
    const text =
      "\uFEFF# Ünïcødé 標題\r\n\r\nLíne [日本語のリンク](https://例え.jp/パス?q=ü) and [😀](https://emoji.example.org/x)\r\n";
    const buf = Buffer.from(text, "utf8");
    expect(buf.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    const occs = await extractUrls(buf, "a.md", noBlame, cfg);
    assertRanges(buf, occs);
    expect(occs).toHaveLength(2);
    expect(occs[0].rawUrl).toBe("https://例え.jp/パス?q=ü");
    expect(occs[0].linkText).toBe("日本語のリンク");
    expect(occs[0].line).toBe(3);
    expect(occs[0].col).toBe(16);
    expect(occs[0].canonicalUrl.startsWith("https://xn--")).toBe(true);
    expect(occs[1].linkText).toBe("😀");
    expect(occs[1].line).toBe(3);
  });

  it("does not count the BOM as a column on line 1", async () => {
    const { occs } = await md("\uFEFF<https://a.example.org/>\n");
    expect(occs[0].col).toBe(2);
  });

  it("extracts fragments separately from the canonical URL", async () => {
    const { occs } = await md("[x](https://Example.ORG:443/page#Section-2)\n");
    expect(occs[0].canonicalUrl).toBe("https://example.org/page");
    expect(occs[0].fragment).toBe("Section-2");
  });

  it("extracts href and src from raw HTML inside Markdown as HTML kinds", async () => {
    const text = '<p align="center">\n  <a href="https://html.example.org/a">Home</a>\n</p>\n';
    const { buf, occs } = await md(text);
    expect(occs).toHaveLength(1);
    expect(occs[0].kind).toBe("html-href");
    expect(occs[0].linkText).toBe("Home");
    expect(bytesAt(buf, occs[0].nodeRange)).toBe('<a href="https://html.example.org/a">Home</a>');
  });

  it("falls back to bare-url for URLs Markdown does not link", async () => {
    const text = "<!-- moved to https://comment.example.org/x -->\n";
    const { occs } = await md(text);
    expect(occs).toHaveLength(1);
    expect(occs[0].kind).toBe("bare-url");
    expect(occs[0].rawUrl).toBe("https://comment.example.org/x");
  });

  it("does not report relative links or bare anchors", async () => {
    const { occs } = await md("[a](./other.md) [b](#top) [c](/abs/path)\n");
    expect(occs).toEqual([]);
  });

  it("parses MDX files including JSX attribute URLs", async () => {
    const text =
      'import X from "./x.js"\n\n# Title\n\n<Card href="https://mdx.example.org/card" />\n\n[link](https://mdx.example.org/link)\n';
    const { occs } = await md(text, "docs/page.mdx");
    expect(occs.map((o) => [o.rawUrl, o.kind])).toEqual([
      ["https://mdx.example.org/card", "bare-url"],
      ["https://mdx.example.org/link", "inline-link"],
    ]);
  });
});

// ── HTML ─────────────────────────────────────────────────────────────────────

describe("html extraction", () => {
  const html = [
    "<!DOCTYPE html>",
    "<html><head>",
    '  <link rel="stylesheet" href="https://cdn.example.org/s.css">',
    "  <script src='https://cdn.example.org/app.js'></script>",
    "</head><body>",
    '  <A HREF="https://example.org/?a=1&amp;b=2" class="x">Read <b>more</b></A>',
    '  <img alt="Logo" src=https://img.example.org/logo.png>',
    '  <video><source src="https://media.example.org/v.mp4"></video>',
    '  <a href="mailto:someone@example.org">mail</a>',
    '  <a href="/relative">rel</a>',
    "</body></html>",
    "",
  ].join("\n");

  it("extracts href/src on a, img, link, script and source with exact ranges", async () => {
    const buf = Buffer.from(html, "utf8");
    const occs = await extractUrls(buf, "site/index.html", noBlame, cfg);
    assertRanges(buf, occs);
    expect(occs.map((o) => [o.rawUrl, o.kind])).toEqual([
      ["https://cdn.example.org/s.css", "html-href"],
      ["https://cdn.example.org/app.js", "html-src"],
      ["https://example.org/?a=1&amp;b=2", "html-href"],
      ["https://img.example.org/logo.png", "html-src"],
      ["https://media.example.org/v.mp4", "html-src"],
    ]);
  });

  it("records nodeRange over the full <a> element and openTagEnd at its '>'", async () => {
    const buf = Buffer.from(html, "utf8");
    const occs = await extractUrls(buf, "site/index.html", noBlame, cfg);
    const a = occs[2];
    expect(a.url).toBe("https://example.org/?a=1&b=2");
    expect(a.linkText).toBe("Read more");
    expect(a.line).toBe(6);
    expect(bytesAt(buf, a.nodeRange)).toBe(
      '<A HREF="https://example.org/?a=1&amp;b=2" class="x">Read <b>more</b></A>',
    );
    expect(a.openTagEnd).toBeDefined();
    expect(buf[a.openTagEnd as number]).toBe(">".charCodeAt(0));
    expect(buf.subarray(a.nodeRange.start, (a.openTagEnd as number) + 1).toString()).toBe(
      '<A HREF="https://example.org/?a=1&amp;b=2" class="x">',
    );

    const img = occs[3];
    expect(img.linkText).toBe("Logo");
    expect(img.openTagEnd).toBeUndefined();
    const link = occs[0];
    expect(link.openTagEnd).toBeUndefined();
  });

  it("keeps byte offsets correct for HTML with BOM, CRLF and multi-byte text", async () => {
    const text =
      '\uFEFF<p>Grüße — 你好</p>\r\n<p><a href="https://example.org/ß">Straße</a></p>\r\n';
    const buf = Buffer.from(text, "utf8");
    const occs = await extractUrls(buf, "x.htm", noBlame, cfg);
    assertRanges(buf, occs);
    expect(occs).toHaveLength(1);
    expect(occs[0].line).toBe(2);
    expect(occs[0].col).toBe(13);
    expect(buf[occs[0].openTagEnd as number]).toBe(0x3e);
    expect(bytesAt(buf, occs[0].nodeRange)).toBe('<a href="https://example.org/ß">Straße</a>');
  });
});

// ── package.json ─────────────────────────────────────────────────────────────

describe("package.json extraction", () => {
  it("extracts homepage, repository.url, bugs.url and every funding form", async () => {
    const pkg = `{
  "name": "demo",
  "description": "see https://not-a-field.example.org",
  "homepage": "https:\\/\\/home.example.org",
  "repository": { "type": "git", "url": "https://github.com/o/r" },
  "bugs": { "url": "https://github.com/o/r/issues" },
  "funding": [
    "https://fund.example.org/a",
    { "type": "x", "url": "https://fund.example.org/b" }
  ]
}
`;
    const buf = Buffer.from(pkg, "utf8");
    const occs = await extractUrls(buf, "package.json", noBlame, cfg);
    assertRanges(buf, occs);
    expect(occs.map((o) => [o.linkText, o.rawUrl, o.url])).toEqual([
      ["homepage", "https:\\/\\/home.example.org", "https://home.example.org"],
      ["repository.url", "https://github.com/o/r", "https://github.com/o/r"],
      ["bugs.url", "https://github.com/o/r/issues", "https://github.com/o/r/issues"],
      ["funding[0]", "https://fund.example.org/a", "https://fund.example.org/a"],
      ["funding[1].url", "https://fund.example.org/b", "https://fund.example.org/b"],
    ]);
    for (const o of occs) {
      expect(o.kind).toBe("pkg-field");
      expect(bytesAt(buf, o.nodeRange)).toBe(`"${o.rawUrl}"`);
    }
  });

  it("accepts funding as a single string or a single object", async () => {
    const a = await extractUrls(
      Buffer.from('{"funding": "https://f.example.org/s"}'),
      "pkgs/x/package.json",
      noBlame,
      cfg,
    );
    expect(a.map((o) => o.rawUrl)).toEqual(["https://f.example.org/s"]);
    const b = await extractUrls(
      Buffer.from('{"funding": {"url": "https://f.example.org/o"}}'),
      "package.json",
      noBlame,
      cfg,
    );
    expect(b.map((o) => [o.linkText, o.rawUrl])).toEqual([
      ["funding.url", "https://f.example.org/o"],
    ]);
  });

  it("checks the https part of a git+https repository URL", async () => {
    const pkg = `{
  "repository": { "type": "git", "url": "git+https://github.com/owner/repo.git" },
  "bugs": "git+http://bugs.example.org/x"
}
`;
    const buf = Buffer.from(pkg, "utf8");
    const res = await extractUrlsWithSkipped(buf, "package.json", noBlame, cfg);
    assertRanges(buf, res.occurrences);
    expect(res.skipped).toEqual([]);
    expect(res.occurrences.map((o) => [o.linkText, o.rawUrl, o.url, o.canonicalUrl])).toEqual([
      [
        "repository.url",
        "https://github.com/owner/repo.git",
        "https://github.com/owner/repo.git",
        "https://github.com/owner/repo.git",
      ],
      [
        "bugs",
        "http://bugs.example.org/x",
        "http://bugs.example.org/x",
        "http://bugs.example.org/x",
      ],
    ]);
    const repo = res.occurrences[0];
    expect(repo.kind).toBe("pkg-field");
    expect(bytesAt(buf, repo.nodeRange)).toBe('"git+https://github.com/owner/repo.git"');
    expect(bytesAt(buf, { start: repo.byteRange.start - 4, end: repo.byteRange.start })).toBe(
      "git+",
    );
    expect(repo.col).toBe(46);
  });

  it("still skips other git+ schemes in package.json", async () => {
    const buf = Buffer.from('{"repository": "git+ssh://git@github.com/o/r.git"}');
    const res = await extractUrlsWithSkipped(buf, "package.json", noBlame, cfg);
    expect(res.occurrences).toEqual([]);
    expect(res.skipped.map((f) => f.occurrences[0].rawUrl)).toEqual([
      "git+ssh://git@github.com/o/r.git",
    ]);
  });

  it("falls back to the bare-url regex when package.json is not valid JSON", async () => {
    const buf = Buffer.from('{ "homepage": "https://broken.example.org", ');
    const occs = await extractUrls(buf, "package.json", noBlame, cfg);
    expect(occs.map((o) => [o.rawUrl, o.kind])).toEqual([
      ["https://broken.example.org", "bare-url"],
    ]);
  });
});

// ── Bare URLs in other text files ────────────────────────────────────────────

describe("bare-url extraction", () => {
  it("extracts URLs from other text files and trims trailing punctuation", async () => {
    const text =
      "# comment: https://a.example.org/x.\r\nurl=(https://b.example.org/wiki/Foo_(bar)), 'https://c.example.org/q?a=1';\r\nnot xhttps://d.example.org\r\n";
    const buf = Buffer.from(text, "utf8");
    const occs = await extractUrls(buf, "src/main.py", noBlame, cfg);
    assertRanges(buf, occs);
    expect(occs.map((o) => [o.rawUrl, o.line])).toEqual([
      ["https://a.example.org/x", 1],
      ["https://b.example.org/wiki/Foo_(bar)", 2],
      ["https://c.example.org/q?a=1", 2],
    ]);
    for (const o of occs) {
      expect(o.kind).toBe("bare-url");
      expect(o.nodeRange).toEqual(o.byteRange);
      expect(o.linkText).toBe("");
    }
  });

  it("returns nothing for binary content", async () => {
    const buf = Buffer.concat([Buffer.from("https://bin.example.org "), Buffer.from([0, 1, 2, 3])]);
    expect(await extractUrls(buf, "img.png", noBlame, cfg)).toEqual([]);
  });
});

// ── Skipping: ignoreUrls and non-http schemes ────────────────────────────────

describe("ignoreUrls and non-http schemes", () => {
  const text =
    "[a](https://keep.example.org/) [b](https://internal.corp.example/x) [m](mailto:me@example.org) [f](ftp://files.example.org/f)\n";
  const buf = Buffer.from(text, "utf8");
  const config: NecroConfig = { ignoreUrls: ["https://*.corp.example/*"] };

  it("suppresses ignored URLs and non-http schemes from extractUrls output", async () => {
    const occs = await extractUrls(buf, "a.md", noBlame, config);
    expect(occs.map((o) => o.rawUrl)).toEqual(["https://keep.example.org/"]);
  });

  it("records them as unknown/skipped findings without any network check", async () => {
    const res = await extractUrlsWithSkipped(buf, "a.md", noBlame, config);
    expect(res.occurrences.map((o) => o.rawUrl)).toEqual(["https://keep.example.org/"]);
    expect(res.skipped.map((f) => [f.verdict, f.reasonCode, f.confidence])).toEqual([
      ["unknown", "skipped", 0],
      ["unknown", "skipped", 0],
      ["unknown", "skipped", 0],
    ]);
    const raws = res.skipped.map((f) => f.occurrences[0].rawUrl);
    expect(raws).toEqual([
      "https://internal.corp.example/x",
      "mailto:me@example.org",
      "ftp://files.example.org/f",
    ]);
    for (const f of res.skipped) {
      expect(f.fixes).toEqual([]);
      expect(f.candidates).toEqual([{ verdict: "unknown", reasonCode: "skipped", confidence: 0 }]);
      expect(f.evidence).toEqual({});
      expect(f.unverified).toBe(false);
      expect(f.reRegistrationSignal).toBe(false);
    }
  });

  it("treats regex syntax in an ignoreUrls entry as literal wildcard text", async () => {
    const occs = await extractUrls(buf, "a.md", noBlame, { ignoreUrls: ["(unclosed", "corp\\.example"] });
    expect(occs.map((o) => o.rawUrl)).toEqual(["https://keep.example.org/", "https://internal.corp.example/x"]);
  });
});

// ── Blame and paths ──────────────────────────────────────────────────────────

describe("blame and file paths", () => {
  it("calls blame.getLinkedAt(file, line) and fills linkedAt", async () => {
    const calls: Array<[string, number]> = [];
    const d = new Date("2020-05-01T00:00:00Z");
    const blame: BlameProvider = {
      async getLinkedAt(file: string, line: number) {
        calls.push([file, line]);
        return line === 3 ? d : null;
      },
    };
    const text = "[a](https://a.example.org/)\n\n[b](https://b.example.org/)\n";
    const occs = await extractUrls(Buffer.from(text), ".\\docs\\x.md", blame, cfg);
    expect(occs.map((o) => o.file)).toEqual(["docs/x.md", "docs/x.md"]);
    expect(occs[0].linkedAt).toBeUndefined();
    expect(occs[1].linkedAt).toEqual(d);
    expect(calls.sort()).toEqual([
      ["docs/x.md", 1],
      ["docs/x.md", 3],
    ]);
  });

  it("normalises paths to POSIX with no leading ./", () => {
    expect(toPosixPath("docs\\guide\\a.md")).toBe("docs/guide/a.md");
    expect(toPosixPath("./a/../b/c.md")).toBe("b/c.md");
    expect(toPosixPath("a.md")).toBe("a.md");
  });
});
