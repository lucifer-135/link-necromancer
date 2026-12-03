/**
 * Tests for src/report/patch.ts: unified diff output that applies with git.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { formatPatch } from "../src/report/patch.js";
import { formatReport } from "../src/report/index.js";
import { NecroError } from "../src/config.js";
import type { Finding, FixCandidate, Occurrence } from "../src/types.js";
import type { ReasonCode, Verdict } from "../src/verdicts.js";

// ── Factories ───────────────────────────────────────────────────────────────

/** Occurrence for the nth appearance of rawUrl in content, with real byte offsets. */
function occAt(
  file: string,
  content: Buffer,
  rawUrl: string,
  nth = 0,
  extra: Partial<Occurrence> = {},
): Occurrence {
  let start = -1;
  for (let i = 0; i <= nth; i++) {
    start = content.indexOf(Buffer.from(rawUrl, "utf8"), start + 1);
    if (start < 0) throw new Error(`${rawUrl} not found in ${file}`);
  }
  const end = start + Buffer.byteLength(rawUrl, "utf8");
  const before = content.subarray(0, start).toString("utf8");
  const line = before.split("\n").length;
  return {
    url: rawUrl,
    rawUrl,
    canonicalUrl: rawUrl,
    fragment: undefined,
    file,
    line,
    col: before.length - before.lastIndexOf("\n"),
    byteRange: { start, end },
    nodeRange: { start, end },
    kind: "inline-link",
    linkText: "link",
    linkedAt: undefined,
    ...extra,
  };
}

function fix(url: string, confidence = 0.98, source: FixCandidate["source"] = "live-redirect"): FixCandidate {
  return { url, confidence, source, autoApply: true };
}

function finding(
  occurrences: Occurrence[],
  fixes: FixCandidate[],
  verdict: Verdict = "ghost",
  reasonCode: ReasonCode = "http-404",
  overrides: Partial<Finding> = {},
): Finding {
  return {
    canonicalUrl: occurrences[0]?.canonicalUrl ?? "https://acme.dev/",
    fragment: undefined,
    occurrences,
    verdict,
    reasonCode,
    confidence: 1,
    unverified: false,
    evidence: {},
    fixes,
    candidates: [],
    reRegistrationSignal: false,
    ...overrides,
  };
}

const lines = (n: number, prefix = "line"): string =>
  Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}\n`).join("");

// ── Format ──────────────────────────────────────────────────────────────────

describe("formatPatch output", () => {
  it("throws NecroError UNSUPPORTED_FORMAT without fileContents", () => {
    const err = (() => {
      try {
        formatPatch([], {});
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(err).toBeInstanceOf(NecroError);
    expect((err as NecroError).code).toBe("UNSUPPORTED_FORMAT");
    expect(() => formatReport([], "patch", {})).toThrow(NecroError);
  });

  it("replaces only the URL bytes with 3 context lines each side", () => {
    const content = Buffer.from(
      `${lines(4)}see [docs](https://old.acme.dev/a) here\n${lines(4, "tail")}`,
    );
    const o = occAt("docs/a.md", content, "https://old.acme.dev/a");
    const out = formatPatch(
      [finding([o], [fix("https://new.acme.dev/a")])],
      {},
      new Map([["docs/a.md", content]]),
    );
    expect(out).toBe(
      [
        "diff --git a/docs/a.md b/docs/a.md",
        "--- a/docs/a.md",
        "+++ b/docs/a.md",
        "@@ -2,7 +2,7 @@",
        " line 2",
        " line 3",
        " line 4",
        "-see [docs](https://old.acme.dev/a) here",
        "+see [docs](https://new.acme.dev/a) here",
        " tail 1",
        " tail 2",
        " tail 3",
        "",
      ].join("\n"),
    );
  });

  it("uses the best auto-applicable fix at or above fix.minConfidence", () => {
    const content = Buffer.from("x https://old.acme.dev/a y\n");
    const o = occAt("a.md", content, "https://old.acme.dev/a");
    const out = formatPatch(
      [
        finding(
          [o],
          [
            fix("https://low.acme.dev/a", 0.6, "sitemap"),
            fix("https://web.archive.org/web/2020/https://old.acme.dev/a", 0.9, "snapshot-pin"),
            fix("https://mid.acme.dev/a", 0.75, "github-move"),
          ],
        ),
      ],
      {},
      new Map([["a.md", content]]),
    );
    expect(out).toContain("+x https://web.archive.org/web/2020/https://old.acme.dev/a y");
  });

  it("omits findings with no fix and returns an empty string when nothing applies", () => {
    const content = Buffer.from("x https://old.acme.dev/a y\n");
    const o = occAt("a.md", content, "https://old.acme.dev/a");
    expect(formatPatch([finding([o], [])], {}, new Map([["a.md", content]]))).toBe("");
  });

  it("puts unverified markers in the preamble before the first @@, never inside a hunk", () => {
    const content = Buffer.from(`${lines(2)}x https://bloodsucker.dev/a y\n`);
    const o = occAt("README.md", content, "https://bloodsucker.dev/a");
    const out = formatPatch(
      [
        finding([o], [fix("https://web.archive.org/web/2019/https://bloodsucker.dev/a", 0.9, "snapshot-pin")], "vampire", "domain-reregistered", {
          unverified: true,
          confidence: 0.6,
        }),
      ],
      {},
      new Map([["README.md", content]]),
    );
    const firstHunk = out.indexOf("\n@@ ");
    const marker = out.indexOf("[unverified]");
    expect(marker).toBeGreaterThanOrEqual(0);
    expect(marker).toBeLessThan(firstHunk);
    expect(marker).toBeLessThan(out.indexOf("diff --git"));
    expect(out.slice(firstHunk)).not.toContain("unverified");
  });

  it("throws PATCH_CONFLICT, like applyFixes, when the bytes no longer match rawUrl", () => {
    const content = Buffer.from("x https://old.acme.dev/a y\n");
    const o = occAt("a.md", content, "https://old.acme.dev/a");
    const changed = Buffer.from("x https://other.acme.dev/q y\n");
    expect(() =>
      formatPatch([finding([o], [fix("https://new.acme.dev/a")])], {}, new Map([["a.md", changed]])),
    ).toThrow(expect.objectContaining({ code: "PATCH_CONFLICT" }));
  });

  it("skips files missing from fileContents", () => {
    const content = Buffer.from("x https://old.acme.dev/a y\n");
    const o = occAt("a.md", content, "https://old.acme.dev/a");
    expect(formatPatch([finding([o], [fix("https://new.acme.dev/a")])], {}, new Map())).toBe("");
  });

  it("never rewrites bare-url occurrences", () => {
    const content = Buffer.from("see https://old.acme.dev/a\n");
    const o = occAt("notes.txt", content, "https://old.acme.dev/a", 0, { kind: "bare-url" });
    expect(
      formatPatch([finding([o], [fix("https://new.acme.dev/a")])], {}, new Map([["notes.txt", content]])),
    ).toBe("");
  });

  it("never proposes a fix that points at a vampire domain", () => {
    const content = Buffer.from("a https://old.acme.dev/a b\nc https://bloodsucker.dev/ d\n");
    const ghostOcc = occAt("a.md", content, "https://old.acme.dev/a");
    const vampOcc = occAt("a.md", content, "https://bloodsucker.dev/");
    const out = formatPatch(
      [
        finding([ghostOcc], [fix("https://www.bloodsucker.dev/a")]),
        finding([vampOcc], [], "vampire", "parked"),
      ],
      {},
      new Map([["a.md", content]]),
    );
    expect(out).toBe("");
  });

  it("finds file contents by POSIX path when the occurrence path uses backslashes", () => {
    const content = Buffer.from("x https://old.acme.dev/a y\n");
    const o = occAt("docs\\a.md", content, "https://old.acme.dev/a");
    const out = formatPatch(
      [finding([o], [fix("https://new.acme.dev/a")])],
      {},
      new Map([["docs/a.md", content]]),
    );
    expect(out).toContain("diff --git a/docs/a.md b/docs/a.md");
  });
});

// ── git apply ───────────────────────────────────────────────────────────────

describe("formatPatch applies with git apply", () => {
  let repo: string;

  const git = (...args: string[]): string =>
    execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", ...args], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "necro-patch-"));
    git("init", "-q");
  });

  afterAll(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  /** Write files, check and apply the patch, and return the patched files. */
  function applyInRepo(
    caseName: string,
    files: Record<string, Buffer>,
    build: (dir: string) => Finding[],
    expectedReplacements: number,
  ): Record<string, Buffer> {
    const dir = caseName;
    const contents = new Map<string, Buffer>();
    for (const [name, bytes] of Object.entries(files)) {
      const rel = `${dir}/${name}`;
      const abs = join(repo, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, bytes);
      contents.set(rel, bytes);
    }
    const patch = formatPatch(build(dir), {}, contents);
    expect(patch.match(/^\+[^+]/gm)?.length ?? 0).toBe(expectedReplacements);
    const patchFile = join(repo, `${caseName}.patch`);
    writeFileSync(patchFile, patch);
    git("apply", "--check", patchFile);
    git("apply", patchFile);
    const out: Record<string, Buffer> = {};
    for (const name of Object.keys(files)) out[name] = readFileSync(join(repo, dir, name));
    return out;
  }

  it("applies a single-file, single-URL patch", () => {
    const md = Buffer.from(`${lines(5)}Read [the docs](https://old.acme.dev/docs).\n${lines(5, "end")}`);
    const out = applyInRepo(
      "single",
      { "README.md": md },
      (d) => [finding([occAt(`${d}/README.md`, md, "https://old.acme.dev/docs")], [fix("https://acme.dev/docs")])],
      1,
    );
    expect(out["README.md"]!.toString()).toBe(md.toString().replace("https://old.acme.dev/docs", "https://acme.dev/docs"));
  });

  it("applies several files, separate and merged hunks, and two URLs on one line", () => {
    const a = Buffer.from(
      [
        "top https://one.acme.dev/1",
        ...Array.from({ length: 4 }, (_, i) => `filler ${i}`),
        "near https://two.acme.dev/2",
        ...Array.from({ length: 12 }, (_, i) => `gap ${i}`),
        "pair https://three.acme.dev/3 and https://four.acme.dev/4",
        "last line",
        "",
      ].join("\n"),
    );
    const b = Buffer.from("only https://five.acme.dev/5 here\n");
    const out = applyInRepo(
      "multi",
      { "docs/a.md": a, "docs/sub dir/b.md": b },
      (d) => [
        finding([occAt(`${d}/docs/a.md`, a, "https://one.acme.dev/1")], [fix("https://one.acme.dev/one")]),
        finding([occAt(`${d}/docs/a.md`, a, "https://two.acme.dev/2")], [fix("https://two.acme.dev/2/")]),
        finding(
          [occAt(`${d}/docs/a.md`, a, "https://three.acme.dev/3")],
          [fix("https://three.acme.dev/three-is-much-longer-now")],
        ),
        finding([occAt(`${d}/docs/a.md`, a, "https://four.acme.dev/4")], [fix("https://4.acme.dev")]),
        finding([occAt(`${d}/docs/sub dir/b.md`, b, "https://five.acme.dev/5")], [fix("https://five.acme.dev/v")]),
      ],
      4, // replaced lines: top, near, pair (both URLs), only
    );
    expect(out["docs/a.md"]!.toString()).toBe(
      a
        .toString()
        .replace("https://one.acme.dev/1", "https://one.acme.dev/one")
        .replace("https://two.acme.dev/2", "https://two.acme.dev/2/")
        .replace("https://three.acme.dev/3", "https://three.acme.dev/three-is-much-longer-now")
        .replace("https://four.acme.dev/4", "https://4.acme.dev"),
    );
    expect(out["docs/sub dir/b.md"]!.toString()).toBe("only https://five.acme.dev/v here\n");
  });

  it("applies to one finding with several occurrences in one file", () => {
    const md = Buffer.from("a https://old.acme.dev/x\nb\nc https://old.acme.dev/x\n");
    const out = applyInRepo(
      "repeat",
      { "a.md": md },
      (d) => [
        finding(
          [occAt(`${d}/a.md`, md, "https://old.acme.dev/x", 0), occAt(`${d}/a.md`, md, "https://old.acme.dev/x", 1)],
          [fix("https://acme.dev/x")],
        ),
      ],
      2,
    );
    expect(out["a.md"]!.toString()).toBe("a https://acme.dev/x\nb\nc https://acme.dev/x\n");
  });

  it("preserves CRLF line endings", () => {
    const md = Buffer.from("one\r\ntwo https://old.acme.dev/c\r\nthree\r\n");
    const out = applyInRepo(
      "crlf",
      { "a.md": md },
      (d) => [finding([occAt(`${d}/a.md`, md, "https://old.acme.dev/c")], [fix("https://acme.dev/c")])],
      1,
    );
    expect(out["a.md"]!.toString()).toBe("one\r\ntwo https://acme.dev/c\r\nthree\r\n");
  });

  it("handles a file without a trailing newline", () => {
    const md = Buffer.from("first\nlast https://old.acme.dev/n");
    const out = applyInRepo(
      "no-eol",
      { "a.md": md },
      (d) => [finding([occAt(`${d}/a.md`, md, "https://old.acme.dev/n")], [fix("https://acme.dev/n")])],
      1,
    );
    expect(out["a.md"]!.toString()).toBe("first\nlast https://acme.dev/n");
  });

  it("uses byte offsets correctly with a BOM and multi-byte characters", () => {
    const md = Buffer.from("\uFEFFCafé ☕ — naïve 日本語 [x](https://old.acme.dev/ü)\nnext\n", "utf8");
    const out = applyInRepo(
      "utf8",
      { "a.md": md },
      (d) => [finding([occAt(`${d}/a.md`, md, "https://old.acme.dev/ü")], [fix("https://acme.dev/ü")])],
      1,
    );
    expect(out["a.md"]!.equals(Buffer.from("\uFEFFCafé ☕ — naïve 日本語 [x](https://acme.dev/ü)\nnext\n", "utf8"))).toBe(true);
  });

  it("applies with an unverified preamble present", () => {
    const md = Buffer.from("x https://bloodsucker.dev/a y\n");
    const out = applyInRepo(
      "unverified",
      { "a.md": md },
      (d) => [
        finding(
          [occAt(`${d}/a.md`, md, "https://bloodsucker.dev/a")],
          [fix("https://web.archive.org/web/2019/https://bloodsucker.dev/a", 0.9, "snapshot-pin")],
          "vampire",
          "domain-reregistered",
          { unverified: true, confidence: 0.6 },
        ),
      ],
      1,
    );
    expect(out["a.md"]!.toString()).toBe("x https://web.archive.org/web/2019/https://bloodsucker.dev/a y\n");
  });

  it("quotes non-ASCII file names the way git expects", () => {
    const md = Buffer.from("x https://old.acme.dev/q y\n");
    const out = applyInRepo(
      "quoted",
      { "notes/café draft.md": md },
      (d) => [
        finding([occAt(`${d}/notes/café draft.md`, md, "https://old.acme.dev/q")], [fix("https://acme.dev/q")]),
      ],
      1,
    );
    expect(out["notes/café draft.md"]!.toString()).toBe("x https://acme.dev/q y\n");
  });

  it("replaces the whole link with its text for an unlink fix", () => {
    const md = Buffer.from("See [the old site](https://bloodsucker.dev/) for details.\n");
    const start = md.indexOf("[the old site]");
    const end = md.indexOf(")") + 1;
    const out = applyInRepo(
      "unlink",
      { "a.md": md },
      (d) => {
        const o = occAt(`${d}/a.md`, md, "https://bloodsucker.dev/", 0, {
          nodeRange: { start, end },
          linkText: "the old site",
        });
        return [finding([o], [{ url: "", confidence: 0.9, source: "unlink", autoApply: true }], "vampire", "parked")];
      },
      1,
    );
    expect(out["a.md"]!.toString()).toBe("See the old site for details.\n");
  });
});
