/**
 * Tests for src/seance/readability.ts: main-text extraction from HTML.
 */

import { describe, it, expect } from "vitest";
import {
  extractMainText,
  extractVisibleText,
  MAX_ELEMENTS,
  MAX_NESTING_DEPTH,
  parseDocument,
  parsePage,
} from "../src/seance/readability.js";

const ARTICLE = `<!doctype html>
<html><head><title>Release notes</title>
<style>body { color: red; }</style>
<script>window.tracking = "should not appear";</script>
</head>
<body>
  <nav><a href="/">Home</a> <a href="/docs">Docs</a> <a href="/blog">Blog</a></nav>
  <article>
    <h1>Version 2 is here</h1>
    <p>We rewrote the scheduler so that every host gets a fair share of the
    connection pool. This change removes the head-of-line blocking that users
    reported when one slow host held every permit for minutes at a time.</p>
    <p>The cache layer now revives dates on read and never stores DNS errors,
    which means a flaky resolver can no longer poison results for a whole week.
    Upgrading requires no configuration changes for most projects.</p>
    <p>Thanks to everyone who filed issues and tested the release candidates
    over the past month; the final release includes forty fixes in total.</p>
  </article>
  <footer>Copyright 2024 Example Org. All rights reserved.</footer>
</body></html>`;

describe("extractMainText", () => {
  it("returns the article text without scripts, styles or markup", () => {
    const text = extractMainText(ARTICLE);
    expect(text).toContain("We rewrote the scheduler");
    expect(text).toContain("forty fixes in total");
    expect(text).not.toContain("should not appear");
    expect(text).not.toContain("color: red");
    expect(text).not.toMatch(/<[a-z]/i);
    // Readability drops page chrome around the article.
    expect(text).not.toContain("All rights reserved");
  });

  it("collapses whitespace into single spaces", () => {
    const text = extractMainText(ARTICLE);
    expect(text).not.toMatch(/\s{2,}/);
    expect(text).toBe(text.trim());
  });

  it("falls back to visible body text for short pages", () => {
    const html =
      "<html><head><title>404</title></head><body><h1>Page not found</h1><p>Sorry.</p></body></html>";
    const text = extractMainText(html);
    expect(text).toContain("Page not found");
    expect(text).toContain("Sorry.");
  });

  it("returns an empty string for an empty JavaScript shell", () => {
    const html = `<html><head><script src="/app.js"></script></head>
      <body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript></body></html>`;
    expect(extractMainText(html)).toBe("");
  });

  it("returns an empty string for empty or non-HTML input", () => {
    expect(extractMainText("")).toBe("");
    expect(extractMainText("   ")).toBe("");
  });

  it("handles plain text input", () => {
    expect(extractMainText("just some words")).toBe("just some words");
  });

  it("does not throw on malformed HTML", () => {
    expect(() =>
      extractMainText("<html><body><p>unclosed <b>tags <div></span>text"),
    ).not.toThrow();
    expect(extractMainText("<p>unclosed <b>tags")).toContain("unclosed tags");
  });
});

describe("extractVisibleText", () => {
  it("keeps literal angle brackets and decodes entities", () => {
    expect(extractVisibleText("<p>a < b &amp;&amp; c > d</p>")).toBe("a < b && c > d");
    expect(extractVisibleText("<p>x <3 y</p><p>1 <= 2</p>")).toBe("x <3 y 1 <= 2");
  });

  it("drops comments and does not treat their contents as markup", () => {
    expect(extractVisibleText("<p>a<!-- <div>hidden</div> -->b</p>")).toBe("ab");
  });

  it("keeps a closing angle bracket inside a quoted attribute value", () => {
    expect(extractVisibleText(`<p title="a > b">shown</p>`)).toBe("shown");
  });
});

describe("parseDocument", () => {
  it("exposes title, attributes and raw-text elements as before", () => {
    const doc = parseDocument(
      `<html><head><title>A &amp; B <b>bold</b></title><script src="https://cdn.acme.dev/x.js">if (a<b) {}</script></head>` +
        `<body><iframe src='//frames.acme.dev/f'></iframe><textarea>1 < 2</textarea><svg><path d="M0"/><rect/></svg><p>after</p></body></html>`,
    );
    expect(doc.title).toBe("A & B <b>bold</b>");
    expect(doc.querySelector("script")?.getAttribute("src")).toBe("https://cdn.acme.dev/x.js");
    expect(doc.querySelector("iframe")?.getAttribute("src")).toBe("//frames.acme.dev/f");
    expect(doc.querySelector("textarea")?.textContent).toBe("1 < 2");
    expect(doc.querySelector("svg > rect")).not.toBeNull();
    expect(doc.querySelector("body > p")?.textContent).toBe("after");
  });

  it("closes paragraphs and list items the way the HTML parser does", () => {
    const doc = parseDocument(`<ul>${"<li>item ".repeat(1000)}</ul>${"<p>para ".repeat(1000)}<div id="end">end</div>`);
    expect(doc.querySelectorAll("li")).toHaveLength(1000);
    expect(doc.querySelectorAll("p")).toHaveLength(1000);
    expect(doc.querySelector("#end")?.parentElement?.tagName).toBe("BODY");
  });

  it("caps nesting depth instead of building a 20 000-level tree", () => {
    const html = `${"<div>".repeat(20_000)}<h2 id="deep">Deep</h2>${"</div>".repeat(20_000)}<p id="after">after</p>`;
    const doc = parseDocument(html);
    let depth = 0;
    for (let el: Element | null = doc.querySelector("#deep"); el; el = el.parentElement) depth++;
    expect(depth).toBeGreaterThan(0);
    expect(depth).toBeLessThanOrEqual(MAX_NESTING_DEPTH + 3);
    expect(doc.querySelector("#after")?.parentElement?.tagName).toBe("BODY");
  });

  it("stops after MAX_ELEMENTS elements and says so", () => {
    const html = `<p>start</p>${"<span>x</span>".repeat(MAX_ELEMENTS)}<p id="late">late</p>`;
    const page = parsePage(html);
    expect(page.truncated).toBe(true);
    expect(page.doc.querySelector("#late")).toBeNull();
    expect(page.doc.body.textContent).toContain("start");
    expect(parsePage("<p>small</p>").truncated).toBe(false);
  });

  it("does not throw on 100 000 open div tags", () => {
    const html = `${"<div>".repeat(100_000)}text`;
    expect(() => parseDocument(html)).not.toThrow();
  });
});

describe("extractVisibleText (more)", () => {
  it("includes navigation and footer text but no script contents", () => {
    const text = extractVisibleText(ARTICLE);
    expect(text).toContain("Home Docs Blog");
    expect(text).toContain("Copyright 2024");
    expect(text).not.toContain("should not appear");
  });

  it("excludes template and noscript contents", () => {
    const html =
      "<body><template><p>hidden template</p></template><noscript>enable js</noscript><p>shown</p></body>";
    expect(extractVisibleText(html)).toBe("shown");
  });
});
