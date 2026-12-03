/**
 * The patch report is a preview of `applyFixes`: same fix selection
 * (autoApply, fix.minConfidence, vampire domains, unsafe URLs, bare URLs) and
 * the same edits, so `git apply` of the report gives the bytes applyFixes
 * writes.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { formatPatch } from "../src/report/patch.js";
import { applyFixes, type PatchIo } from "../src/patch/index.js";
import { extractUrls } from "../src/extract/index.js";
import { makeMockBlameProvider } from "../src/ports/mocks/index.js";
import type { NecroConfig } from "../src/config.js";
import type { Finding, FixCandidate, Occurrence } from "../src/types.js";

function occ(file: string, content: Buffer, rawUrl: string, extra: Partial<Occurrence> = {}): Occurrence {
  const start = content.indexOf(Buffer.from(rawUrl));
  if (start < 0) throw new Error(`${rawUrl} not in ${file}`);
  const end = start + Buffer.byteLength(rawUrl);
  return {
    url: rawUrl,
    rawUrl,
    canonicalUrl: rawUrl,
    fragment: undefined,
    file,
    line: content.subarray(0, start).toString().split("\n").length,
    col: 1,
    byteRange: { start, end },
    nodeRange: { start, end },
    kind: "inline-link",
    linkText: "x",
    linkedAt: undefined,
    ...extra,
  };
}

function finding(occurrences: Occurrence[], fixes: FixCandidate[], overrides: Partial<Finding> = {}): Finding {
  return {
    canonicalUrl: occurrences[0]!.canonicalUrl,
    fragment: undefined,
    occurrences,
    verdict: "ghost",
    reasonCode: "http-404",
    confidence: 1,
    unverified: false,
    evidence: {},
    fixes,
    candidates: [],
    reRegistrationSignal: false,
    ...overrides,
  };
}

const fix = (url: string, confidence = 0.98, autoApply = true, source: FixCandidate["source"] = "live-redirect"): FixCandidate => ({
  url,
  confidence,
  source,
  autoApply,
});

describe("patch report fix selection follows applyFixes", () => {
  const content = Buffer.from("see [docs](https://old.acme.dev/a) here\n");
  const files = new Map([["a.md", content]]);
  const o = occ("a.md", content, "https://old.acme.dev/a");

  it("ignores candidates that are not auto-applicable, even with the highest confidence", () => {
    expect(formatPatch([finding([o], [fix("https://new.acme.dev/a", 0.99, false)])], {}, files)).toBe("");
  });

  it("honours fix.minConfidence", () => {
    const f = finding([o], [fix("https://new.acme.dev/a", 0.95)]);
    expect(formatPatch([f], { fix: { minConfidence: 0.97 } }, files)).toBe("");
    expect(formatPatch([f], { fix: { minConfidence: 0.9 } }, files)).toContain("+see [docs](https://new.acme.dev/a) here");
  });

  it("prefers the auto-applicable candidate over a higher-confidence suggestion", () => {
    const f = finding([o], [fix("https://suggested.acme.dev/a", 0.99, false), fix("https://auto.acme.dev/a", 0.9)]);
    expect(formatPatch([f], {}, files)).toContain("+see [docs](https://auto.acme.dev/a) here");
  });

  it("never writes a URL that would change the meaning of the surrounding syntax", () => {
    expect(formatPatch([finding([o], [fix('https://new.acme.dev/a" onclick="x')])], {}, files)).toBe("");
    expect(formatPatch([finding([o], [fix("javascript:alert(1)")])], {}, files)).toBe("");
  });

  it("escapes line breaks in file names and URLs in the preamble", () => {
    const name = "evil\nname.md";
    const bytes = Buffer.from("x https://bad.acme.dev/a y\n");
    const unverified = finding(
      [occ(name, bytes, "https://bad.acme.dev/a", { canonicalUrl: "https://bad.acme.dev/a\r\n[unverified] forged" })],
      [fix("https://web.archive.org/web/2019/https://bad.acme.dev/a", 0.9, true, "snapshot-pin")],
      {
        canonicalUrl: "https://bad.acme.dev/a\r\n[unverified] forged",
        verdict: "vampire",
        reasonCode: "domain-reregistered",
        unverified: true,
        confidence: 0.6,
      },
    );
    const out = formatPatch([unverified], {}, new Map([[name, bytes]]));
    const preamble = out.slice(0, out.indexOf("diff --git"));
    const lines = preamble.split("\n").filter((l) => l !== "");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("https://bad.acme.dev/a\\r\\n[unverified] forged");
    expect(lines[1]).toContain("evil\\nname.md:1");
  });
});

describe("git apply of the patch report gives the bytes applyFixes writes", () => {
  let repo: string;
  const git = (...args: string[]): string =>
    execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", ...args], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "necro-preview-"));
    git("init", "-q");
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  function memoryIo(files: Map<string, Buffer>): PatchIo & { written: Map<string, Buffer> } {
    const written = new Map<string, Buffer>();
    return {
      written,
      readFile: async (f) => {
        const b = written.get(f) ?? files.get(f);
        if (!b) throw new Error(`no file ${f}`);
        return b;
      },
      writeFile: async (f, data) => {
        written.set(f, data);
      },
    };
  }

  async function compare(name: string, files: Record<string, string>, build: (contents: Map<string, Buffer>) => Promise<Finding[]>, config: NecroConfig = {}) {
    const contents = new Map<string, Buffer>();
    for (const [rel, text] of Object.entries(files)) {
      const path = `${name}/${rel}`;
      const bytes = Buffer.from(text, "utf8");
      contents.set(path, bytes);
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), bytes);
    }
    const findings = await build(contents);
    const patch = formatPatch(findings, config, contents);
    expect(patch).not.toBe("");
    const patchFile = join(repo, `${name}.patch`);
    writeFileSync(patchFile, patch);
    git("apply", patchFile);

    const io = memoryIo(contents);
    const summary = await applyFixes(findings, config.fix ?? {}, false, io);
    expect(summary.patchedFiles.sort()).toEqual([...io.written.keys()].sort());
    for (const path of contents.keys()) {
      const applied = readFileSync(join(repo, path));
      const expected = io.written.get(path) ?? contents.get(path)!;
      expect(applied.equals(expected)).toBe(true);
    }
  }

  const blame = makeMockBlameProvider(null);

  async function extracted(contents: Map<string, Buffer>): Promise<Occurrence[]> {
    const out: Occurrence[] = [];
    for (const [path, bytes] of contents) out.push(...(await extractUrls(bytes, path, blame, {})));
    return out;
  }

  function byUrl(occurrences: Occurrence[]): Map<string, Occurrence[]> {
    const m = new Map<string, Occurrence[]>();
    for (const o of occurrences) m.set(o.canonicalUrl, [...(m.get(o.canonicalUrl) ?? []), o]);
    return m;
  }

  it("replacements, unlink, annotate, Robust Links, CRLF and a BOM", async () => {
    await compare(
      "mixed",
      {
        "README.md": "\uFEFF# Docs\r\n\r\nRead [the guide](https://old.acme.dev/guide).\r\nAlso [gone](https://gone.acme.dev/x) and [bad](https://bloodsucker.dev/).\r\n",
        "docs/page.html": '<p>See <a href="https://gone.acme.dev/x">the old page</a>.</p>\n<p><a href="https://old.acme.dev/guide">guide</a></p>\n',
        "notes.txt": "raw https://old.acme.dev/guide here\n",
      },
      async (contents) => {
        const occs = byUrl(await extracted(contents));
        return [
          finding(occs.get("https://old.acme.dev/guide")!, [fix("https://acme.dev/guide")]),
          finding(occs.get("https://gone.acme.dev/x")!, [
            fix("https://web.archive.org/web/20200101000000/https://gone.acme.dev/x", 0.9, true, "snapshot-pin"),
          ]),
          finding(occs.get("https://bloodsucker.dev/")!, [{ url: "", confidence: 0.95, source: "unlink", autoApply: true }], {
            verdict: "vampire",
            reasonCode: "domain-available",
            confidence: 0.95,
          }),
        ];
      },
    );
  });

  it("annotate style", async () => {
    await compare(
      "annotate",
      { "a.md": "Read [the post](https://gone.acme.dev/post) today.\n" },
      async (contents) => {
        const occs = byUrl(await extracted(contents));
        return [
          finding(occs.get("https://gone.acme.dev/post")!, [
            fix("https://web.archive.org/web/20200101000000/https://gone.acme.dev/post", 0.9, true, "snapshot-pin"),
          ]),
        ];
      },
      { fix: { style: "annotate" } },
    );
  });
});
