/**
 * Round trip between the extractor and the patcher (R11.12, R11.13):
 * extract, patch, extract again, and find each new URL at the expected byte
 * position with every other byte unchanged.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { extractUrls } from "../src/extract/index.js";
import { patchFile } from "../src/patch/index.js";
import { makeMockBlameProvider } from "../src/ports/mocks/blame.js";
import type { FixCandidate, Finding, Occurrence } from "../src/types.js";

const noBlame = makeMockBlameProvider(null);

function fix(url: string): FixCandidate {
  return { url, confidence: 0.98, source: "live-redirect", autoApply: true };
}

function findingFor(occurrences: Occurrence[], fixes: FixCandidate[]): Finding {
  return {
    canonicalUrl: occurrences[0].canonicalUrl,
    fragment: occurrences[0].fragment,
    occurrences,
    verdict: "ghost",
    reasonCode: "http-404",
    confidence: 1,
    unverified: false,
    evidence: {},
    fixes,
    candidates: [],
    reRegistrationSignal: false,
  };
}

function groupByKey(occs: Occurrence[]): Map<string, Occurrence[]> {
  const m = new Map<string, Occurrence[]>();
  for (const o of occs) {
    const k = `${o.canonicalUrl}#${o.fragment ?? ""}`;
    m.set(k, [...(m.get(k) ?? []), o]);
  }
  return m;
}

/** Reference splice: replace each occurrence's byteRange, end to start. */
function splice(buf: Buffer, edits: Array<{ start: number; end: number; text: string }>): Buffer {
  let out = buf;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) {
    out = Buffer.concat([
      out.subarray(0, e.start),
      Buffer.from(e.text, "utf8"),
      out.subarray(e.end),
    ]);
  }
  return out;
}

/**
 * Extract, patch with `newUrlFor`, re-extract, and check positions.
 * Returns the patched buffer.
 */
async function roundTrip(
  text: string | Buffer,
  file: string,
  newUrlFor: (canonicalUrl: string) => string | undefined,
): Promise<Buffer> {
  const buf = typeof text === "string" ? Buffer.from(text, "utf8") : text;
  const before = await extractUrls(buf, file, noBlame, {});
  const findings: Finding[] = [];
  const edits: Array<{ start: number; end: number; text: string }> = [];
  for (const occs of groupByKey(before).values()) {
    const n = newUrlFor(occs[0].canonicalUrl);
    findings.push(findingFor(occs, n === undefined ? [] : [fix(n)]));
    if (n !== undefined) {
      for (const o of occs) {
        if (o.kind !== "bare-url") edits.push({ ...o.byteRange, text: n });
      }
    }
  }

  const res = patchFile(buf, file, findings, {});
  // Non-interference: identical to a plain splice of the URL ranges.
  expect(res.content).toEqual(splice(buf, edits));

  // Re-extract: same occurrences in the same order, URLs at shifted positions.
  const after = await extractUrls(res.content, file, noBlame, {});
  expect(after.length).toBe(before.length);
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  before.forEach((o, i) => {
    const shift = sorted
      .filter((e) => e.end <= o.byteRange.start)
      .reduce((acc, e) => acc + Buffer.byteLength(e.text, "utf8") - (e.end - e.start), 0);
    const edit = sorted.find((e) => e.start === o.byteRange.start);
    const expectedRaw = edit ? edit.text : o.rawUrl;
    expect(after[i].rawUrl).toBe(expectedRaw);
    expect(after[i].kind).toBe(o.kind);
    expect(after[i].byteRange.start).toBe(o.byteRange.start + shift);
    expect(after[i].byteRange.end).toBe(
      o.byteRange.start + shift + Buffer.byteLength(expectedRaw, "utf8"),
    );
    expect(after[i].line).toBe(o.line);
  });

  // Idempotence at file level: the same findings change nothing the second time.
  const again = patchFile(res.content, file, findings, {});
  expect(again.content).toEqual(res.content);
  expect(again.changed).toBe(false);
  return res.content;
}

describe("extract → patch → extract", () => {
  it("Markdown with BOM, CRLF, non-ASCII text, parens, escapes, entities and several links per line", async () => {
    const text = [
      "\uFEFF# Ünïcødé — 日本語",
      "",
      "[Wiki (ß)](https://en.wikipedia.org/wiki/Foo_(bar)) [esc](https://old.example.org/a\\_b?x=1&amp;y=2) <https://auto.example.org/x>",
      'Bare https://lit.example.org/p, and ![😀 img](https://img.example.org/i.png "t").',
      "",
      "`https://code.example.org/not-a-link` and",
      "",
      "```",
      "[c](https://fenced.example.org/no)",
      "```",
      "",
      "[ref]: <https://ref.example.org/with space> 'title'",
      "",
    ].join("\r\n");
    const replacements: Record<string, string> = {
      "https://en.wikipedia.org/wiki/Foo_(bar)": "https://en.wikipedia.org/wiki/Foo_(baz_qux)",
      "https://old.example.org/a_b?x=1&y=2": "https://new.example.org/ü/日本",
      "https://auto.example.org/x": "https://auto.example.org/",
      "https://lit.example.org/p": "https://lit.example.org/much/longer/path",
      "https://img.example.org/i.png": "https://img.example.org/i2.png",
      "https://ref.example.org/with%20space": "https://ref.example.org/no-space",
    };
    const before = await extractUrls(Buffer.from(text, "utf8"), "doc.md", noBlame, {});
    expect(before.map((o) => o.canonicalUrl).sort()).toEqual(Object.keys(replacements).sort());
    const out = await roundTrip(text, "doc.md", (c) => replacements[c]);
    expect(out.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(out.toString("utf8")).toContain("`https://code.example.org/not-a-link`");
    expect(out.toString("utf8").split("\r\n").length).toBe(text.split("\r\n").length);
  });

  it("HTML with BOM, CRLF, entities and two links on one line", async () => {
    const text =
      '\uFEFF<p>Grüße</p>\r\n<p><a href="https://a.example.org/?q=1&amp;r=2">Ä</a> <img src=\'https://b.example.org/i.png\' alt="ö"></p>\r\n';
    await roundTrip(text, "x.html", (c) =>
      c.startsWith("https://a.") ? "https://a.example.org/new" : "https://b.example.org/日本.png",
    );
  });

  it("package.json with CRLF", async () => {
    const text =
      '{\r\n  "homepage": "https://h.example.org",\r\n  "bugs": {"url": "https://b.example.org/issues"},\r\n  "funding": ["https://f.example.org/1"]\r\n}\r\n';
    await roundTrip(text, "package.json", (c) => `${c}/moved`);
  });

  it("leaves bare-url occurrences in text files untouched", async () => {
    const text = "see https://old.example.org/x\r\n";
    const out = await roundTrip(text, "notes.txt", () => "https://new.example.org/");
    expect(out.toString()).toBe(text);
  });

  it("property: Markdown documents round-trip for any subset of fixes", async () => {
    const word = fc.constantFrom("alpha", "Grüße", "日本語", "😀", "naïve", "x", "—", "ok.");
    const textArb = fc.array(word, { minLength: 0, maxLength: 4 }).map((ws) => ws.join(" "));
    const pathArb = fc.constantFrom(
      "",
      "a",
      "wiki/Foo_(bar)",
      "a\\_b",
      "q?x=1&amp;y=2",
      "ü",
      "p#frag",
    );
    const linkArb = fc.record({
      form: fc.constantFrom("inline", "image", "autolink", "angle"),
      host: fc.integer({ min: 0, max: 3 }),
      path: pathArb,
      label: fc.constantFrom("label", "Ünï", "日本", "😀 x"),
    });
    const lineArb = fc.array(fc.oneof(textArb, linkArb), { minLength: 1, maxLength: 5 });
    const docArb = fc.record({
      bom: fc.boolean(),
      eol: fc.constantFrom("\n", "\r\n"),
      lines: fc.array(lineArb, { minLength: 1, maxLength: 5 }),
      newPaths: fc.array(
        fc.option(fc.constantFrom("n", "new/ü", "w_(x)", "deep/er/path"), { nil: undefined }),
        {
          minLength: 8,
          maxLength: 8,
        },
      ),
    });

    await fc.assert(
      fc.asyncProperty(docArb, async ({ bom, eol, lines, newPaths }) => {
        const rendered = lines.map((parts) =>
          parts
            .map((p) => {
              if (typeof p === "string") return p;
              const url = `https://h${p.host}.example.org/${p.path}`;
              switch (p.form) {
                case "inline":
                  return `[${p.label}](${url})`;
                case "image":
                  return `![${p.label}](${url})`;
                case "autolink":
                  return `<${url}>`;
                case "angle":
                  return `[${p.label}](<${url}>)`;
              }
            })
            .join(" "),
        );
        // Blank lines between paragraphs keep every line a plain paragraph.
        const text = (bom ? "\uFEFF" : "") + rendered.join(eol + eol) + eol;
        const keys: string[] = [];
        await roundTrip(text, "p.md", (canonical) => {
          if (!keys.includes(canonical)) keys.push(canonical);
          const np = newPaths[keys.indexOf(canonical) % newPaths.length];
          return np === undefined ? undefined : `https://fixed.example.org/${np}`;
        });
      }),
      { numRuns: 150 },
    );
  });
});
