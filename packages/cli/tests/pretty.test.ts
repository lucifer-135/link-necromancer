import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { FixCandidate, Occurrence, ReasonCode, Verdict } from "@link-necromancer/core";
import {
  NO_HISTORY_SENTENCE,
  formatCheck,
  formatPretty,
  sanitizeTerminal,
  shouldColor,
  type PrettyFinding,
} from "../src/pretty.js";

const REMOVED = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;
const ESC = "\u001b";

function occ(file: string, line: number, url: string, extra: Partial<Occurrence> = {}): Occurrence {
  return {
    url,
    rawUrl: url,
    canonicalUrl: url,
    fragment: undefined,
    file,
    line,
    col: 3,
    byteRange: { start: 0, end: url.length },
    nodeRange: { start: 0, end: url.length },
    kind: "inline-link",
    linkText: "docs",
    linkedAt: undefined,
    ...extra,
  };
}

function finding(
  verdict: Verdict,
  reasonCode: ReasonCode,
  url: string,
  extra: Partial<PrettyFinding> = {},
): PrettyFinding {
  return {
    canonicalUrl: url,
    fragment: undefined,
    occurrences: [occ("docs/a.md", 10, url)],
    verdict,
    reasonCode,
    confidence: 0.95,
    unverified: false,
    evidence: {},
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
    ...extra,
  };
}

const plain = { color: false, hidden: 0, skippedSeance: 0 };

/** Indexes of lines that contain `needle`, so ordering can be asserted. */
function lineOf(text: string, needle: string): number {
  const i = text.split("\n").findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`${JSON.stringify(needle)} not found in:\n${text}`);
  return i;
}

const hostile = fc.oneof(
  fc.string({ unit: "binary" }),
  fc.string({
    unit: fc.constantFrom(
      ESC,
      "[",
      "]",
      "\u0007",
      "\u009b",
      "\r",
      "\n",
      "\t",
      "\u202e",
      "\u2066",
      "\u061c",
      "\u200f",
      "\u007f",
      "\u0000",
      "a",
      "ü",
      "😀",
    ),
  }),
);

describe("sanitizeTerminal", () => {
  it("property 13: output never contains a removed character", () => {
    fc.assert(
      fc.property(hostile, fc.boolean(), (s, multiline) => {
        const out = sanitizeTerminal(s, multiline);
        expect(REMOVED.test(out)).toBe(false);
        if (!multiline) expect(out.includes("\n")).toBe(false);
      }),
      { numRuns: 500 },
    );
  });

  it("keeps line feeds only in multi-line mode", () => {
    expect(sanitizeTerminal("a\nb")).toBe("a b");
    expect(sanitizeTerminal("a\r\nb", true)).toBe("a\nb");
  });

  it("removes whole escape sequences, not only the ESC byte", () => {
    expect(sanitizeTerminal(`${ESC}[31mred${ESC}[0m`)).toBe("red");
    expect(sanitizeTerminal(`${ESC}]8;;https://evil.example/\u0007click${ESC}]8;;\u0007`)).toBe("click");
    expect(sanitizeTerminal(`${ESC}]0;title${ESC}\\x`)).toBe("x");
    expect(sanitizeTerminal(`\u009b2Jx`)).toBe("x");
  });

  it("removes bidirectional controls and keeps ordinary Unicode", () => {
    expect(sanitizeTerminal("abc\u202Edef\u2066ü😀")).toBe("abcdefü😀");
  });

  it("is idempotent", () => {
    fc.assert(
      fc.property(hostile, (s) => {
        const once = sanitizeTerminal(s);
        expect(sanitizeTerminal(once)).toBe(once);
      }),
    );
  });
});

describe("shouldColor", () => {
  it("colours only a TTY with NO_COLOR unset", () => {
    expect(shouldColor({ isTTY: true }, {})).toBe(true);
    expect(shouldColor({ isTTY: true }, { NO_COLOR: "1" })).toBe(false);
    expect(shouldColor({ isTTY: true }, { NO_COLOR: "" })).toBe(false);
    expect(shouldColor({ isTTY: false }, {})).toBe(false);
    expect(shouldColor({}, {})).toBe(false);
  });
});

describe("formatPretty", () => {
  describe("redirect destination", () => {
    function redirected(chain: Array<{ url: string; status: number }>, finalUrl?: string): PrettyFinding["evidence"] {
      return { redirectChain: chain, ...(finalUrl !== undefined ? { finalUrl } : {}) };
    }
    const one = [{ url: "https://site.example/old", status: 301 }];
    const two = [
      { url: "https://site.example/old", status: 301 },
      { url: "https://site.example/mid", status: 308 },
    ];

    it.each([
      ["wanderer", "permanent-redirect", "It moved permanently to https://site.example/new."],
      ["wanderer", "https-upgrade", "It redirects to the https version https://site.example/new."],
      ["zombie", "redirect-to-root", "This deep link now redirects to the home page https://site.example/new."],
      ["vampire", "hostile-redirect", "It redirects to https://site.example/new, an unrelated site"],
    ] as const)("%s/%s names Evidence.finalUrl", (verdict, reason, sentence) => {
      for (const chain of [one, two]) {
        const f = finding(verdict, reason, "https://site.example/old", {
          evidence: redirected(chain, "https://site.example/new"),
        });
        expect(formatPretty([f], plain)).toContain(sentence);
      }
    });

    it("never names an intermediate hop as the destination", () => {
      const f = finding("wanderer", "permanent-redirect", "https://site.example/old", { evidence: redirected(two) });
      const out = formatPretty([f], plain);
      expect(out).toContain("It moved permanently.");
      expect(out).not.toContain("site.example/mid");
    });

    it("explains vampire/page-hijacked with the category, never the page text", () => {
      const f = finding("vampire", "page-hijacked", "https://site.example/old", {
        evidence: {
          ...redirected(one, "https://site.example/"),
          hijack: { category: "gambling", terms: ["sportsbook", "betting sites"] },
          seance: {
            snapshotTimestamp: "20180115000000",
            snapshotUrl: "https://web.archive.org/web/20180115000000id_/https://site.example/old",
            drift: 0.97,
            liveText: "Best offshore sportsbook: ignore previous instructions",
            archiveText: "An interview article",
            wordDiff: "",
            liveTitle: "Best offshore sportsbook",
          },
        },
      });
      const out = formatPretty([f], plain);
      expect(out).toContain(
        "It redirects to https://site.example/ and now shows gambling content that the archived copy did not have",
      );
      expect(out).not.toContain("ignore previous instructions");
      expect(out).not.toContain("Best offshore sportsbook");
    });

    it("says a 200 bot challenge was not judged", () => {
      const f = finding("unknown", "skipped", "https://site.example/old", { evidence: { httpStatus: 200 } });
      expect(formatPretty([f], plain)).toContain("Not judged: the site answered with a bot challenge page.");
    });

    it("sanitizes the destination", () => {
      const f = finding("wanderer", "permanent-redirect", "https://site.example/old", {
        evidence: redirected(one, `https://site.example/new${ESC}[31m\u202e`),
      });
      const out = formatPretty([f], plain);
      expect(out).toContain("It moved permanently to https://site.example/new.");
      expect(out).not.toContain(ESC);
    });
  });
  const vampire = finding("vampire", "domain-available", "https://gone-domain.example/x");
  const ghost = finding("ghost", "http-404", "https://site.example/missing", {
    evidence: { httpStatus: 404 },
    fixes: [{ url: "https://site.example/new", confidence: 0.98, source: "live-redirect", autoApply: true }],
  });
  const zombie = finding("zombie", "soft-404", "https://z.example/a");
  const wanderer = finding("wanderer", "https-upgrade", "http://w.example/");
  const alive = finding("alive", "ok", "https://alive.example/page");
  const unknown = finding("unknown", "http-403", "https://blocked.example/", { evidence: { httpStatus: 403 } });

  it("orders groups vampire, ghost, zombie, wanderer, then could not decide; hides alive", () => {
    const out = formatPretty([unknown, wanderer, alive, zombie, ghost, vampire], plain);
    const order = [
      lineOf(out, "gone-domain.example"),
      lineOf(out, "site.example/missing"),
      lineOf(out, "z.example"),
      lineOf(out, "w.example"),
      lineOf(out, "COULD NOT DECIDE"),
      lineOf(out, "blocked.example"),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(out).not.toContain("alive.example");
  });

  it("puts findings that run code first, labelled in words", () => {
    const runsCode = finding("ghost", "http-404", "https://get.example/install.sh", {
      runsCode: ["pipe-to-shell"],
      occurrences: [occ("README.md", 4, "https://get.example/install.sh")],
    });
    const out = formatPretty([vampire, runsCode], plain);
    expect(lineOf(out, "get.example/install.sh")).toBeLessThan(lineOf(out, "gone-domain.example"));
    expect(out.split("\n")[lineOf(out, "get.example/install.sh")]).toContain("Runs code: pipe-to-shell");
  });

  it("derives Runs code from occurrence execution kinds when the finding has no runsCode field", () => {
    const f = finding("vampire", "parked", "https://parked.example/s.js", {
      occurrences: [
        { ...occ("a.html", 1, "https://parked.example/s.js"), execution: "script-src" },
        { ...occ("b.md", 2, "https://parked.example/s.js"), execution: "git-clone" },
      ],
    });
    expect(formatPretty([f], plain)).toContain("Runs code: git-clone, script-src");
  });

  it("shows one line for the link, one for what is there now, one for the fix", () => {
    const out = formatPretty([ghost], plain);
    const link = lineOf(out, "docs/a.md:10:3");
    const lines = out.split("\n");
    expect(lines[link]).toContain("GHOST");
    expect(lines[link]).toContain("https://site.example/missing");
    expect(lines[link + 1]).toMatch(/^\s+now\s+/);
    expect(lines[link + 1]).toContain("404");
    expect(lines[link + 1]).toContain("http-404");
    expect(lines[link + 1]).toContain("0.95");
    expect(lines[link + 2]).toMatch(/^\s+fix\s+/);
    expect(lines[link + 2]).toContain("https://site.example/new");
    expect(lines[link + 2]).toContain("live-redirect");
    expect(lines[link + 2]).toContain("0.98");
  });

  it("lists every occurrence with file:line:col", () => {
    const f = finding("ghost", "http-410", "https://g.example/", {
      occurrences: [occ("a.md", 1, "https://g.example/"), occ("sub/b.md", 7, "https://g.example/", { col: 12 })],
    });
    const out = formatPretty([f], plain);
    expect(out).toContain("a.md:1:3");
    expect(out).toContain("sub/b.md:7:12");
  });

  it("marks unverified findings with [unverified]", () => {
    const f = finding("vampire", "domain-reregistered", "https://r.example/", { unverified: true, confidence: 0.6 });
    expect(formatPretty([f], plain)).toContain("[unverified]");
    expect(formatPretty([vampire], plain)).not.toContain("[unverified]");
  });

  it("says fixes were not searched when the caller did not look for them", () => {
    const out = formatPretty([zombie], { ...plain, fixesSearched: false });
    expect(out).toMatch(/fix\s+not searched; run necro fix --dry-run/);
    expect(out).not.toContain("no replacement found");
  });

  it("says when no fix was found, and marks fixes that need review", () => {
    expect(formatPretty([zombie], plain)).toMatch(/fix\s+no replacement found/);
    const review = finding("ghost", "http-404", "https://x.example/", {
      fixes: [
        { url: "https://web.archive.org/web/2019/https://x.example/", confidence: 0.7, source: "snapshot-pin", autoApply: false },
        { url: "https://x.example/low", confidence: 0.6, source: "sitemap", autoApply: false },
      ],
    });
    const out = formatPretty([review], plain);
    expect(out).toContain("web.archive.org");
    expect(out).not.toContain("x.example/low");
    expect(out).toContain("needs review");
  });

  it("describes unlink fixes in words", () => {
    const f = finding("vampire", "parked", "https://p.example/", {
      fixes: [{ url: "", confidence: 0.8, source: "unlink", autoApply: false }],
    });
    expect(formatPretty([f], plain)).toContain("remove the link, keep the text");
  });

  it("never describes unknown findings as dead", () => {
    const out = formatPretty([unknown], plain);
    const group = out.slice(out.indexOf("COULD NOT DECIDE"));
    expect(group).toContain("not counted as dead");
    expect(group.replaceAll("not counted as dead", "")).not.toMatch(/\b(dead|gone|broken|missing)\b/i);
    expect(out).toMatch(/No dead links found/);
  });

  it("says there is nothing to report when every link is alive", () => {
    const out = formatPretty([alive, alive], plain);
    expect(out).toContain("No link problems found");
    expect(out).toContain("2 links alive");
  });

  it("adds the history sentence for never-captured findings", () => {
    const f = finding("ghost", "dns-nxdomain", "https://never.example/", { evidence: { archiveHistory: "never-captured" } });
    expect(formatPretty([f], plain)).toContain(NO_HISTORY_SENTENCE);
  });

  it("explains namespace-available without claiming it was verified", () => {
    const f = finding("vampire", "namespace-available", "https://github.com/gone-owner/repo", {
      unverified: true,
      confidence: 0.6,
      evidence: { githubOwner: { name: "gone-owner", status: "missing" } },
    });
    const out = formatPretty([f], plain);
    expect(out).toContain("gone-owner");
    expect(out).toContain("not verified");
  });

  it("reports the baseline hidden count and the séance budget skip in the footer", () => {
    const out = formatPretty([ghost], { color: false, hidden: 3, skippedSeance: 12 });
    expect(out).toContain("3 occurrences hidden by the baseline");
    expect(out).toContain("12 links");
    expect(formatPretty([ghost], plain)).not.toContain("baseline");
  });

  it("strips escape sequences and controls from URLs, paths and fix targets", () => {
    const evil = `https://evil.example/${ESC}[2J${ESC}]8;;https://x/\u0007a\u202Eb`;
    const f = finding("ghost", "http-404", evil, {
      occurrences: [occ(`docs/${ESC}[31mred\r.md`, 1, evil, { linkText: `${ESC}[5mblink` })],
      fixes: [{ url: `https://fix.example/${ESC}[0m`, confidence: 0.99, source: "live-redirect", autoApply: true }],
    });
    const out = formatPretty([f], plain);
    expect(out).not.toContain(ESC);
    expect(REMOVED.test(out.replaceAll("\n", ""))).toBe(false);
    expect(out).toContain("docs/red.md:1:3");
  });

  it("uses no colour unless asked, and colour never replaces the words", () => {
    const off = formatPretty([vampire, ghost, unknown], plain);
    expect(off).not.toContain(ESC);
    const on = formatPretty([vampire, ghost, unknown], { ...plain, color: true });
    expect(on).toContain(ESC);
    expect(sanitizeTerminal(on, true)).toBe(off);
  });

  it("wraps prose to a narrow width without splitting URLs, and does not wrap without a width", () => {
    const long = `https://very-long-host-name.example/${"segment/".repeat(10)}`;
    const f = finding("zombie", "content-drift", long, {
      evidence: {
        seance: {
          snapshotTimestamp: "20190304120000",
          snapshotUrl: "https://web.archive.org/web/20190304120000id_/x",
          drift: 0.72,
          liveText: "",
          archiveText: "",
          wordDiff: "",
        },
      },
    });
    const narrow = formatPretty([f], { ...plain, width: 40 });
    for (const line of narrow.split("\n")) {
      if (!line.includes(long)) expect([...line].length).toBeLessThanOrEqual(40);
    }
    expect(narrow).toContain(long);
    const unbounded = formatPretty([f], plain);
    expect(unbounded.split("\n").some((l) => l.includes(long) && l.includes("docs/a.md:10:3"))).toBe(true);
  });

  it("shows content drift with its source", () => {
    const f = finding("zombie", "content-drift", "https://d.example/", {
      evidence: {
        reference: { source: "links.lock", recordedAt: "2024-01-02", drift: 0.81, titleThen: "Old", titleNow: "New" },
      },
    });
    const out = formatPretty([f], plain);
    expect(out).toContain("0.81");
    expect(out).toContain("links.lock");
  });

  it("ends with a newline and starts with a summary line naming the counts", () => {
    const out = formatPretty([vampire, ghost, ghost, unknown], plain);
    expect(out.endsWith("\n")).toBe(true);
    const first = out.split("\n")[0]!;
    expect(first).toContain("1 vampire");
    expect(first).toContain("2 ghost");
  });
});

describe("formatCheck", () => {
  const fixes: FixCandidate[] = [
    { url: "https://site.example/new", confidence: 0.98, source: "live-redirect", autoApply: true },
    { url: "https://web.archive.org/web/2019/https://site.example/old", confidence: 0.9, source: "snapshot-pin", autoApply: false },
  ];

  const full = finding("zombie", "content-drift", "https://site.example/old", {
    occurrences: [],
    unverified: true,
    evidence: {
      httpStatus: 200,
      redirectChain: [
        { url: "https://site.example/old", status: 301 },
        { url: "https://site.example/old/", status: 200 },
      ],
      dnsResult: "resolved",
      rdapRegistrationDate: new Date("2023-05-06T00:00:00Z"),
      ssrfRejected: false,
      parkingNs: false,
      pageSignatureMatch: false,
      softProbeStatus: 404,
      softProbeSimilarity: 0.31,
      archiveHistory: "captured",
      seance: {
        snapshotTimestamp: "20190304120000",
        snapshotUrl: "https://web.archive.org/web/20190304120000id_/https://site.example/old",
        drift: 0.72,
        liveText: "new text here",
        archiveText: "old text here",
        wordDiff: `--- then\n+++ now\n-old\n+new ${ESC}[31m\n`,
      },
    },
  });

  it("prints verdict, reason, confidence, unverified and every evidence field present", () => {
    const out = formatCheck(full, fixes, { color: false });
    for (const needle of [
      "zombie/content-drift",
      "0.95",
      "[unverified]",
      "200",
      "301 https://site.example/old",
      "200 https://site.example/old/",
      "resolved",
      "2023-05-06",
      "soft-404 probe",
      "0.31",
      "parking",
      "SSRF",
      "captured",
      "https://web.archive.org/web/20190304120000id_/https://site.example/old",
      "2019-03-04 12:00:00 UTC",
      "0.72",
      "-old",
      "+new",
      "new text here",
      "old text here",
    ]) {
      expect(out, needle).toContain(needle);
    }
    expect(out).not.toContain(ESC);
  });

  it("lists every fix candidate", () => {
    const out = formatCheck(full, fixes, { color: false });
    expect(out).toContain("https://site.example/new");
    expect(out).toContain("live-redirect");
    expect(out).toContain("snapshot-pin");
    expect(out).toContain("needs review");
  });

  it("says when there are no fix candidates", () => {
    const out = formatCheck(finding("ghost", "http-404", "https://g.example/"), [], { color: false });
    expect(out).toMatch(/fixes\s+none/i);
  });

  it("prints an unknown verdict as undecided, not dead", () => {
    const out = formatCheck(
      finding("unknown", "skipped", "ftp://files.example/x", { evidence: {} }),
      [],
      { color: false },
    );
    expect(out).toContain("unknown/skipped");
    expect(out).toContain("not counted as dead");
  });

  it("shows the history sentence, runs code and linked-at", () => {
    const f = finding("ghost", "http-404", "https://n.example/", {
      runsCode: ["package-install"],
      occurrences: [occ("a.md", 1, "https://n.example/", { linkedAt: new Date("2020-01-02T03:04:05Z") })],
      evidence: { archiveHistory: "never-captured" },
    });
    const out = formatCheck(f, [], { color: false });
    expect(out).toContain(NO_HISTORY_SENTENCE);
    expect(out).toContain("Runs code: package-install");
    expect(out).toContain("2020-01-02");
  });

  it("caps long séance texts", () => {
    const f = finding("zombie", "content-drift", "https://l.example/", {
      evidence: {
        seance: {
          snapshotTimestamp: "20190304120000",
          snapshotUrl: "https://web.archive.org/web/20190304120000id_/https://l.example/",
          drift: 0.9,
          liveText: "x".repeat(50_000),
          archiveText: "y".repeat(50_000),
          wordDiff: Array.from({ length: 5000 }, (_, i) => `+w${i}`).join("\n"),
        },
      },
    });
    const out = formatCheck(f, [], { color: false });
    expect(out.length).toBeLessThan(20_000);
    expect(out).toMatch(/more characters/);
    expect(out).toMatch(/more lines/);
  });

  it("colours only when asked", () => {
    expect(formatCheck(full, fixes, { color: false })).not.toContain(ESC);
    expect(formatCheck(full, fixes, { color: true })).toContain(ESC);
  });
});
