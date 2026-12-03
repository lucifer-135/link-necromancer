/**
 * Tests for src/patch/ — applyPatch, patchFile, applyFixes and Robust Links.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { applyFixes, applyPatch, patchFile } from "../src/patch/index.js";
import type { PatchIo } from "../src/patch/index.js";
import { robustLinksAttributes, snapshotDate } from "../src/patch/robust-links.js";
import { extractUrls } from "../src/extract/index.js";
import { makeMockBlameProvider } from "../src/ports/mocks/blame.js";
import { NecroError } from "../src/config.js";
import type { FixCandidate, Finding, Occurrence } from "../src/types.js";
import type { Verdict } from "../src/verdicts.js";

const noBlame = makeMockBlameProvider(null);
const SNAP = "https://web.archive.org/web/20190102030405id_/https://old.example.org/a";

async function occurrencesOf(text: string, file: string): Promise<Occurrence[]> {
  return extractUrls(Buffer.from(text, "utf8"), file, noBlame, {});
}

function fix(url: string, over: Partial<FixCandidate> = {}): FixCandidate {
  return { url, confidence: 0.98, source: "live-redirect", autoApply: true, ...over };
}

function finding(
  occurrences: Occurrence[],
  fixes: FixCandidate[],
  verdict: Verdict = "ghost",
): Finding {
  const first = occurrences[0];
  return {
    canonicalUrl: first.canonicalUrl,
    fragment: first.fragment,
    occurrences,
    verdict,
    reasonCode: verdict === "vampire" ? "domain-available" : "http-404",
    confidence: 1,
    unverified: false,
    evidence: {},
    fixes,
    candidates: [],
    reRegistrationSignal: false,
  };
}

/** Group occurrences into one finding per canonical URL + fragment. */
function group(occs: Occurrence[]): Map<string, Occurrence[]> {
  const m = new Map<string, Occurrence[]>();
  for (const o of occs) {
    const k = `${o.canonicalUrl}#${o.fragment ?? ""}`;
    m.set(k, [...(m.get(k) ?? []), o]);
  }
  return m;
}

function isConflict(e: unknown): boolean {
  return e instanceof NecroError && e.code === "PATCH_CONFLICT";
}

describe("applyPatch", () => {
  const file = Buffer.from("a [x](https://old.example.org/p) b", "utf8");
  const range = { start: 6, end: 31 };
  const raw = "https://old.example.org/p";

  it("replaces exactly the URL bytes", () => {
    expect(file.subarray(range.start, range.end).toString()).toBe(raw);
    const out = applyPatch(file, range, raw, "https://new.example.org/longer/path");
    expect(out.toString()).toBe("a [x](https://new.example.org/longer/path) b");
  });

  it("returns the buffer unchanged when the range already holds the new URL", () => {
    const once = applyPatch(file, range, raw, "https://n.example.org/");
    const twice = applyPatch(once, range, raw, "https://n.example.org/");
    expect(twice).toEqual(once);
  });

  it("is idempotent when the new URL extends the raw URL", () => {
    const longer = `${raw}/child`;
    const once = applyPatch(file, range, raw, longer);
    expect(once.toString()).toBe(`a [x](${longer}) b`);
    expect(applyPatch(once, range, raw, longer)).toEqual(once);
  });

  it("replaces when the new URL is a prefix of the raw URL", () => {
    const shorter = "https://old.example.org/";
    const once = applyPatch(file, range, raw, shorter);
    expect(once.toString()).toBe(`a [x](${shorter}) b`);
    expect(applyPatch(once, range, raw, shorter)).toEqual(once);
  });

  it("throws PATCH_CONFLICT when the bytes match neither URL", () => {
    expect(() => applyPatch(file, { start: 0, end: 5 }, raw, "https://n.example.org/")).toThrow(
      NecroError,
    );
    try {
      applyPatch(file, { start: 0, end: 5 }, raw, "https://n.example.org/");
    } catch (e) {
      expect(isConflict(e)).toBe(true);
    }
  });

  it("property: non-interference and idempotence", () => {
    const arb = fc
      .record({
        before: fc.uint8Array({ maxLength: 64 }),
        raw: fc.string({ unit: "grapheme", minLength: 1, maxLength: 30 }),
        after: fc.uint8Array({ maxLength: 64 }),
        newUrl: fc.string({ unit: "grapheme", minLength: 1, maxLength: 40 }),
      })
      .map(({ before, raw, after, newUrl }) => {
        const rawBytes = Buffer.from(raw, "utf8");
        const fileBytes = Buffer.concat([Buffer.from(before), rawBytes, Buffer.from(after)]);
        const range = { start: before.length, end: before.length + rawBytes.length };
        return { fileBytes, range, rawUrl: raw, newUrl };
      });
    fc.assert(
      fc.property(arb, ({ fileBytes, range, rawUrl, newUrl }) => {
        const once = applyPatch(fileBytes, range, rawUrl, newUrl);
        const newLen = Buffer.byteLength(newUrl, "utf8");
        expect(once.subarray(0, range.start)).toEqual(fileBytes.subarray(0, range.start));
        expect(once.subarray(range.start, range.start + newLen).toString("utf8")).toBe(newUrl);
        expect(once.subarray(range.start + newLen)).toEqual(fileBytes.subarray(range.end));
        expect(applyPatch(once, range, newUrl, newUrl)).toEqual(once);
        expect(applyPatch(once, range, rawUrl, newUrl)).toEqual(once);
      }),
      { numRuns: 300 },
    );
  });
});

describe("patchFile replace mode", () => {
  it("preserves BOM, CRLF and non-ASCII bytes outside the URL", async () => {
    const text = "\uFEFF# Tïtle 日本\r\n\r\nSee [Grüße](https://old.example.org/ü) — ok\r\n";
    const occs = await occurrencesOf(text, "a.md");
    const f = finding(occs, [fix("https://new.example.org/ß")]);
    const res = patchFile(Buffer.from(text, "utf8"), "a.md", [f], {});
    const expected = Buffer.from(
      "\uFEFF# Tïtle 日本\r\n\r\nSee [Grüße](https://new.example.org/ß) — ok\r\n",
      "utf8",
    );
    expect(res.content).toEqual(expected);
    expect(res.content.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(res.changed).toBe(true);
    expect(res.applied).toBe(1);
  });

  it("applies several fixes in one file, including on one line, from end to start", async () => {
    const text =
      "[a](https://a.example.org/1) [b](https://b.example.org/2) <https://c.example.org/3>\n" +
      "Then [a again](https://a.example.org/1).\n";
    const occs = await occurrencesOf(text, "a.md");
    const groups = [...group(occs).values()];
    const findings = [
      finding(groups[0], [fix("https://a.example.org/one-much-longer")]),
      finding(groups[1], [fix("https://b.example.org/")]),
      finding(groups[2], [fix("https://c.example.org/three")]),
    ];
    const res = patchFile(Buffer.from(text), "a.md", findings, {});
    expect(res.content.toString()).toBe(
      "[a](https://a.example.org/one-much-longer) [b](https://b.example.org/) <https://c.example.org/three>\n" +
        "Then [a again](https://a.example.org/one-much-longer).\n",
    );
    expect(res.applied).toBe(4);
  });

  it("ignores findings for other files", async () => {
    const text = "[a](https://a.example.org/1)\n";
    const occs = await occurrencesOf(text, "other.md");
    const res = patchFile(
      Buffer.from(text),
      "a.md",
      [finding(occs, [fix("https://z.example.org/")])],
      {},
    );
    expect(res.changed).toBe(false);
    expect(res.content).toEqual(Buffer.from(text));
  });

  it("replaces a package.json field value", async () => {
    const text = '{\r\n  "homepage": "https://old.example.org"\r\n}\r\n';
    const occs = await occurrencesOf(text, "package.json");
    const res = patchFile(
      Buffer.from(text),
      "package.json",
      [finding(occs, [fix("https://new.example.org/")])],
      {},
    );
    expect(res.content.toString()).toBe('{\r\n  "homepage": "https://new.example.org/"\r\n}\r\n');
  });

  it("replaces only the https part of a git+https repository URL", async () => {
    const text =
      '{\n  "repository": { "type": "git", "url": "git+https://github.com/old/repo.git" }\n}\n';
    const occs = await occurrencesOf(text, "package.json");
    expect(occs).toHaveLength(1);
    const res = patchFile(
      Buffer.from(text),
      "package.json",
      [finding(occs, [fix("https://github.com/new/repo.git")])],
      {},
    );
    expect(res.content.toString()).toBe(
      '{\n  "repository": { "type": "git", "url": "git+https://github.com/new/repo.git" }\n}\n',
    );
    expect(res.applied).toBe(1);
    const again = patchFile(
      res.content,
      "package.json",
      [finding(occs, [fix("https://github.com/new/repo.git")])],
      {},
    );
    expect(again.changed).toBe(false);
  });

  it("replaces an HTML attribute value without touching entities elsewhere", async () => {
    const text = '<p>&copy;</p><a href="https://old.example.org/?a=1&amp;b=2">x</a>';
    const occs = await occurrencesOf(text, "i.html");
    const res = patchFile(
      Buffer.from(text),
      "i.html",
      [finding(occs, [fix("https://new.example.org/?a=1")])],
      {},
    );
    expect(res.content.toString()).toBe(
      '<p>&copy;</p><a href="https://new.example.org/?a=1">x</a>',
    );
  });
});

describe("patchFile guards", () => {
  const text = "[a](https://old.example.org/x)\n";

  it("does not apply a fix below the default minConfidence of 0.9", async () => {
    const occs = await occurrencesOf(text, "a.md");
    const res = patchFile(
      Buffer.from(text),
      "a.md",
      [finding(occs, [fix("https://n.example.org/", { confidence: 0.89 })])],
      {},
    );
    expect(res.changed).toBe(false);
    expect(res.skipped).toBe(1);
  });

  it("honours a configured minConfidence", async () => {
    const occs = await occurrencesOf(text, "a.md");
    const f = finding(occs, [fix("https://n.example.org/", { confidence: 0.9 })]);
    expect(patchFile(Buffer.from(text), "a.md", [f], { minConfidence: 0.95 }).changed).toBe(false);
    expect(patchFile(Buffer.from(text), "a.md", [f], { minConfidence: 0.9 }).changed).toBe(true);
  });

  it("does not apply a candidate with autoApply false, whatever its confidence", async () => {
    const occs = await occurrencesOf(text, "a.md");
    const f = finding(occs, [fix("https://n.example.org/", { confidence: 1, autoApply: false })]);
    expect(patchFile(Buffer.from(text), "a.md", [f], {}).changed).toBe(false);
  });

  it("picks the highest-confidence eligible candidate", async () => {
    const occs = await occurrencesOf(text, "a.md");
    const f = finding(occs, [
      fix("https://low.example.org/", { confidence: 0.91 }),
      fix("https://manual.example.org/", { confidence: 0.99, autoApply: false }),
      fix("https://high.example.org/", { confidence: 0.95 }),
    ]);
    expect(patchFile(Buffer.from(text), "a.md", [f], {}).content.toString()).toBe(
      "[a](https://high.example.org/)\n",
    );
  });

  it("never writes a URL on a vampire domain, even at confidence 1", async () => {
    const doc = "[a](https://old.example.org/x) [v](https://evil.example.net/)\n";
    const occs = await occurrencesOf(doc, "a.md");
    const [ghostOccs, vampOccs] = [...group(occs).values()];
    const findings = [
      finding(ghostOccs, [
        fix("https://www.evil.example.net/landing", { confidence: 1 }),
        fix("https://ok.example.org/", { confidence: 0.92 }),
      ]),
      finding(vampOccs, [], "vampire"),
    ];
    const res = patchFile(Buffer.from(doc), "a.md", findings, {});
    expect(res.content.toString()).toBe(
      "[a](https://ok.example.org/) [v](https://evil.example.net/)\n",
    );

    const onlyVampire = [
      finding(ghostOccs, [fix("https://evil.example.net/a", { confidence: 1 })]),
      findings[1],
    ];
    const res2 = patchFile(Buffer.from(doc), "a.md", onlyVampire, {});
    expect(res2.changed).toBe(false);
    expect(res2.skipped).toBe(1);
  });

  it("property: no candidate on a vampire domain is ever written", async () => {
    const doc = "[a](https://old.example.org/x) [v](https://evil.example.net/)\n";
    const occs = await occurrencesOf(doc, "a.md");
    const [ghostOccs, vampOccs] = [...group(occs).values()];
    fc.assert(
      fc.property(
        fc.constantFrom("evil.example.net", "www.evil.example.net", "a.b.evil.example.net"),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.boolean(),
        (host, confidence, autoApply) => {
          const f = finding(ghostOccs, [fix(`https://${host}/p`, { confidence, autoApply })]);
          const res = patchFile(
            Buffer.from(doc),
            "a.md",
            [f, finding(vampOccs, [], "vampire")],
            {},
          );
          expect(res.content.toString()).not.toContain(`https://${host}/p`);
        },
      ),
    );
  });

  it("skips bare-url occurrences and leaves all-bare findings untouched", async () => {
    const txt = "visit https://old.example.org/x now\n";
    const bare = await occurrencesOf(txt, "notes.txt");
    const res = patchFile(
      Buffer.from(txt),
      "notes.txt",
      [finding(bare, [fix("https://n.example.org/")])],
      {},
    );
    expect(res.changed).toBe(false);
    expect(res.skipped).toBe(0);

    const md = "<!-- https://old.example.org/x -->\n[a](https://old.example.org/x)\n";
    const mixed = await occurrencesOf(md, "a.md");
    expect(mixed.map((o) => o.kind)).toEqual(["bare-url", "inline-link"]);
    const res2 = patchFile(
      Buffer.from(md),
      "a.md",
      [finding(mixed, [fix("https://n.example.org/")])],
      {},
    );
    expect(res2.content.toString()).toBe(
      "<!-- https://old.example.org/x -->\n[a](https://n.example.org/)\n",
    );
  });

  it("skips replacement URLs that would break the surrounding syntax", async () => {
    const occs = await occurrencesOf(text, "a.md");
    for (const bad of [
      "https://n.example.org/a b",
      'https://n.example.org/"x',
      "https://n.example.org/a)b",
      "https://n.example.org/a\\b",
      "javascript:alert(1)",
      "not a url",
    ]) {
      const res = patchFile(Buffer.from(text), "a.md", [finding(occs, [fix(bad)])], {});
      expect(res.changed, bad).toBe(false);
    }
    const ok = patchFile(
      Buffer.from(text),
      "a.md",
      [finding(occs, [fix("https://n.example.org/a_(b)")])],
      {},
    );
    expect(ok.content.toString()).toBe("[a](https://n.example.org/a_(b))\n");
  });

  it("throws PATCH_CONFLICT when the file no longer matches the finding", async () => {
    const occs = await occurrencesOf(text, "a.md");
    const changed = Buffer.from("[a](https://OTHER.example.org/x)\n");
    expect(() =>
      patchFile(changed, "a.md", [finding(occs, [fix("https://n.example.org/")])], {}),
    ).toThrow(NecroError);
  });
});

describe("fix styles", () => {
  it("annotate appends an archived link after the Markdown node and is idempotent", async () => {
    const text = "Read [the post](https://old.example.org/a), then stop.\r\n";
    const occs = await occurrencesOf(text, "a.md");
    const f = finding(occs, [fix(SNAP, { source: "snapshot-pin", confidence: 0.9 })]);
    const once = patchFile(Buffer.from(text), "a.md", [f], { style: "annotate" });
    expect(once.content.toString()).toBe(
      `Read [the post](https://old.example.org/a) ([archived](${SNAP})), then stop.\r\n`,
    );
    const twice = patchFile(once.content, "a.md", [f], { style: "annotate" });
    expect(twice.changed).toBe(false);
    expect(twice.content).toEqual(once.content);
  });

  it("a candidate's own style overrides fix.style", async () => {
    const text = "[p](https://old.example.org/a)\n";
    const occs = await occurrencesOf(text, "a.md");
    const f = finding(occs, [
      fix(SNAP, { source: "snapshot-pin", confidence: 0.9, style: "annotate" }),
    ]);
    expect(patchFile(Buffer.from(text), "a.md", [f], {}).content.toString()).toBe(
      `[p](https://old.example.org/a) ([archived](${SNAP}))\n`,
    );
  });

  it("annotate falls back to replace for reference definitions", async () => {
    const text = "[p][r]\n\n[r]: https://old.example.org/a\n";
    const occs = await occurrencesOf(text, "a.md");
    const f = finding(occs, [fix(SNAP, { source: "snapshot-pin", confidence: 0.9 })]);
    expect(
      patchFile(Buffer.from(text), "a.md", [f], { style: "annotate" }).content.toString(),
    ).toBe(`[p][r]\n\n[r]: ${SNAP}\n`);
  });

  it("unlink replaces a Markdown link with its raw link text", async () => {
    const text =
      "Go to [**the** shop](https://evil.example.net/) or ![logo](https://evil.example.net/l.png).\n";
    const occs = await occurrencesOf(text, "a.md");
    const f = finding(
      occs,
      [{ url: "", confidence: 0.95, source: "unlink", autoApply: true }],
      "vampire",
    );
    const once = patchFile(Buffer.from(text), "a.md", [f], {});
    expect(once.content.toString()).toBe("Go to **the** shop or logo.\n");
    expect(patchFile(once.content, "a.md", [f], {}).content).toEqual(once.content);
  });

  it("unlink replaces a full HTML <a> element with its inner content", async () => {
    const text = '<p>See <a class="x" href="https://evil.example.net/">Read <b>more</b></a>!</p>\n';
    const occs = await occurrencesOf(text, "p.html");
    const f = finding(
      occs,
      [{ url: "", confidence: 0.95, source: "unlink", autoApply: true }],
      "vampire",
    );
    const once = patchFile(Buffer.from(text), "p.html", [f], {});
    expect(once.content.toString()).toBe("<p>See Read <b>more</b>!</p>\n");
    expect(patchFile(once.content, "p.html", [f], {}).content).toEqual(once.content);
  });

  it("never writes at a guessed position after an unlink that is already in the file", async () => {
    const text = "[a](https://evil.example.net/) [b](https://old.example.org/x)\n";
    const occs = await occurrencesOf(text, "a.md");
    const [vamp, ghost] = [...group(occs).values()];
    const findings = [
      finding(vamp, [{ url: "", confidence: 0.95, source: "unlink", autoApply: true }], "vampire"),
      finding(ghost, [fix("https://new.example.org/x")]),
    ];
    const once = patchFile(Buffer.from(text), "a.md", findings, {});
    expect(once.content.toString()).toBe("a [b](https://new.example.org/x)\n");
    // A file where only the unlink happened: the second link's position is
    // unknown, so the patcher must either refuse or leave the bytes alone.
    const partial = Buffer.from("a [b](https://old.example.org/x)\n");
    let out: Buffer | undefined;
    try {
      out = patchFile(partial, "a.md", findings, {}).content;
    } catch (e) {
      expect(isConflict(e)).toBe(true);
    }
    if (out) expect(out).toEqual(partial);
  });

  it("unlink is not applied to autolinks", async () => {
    const text = "<https://evil.example.net/>\n";
    const occs = await occurrencesOf(text, "a.md");
    const f = finding(
      occs,
      [{ url: "", confidence: 0.95, source: "unlink", autoApply: true }],
      "vampire",
    );
    const res = patchFile(Buffer.from(text), "a.md", [f], {});
    expect(res.changed).toBe(false);
    expect(res.skipped).toBe(1);
  });

  it("HTML snapshot pins get Robust Links attributes inside the opening tag", async () => {
    const text = '<a href="https://old.example.org/a?x=1&amp;y=2" class="c">Post</a>\r\n';
    const occs = await occurrencesOf(text, "p.html");
    const f = finding(occs, [fix(SNAP, { source: "snapshot-pin", confidence: 0.9 })]);
    const once = patchFile(Buffer.from(text), "p.html", [f], {});
    expect(once.content.toString()).toBe(
      `<a href="${SNAP}" class="c" data-originalurl="https://old.example.org/a?x=1&amp;y=2" data-versiondate="2019-01-02" data-versionurl="${SNAP}">Post</a>\r\n`,
    );
    const twice = patchFile(once.content, "p.html", [f], {});
    expect(twice.changed).toBe(false);
  });

  it("snapshotDate and robustLinksAttributes", () => {
    expect(snapshotDate(SNAP)).toBe("2019-01-02");
    expect(snapshotDate("https://example.org/")).toBeUndefined();
    expect(robustLinksAttributes('https://o.example.org/"q', SNAP)).toBe(
      ` data-originalurl="https://o.example.org/&quot;q" data-versiondate="2019-01-02" data-versionurl="${SNAP}"`,
    );
    expect(robustLinksAttributes("https://o.example.org/", "https://example.org/")).toBeUndefined();
  });
});

describe("applyFixes", () => {
  function memoryIo(
    files: Record<string, string>,
  ): PatchIo & { writes: string[]; files: Map<string, Buffer> } {
    const store = new Map<string, Buffer>(
      Object.entries(files).map(([k, v]) => [k, Buffer.from(v, "utf8")]),
    );
    const writes: string[] = [];
    return {
      files: store,
      writes,
      async readFile(file) {
        const b = store.get(file);
        if (!b) throw new Error(`ENOENT ${file}`);
        return b;
      },
      async writeFile(file, data) {
        writes.push(file);
        store.set(file, data);
      },
    };
  }

  it("patches every affected file and reports them", async () => {
    const a = "[x](https://old.example.org/1)\n";
    const b = "<https://old.example.org/1> [y](https://keep.example.org/)\n";
    const occs = [...(await occurrencesOf(a, "a.md")), ...(await occurrencesOf(b, "docs/b.md"))];
    const groups = [...group(occs).values()];
    const findings = [
      finding(groups[0], [fix("https://new.example.org/1")]),
      finding(groups[1], []),
    ];
    const io = memoryIo({ "a.md": a, "docs/b.md": b });
    const summary = await applyFixes(findings, {}, false, io);
    expect(summary).toEqual({
      patchedFiles: ["a.md", "docs/b.md"],
      skippedFixes: 0,
      applied: [
        { file: "a.md", line: 1, oldUrl: "https://old.example.org/1", newUrl: "https://new.example.org/1", source: "live-redirect", confidence: 0.98, verdict: "ghost", reasonCode: "http-404" },
        { file: "docs/b.md", line: 1, oldUrl: "https://old.example.org/1", newUrl: "https://new.example.org/1", source: "live-redirect", confidence: 0.98, verdict: "ghost", reasonCode: "http-404" },
      ],
    });
    expect(io.files.get("a.md")?.toString()).toBe("[x](https://new.example.org/1)\n");
    expect(io.files.get("docs/b.md")?.toString()).toBe(
      "<https://new.example.org/1> [y](https://keep.example.org/)\n",
    );
  });

  it("dry run reports files without writing", async () => {
    const a = "[x](https://old.example.org/1)\n";
    const occs = await occurrencesOf(a, "a.md");
    const io = memoryIo({ "a.md": a });
    const summary = await applyFixes(
      [finding(occs, [fix("https://new.example.org/1")])],
      {},
      true,
      io,
    );
    expect(summary.patchedFiles).toEqual(["a.md"]);
    expect(io.writes).toEqual([]);
  });

  it("counts skipped fixes and does not touch files without applicable fixes", async () => {
    const a = "[x](https://old.example.org/1)\n";
    const occs = await occurrencesOf(a, "a.md");
    const io = memoryIo({ "a.md": a });
    const summary = await applyFixes(
      [finding(occs, [fix("https://new.example.org/1", { confidence: 0.5 })])],
      {},
      false,
      io,
    );
    expect(summary).toEqual({ patchedFiles: [], skippedFixes: 1, applied: [] });
    expect(io.writes).toEqual([]);
  });

  it("writes nothing when any file has a conflict", async () => {
    const a = "[x](https://old.example.org/1)\n";
    const b = "[y](https://old.example.org/2)\n";
    const occs = [...(await occurrencesOf(a, "a.md")), ...(await occurrencesOf(b, "b.md"))];
    const groups = [...group(occs).values()];
    const findings = [
      finding(groups[0], [fix("https://new.example.org/1")]),
      finding(groups[1], [fix("https://new.example.org/2")]),
    ];
    const io = memoryIo({ "a.md": a, "b.md": "[y](https://edited.example.org/2)\n" });
    await expect(applyFixes(findings, {}, false, io)).rejects.toSatisfy(isConflict);
    expect(io.writes).toEqual([]);
  });
});
