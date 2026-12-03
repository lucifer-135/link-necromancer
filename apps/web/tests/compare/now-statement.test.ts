import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Evidence, Finding } from "@link-necromancer/core/pure";
import { REASON_CODE_VERDICT, type ReasonCode } from "@link-necromancer/core/pure";
import { formatLongDate, livePageQuote, nowStatement, NOW_STATEMENTS, QUOTE_WORDS } from "../../lib/compare/now-statement";

const VERDICT_OF = REASON_CODE_VERDICT;

const CODES = Object.keys(VERDICT_OF) as ReasonCode[];
const UNKNOWN_CODES = CODES.filter((c) => VERDICT_OF[c] === "unknown");
const GHOST_CODES = CODES.filter((c) => VERDICT_OF[c] === "ghost");

function finding(
  reasonCode: ReasonCode,
  evidence: Evidence = {},
  over: Partial<Finding> = {},
): Finding {
  return {
    canonicalUrl: "https://old-docs.example.com/guide",
    fragment: undefined,
    occurrences: [],
    verdict: VERDICT_OF[reasonCode],
    reasonCode,
    confidence: 0.9,
    unverified: false,
    evidence,
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
    ...over,
  };
}

const chain = [
  { url: "https://old-docs.example.com/guide", status: 301 },
  { url: "https://casino.example.net/win", status: 200 },
];

describe("NOW_STATEMENTS headlines", () => {
  const cases: [ReasonCode, Evidence, Partial<Finding>, string][] = [
    [
      "domain-available",
      { dnsResult: "nxdomain" },
      {},
      "Nothing. The domain old-docs.example.com is not registered; anyone can buy it.",
    ],
    [
      "domain-reregistered",
      { rdapRegistrationDate: new Date("2023-05-10T00:00:00Z") },
      {},
      "A different site. old-docs.example.com was registered again on 10 May 2023, after this link was added.",
    ],
    [
      "parked",
      { parkingNs: true },
      {},
      "A parking page. old-docs.example.com shows a domain-parking page.",
    ],
    [
      "hostile-redirect",
      { redirectChain: chain },
      {},
      "A different site. The link now sends visitors to casino.example.net.",
    ],
    ["http-404", { httpStatus: 404 }, {}, "Nothing. The server answers 404 Not Found."],
    [
      "http-410",
      { httpStatus: 410 },
      {},
      "Nothing. The server answers 410 Gone: the page was removed on purpose.",
    ],
    [
      "dns-nxdomain",
      { dnsResult: "nxdomain" },
      {},
      "Nothing. The name old-docs.example.com no longer exists in DNS.",
    ],
    [
      "connection-refused",
      {},
      {},
      "Nothing. The server at old-docs.example.com refuses connections.",
    ],
    ["soft-404", { httpStatus: 200 }, {}, "An error page that answers 200 OK."],
    [
      "redirect-to-root",
      {
        redirectChain: [
          { url: "https://old-docs.example.com/guide", status: 301 },
          { url: "https://old-docs.example.com/", status: 200 },
        ],
      },
      {},
      "The home page. This deep link now lands on https://old-docs.example.com/.",
    ],
    [
      "content-drift",
      { httpStatus: 200 },
      {},
      "The page is still there, but its text has changed.",
    ],
    [
      "fragment-missing",
      { httpStatus: 200 },
      { fragment: "install" },
      "The page is there, but the section #install is gone.",
    ],
    [
      "permanent-redirect",
      {
        redirectChain: [
          { url: "https://old-docs.example.com/guide", status: 301 },
          { url: "https://old-docs.example.com/v2/guide", status: 200 },
        ],
      },
      {},
      "The page moved to https://old-docs.example.com/v2/guide.",
    ],
    [
      "https-upgrade",
      {
        redirectChain: [
          { url: "http://old-docs.example.com/guide", status: 301 },
          { url: "https://old-docs.example.com/guide", status: 200 },
        ],
      },
      {},
      "The page moved to https://old-docs.example.com/guide.",
    ],
    ["ok", { httpStatus: 200 }, {}, "The page still answers."],
    [
      "http-403",
      { httpStatus: 403 },
      {},
      "Could not read the page now (the server answered 403 Forbidden). This does not mean it is gone.",
    ],
    [
      "timeout",
      {},
      {},
      "Could not read the page now (the request timed out). This does not mean it is gone.",
    ],
    ["skipped", { ssrfRejected: true }, {}, "Not checked: private address or reserved name."],
  ];

  it.each(cases)("%s", (code, evidence, over, headline) => {
    expect(NOW_STATEMENTS[code](finding(code, evidence, over)).headline).toBe(headline);
  });

  it("states a missing GitHub owner as unverified, from evidence or the URL", () => {
    const text =
      "The GitHub owner name old-org no longer exists and may be open to registration. GitHub blocks reuse of some names; this was not verified.";
    const withEvidence = finding(
      "namespace-available",
      { httpStatus: 404, githubOwner: { name: "old-org", status: "missing" } },
      { canonicalUrl: "https://github.com/old-org/tool" },
    );
    expect(nowStatement(withEvidence).headline).toBe(text);
    expect(nowStatement(withEvidence).evidence.map((l) => l.label)).toEqual([
      "GitHub owner",
      "HTTP status",
    ]);
    const fromUrl = finding(
      "namespace-available",
      {},
      { canonicalUrl: "https://github.com/old-org/tool" },
    );
    expect(nowStatement(fromUrl).headline).toBe(text);
  });

  it("states an unsupported scheme for a skipped non-http link", () => {
    const f = finding("skipped", {}, { canonicalUrl: "ftp://files.example/x" });
    expect(nowStatement(f).headline).toBe("Not checked: unsupported scheme.");
  });

  it("names the 5xx status when known", () => {
    expect(nowStatement(finding("http-5xx", { httpStatus: 503 })).headline).toBe(
      "Could not read the page now (the server answered 503, a server error). This does not mean it is gone.",
    );
  });

  it("explains page-hijacked with the category and never shows the page text", () => {
    const s = nowStatement(
      finding("page-hijacked", { httpStatus: 200, redirectChain: chain, hijack: { category: "gambling", terms: ["sportsbook"] } }),
    );
    expect(s.headline).toBe(
      "A different site. The page now shows gambling content that the archived copy did not have.",
    );
    expect(s.showsText).toBe(false);
    expect(s.evidence.every((l) => l.href === null)).toBe(true);
    expect(nowStatement(finding("page-hijacked")).headline).toBe(
      "A different site. The page now shows spam that the archived copy did not have.",
    );
  });

  it("says a skipped link that answered 200 was a bot challenge", () => {
    expect(nowStatement(finding("skipped", { httpStatus: 200 })).headline).toBe(
      "Not checked: the site answered with a bot challenge page.",
    );
  });

  it("falls back gracefully when the redirect chain or date is missing", () => {
    expect(nowStatement(finding("hostile-redirect")).headline).toBe(
      "A different site. The link now sends visitors to another site.",
    );
    expect(nowStatement(finding("domain-reregistered")).headline).toBe(
      "A different site. old-docs.example.com was registered again after this link was added.",
    );
  });
});

describe("NOW_STATEMENTS evidence and text", () => {
  it("property 13: every ReasonCode maps to a statement; showsText false where required", () => {
    const hidden = new Set<ReasonCode>([
      "parked",
      "hostile-redirect",
      "domain-available",
      "namespace-available",
      ...GHOST_CODES,
      ...UNKNOWN_CODES,
    ]);
    expect(Object.keys(NOW_STATEMENTS).sort()).toEqual([...CODES].sort());
    for (const c of CODES) {
      const s = NOW_STATEMENTS[c](finding(c));
      expect(s.headline.length).toBeGreaterThan(0);
      if (hidden.has(c)) expect(s.showsText).toBe(false);
    }
    for (const c of [
      "domain-reregistered",
      "soft-404",
      "redirect-to-root",
      "content-drift",
      "fragment-missing",
      "permanent-redirect",
      "https-upgrade",
      "ok",
    ] as const) {
      expect(NOW_STATEMENTS[c](finding(c)).showsText).toBe(true);
    }
  });

  it("unknown codes never start with 'Nothing' and say it does not mean gone", () => {
    for (const c of UNKNOWN_CODES) {
      const s = NOW_STATEMENTS[c](finding(c, { httpStatus: 500, ssrfRejected: true }));
      expect(s.headline.startsWith("Nothing")).toBe(false);
      if (c !== "skipped") expect(s.headline).toContain("This does not mean it is gone.");
    }
  });

  it("vampire and hostile hosts carry href: null", () => {
    const evidence: Evidence = {
      redirectChain: chain,
      httpStatus: 200,
      dnsResult: "resolved",
      parkingNs: true,
    };
    for (const c of CODES.filter((c) => VERDICT_OF[c] === "vampire")) {
      for (const line of NOW_STATEMENTS[c](finding(c, evidence)).evidence)
        expect(line.href).toBeNull();
    }
  });

  it("links redirect hops with a safe href for non-vampire findings", () => {
    const s = nowStatement(
      finding("permanent-redirect", {
        redirectChain: [
          { url: "https://old-docs.example.com/guide", status: 301 },
          { url: "javascript:alert(1)", status: 200 },
        ],
      }),
    );
    const hrefs = s.evidence.map((l) => l.href);
    expect(hrefs).toContain("https://old-docs.example.com/guide");
    expect(hrefs).toContain(null);
  });

  it("lists the evidence fields from the design table", () => {
    const labels = (code: ReasonCode, ev: Evidence, over: Partial<Finding> = {}) =>
      nowStatement(finding(code, ev, over)).evidence.map((l) => l.label);
    expect(labels("domain-available", { dnsResult: "nxdomain" })).toEqual(["DNS", "RDAP"]);
    expect(
      labels("domain-reregistered", {
        rdapRegistrationDate: new Date("2023-05-10T00:00:00Z"),
        seance: {
          snapshotTimestamp: "20190304000000",
          snapshotUrl: "https://web.archive.org/x",
          drift: 0.72,
          liveText: "",
          archiveText: "",
          wordDiff: "",
        },
      }),
    ).toEqual(["RDAP registration date", "Text changed"]);
    expect(labels("parked", { parkingNs: true, pageSignatureMatch: true })).toEqual([
      "Name servers",
      "Page",
    ]);
    expect(labels("hostile-redirect", { redirectChain: chain })).toEqual(["Redirect", "Redirect"]);
    expect(labels("http-404", { httpStatus: 404, redirectChain: chain })).toEqual([
      "HTTP status",
      "Redirect",
      "Redirect",
    ]);
    expect(labels("connection-refused", { httpStatus: 0 })).toEqual([]);
    expect(labels("soft-404", { softProbeStatus: 200, softProbeSimilarity: 0.97 })).toEqual([
      "Probe status",
      "Probe similarity",
    ]);
    expect(labels("skipped", { ssrfRejected: true })).toEqual(["SSRF guard"]);
    expect(labels("ok", {})).toEqual([]);
  });

  it("shows drift as a share with the 0.6 and 0.8 marks", () => {
    const s = nowStatement(
      finding("content-drift", {
        seance: {
          snapshotTimestamp: "20190304000000",
          snapshotUrl: "https://web.archive.org/x",
          drift: 0.72,
          liveText: "",
          archiveText: "",
          wordDiff: "",
        },
      }),
    );
    const drift = s.evidence.find((l) => l.label === "Text changed");
    expect(drift?.value).toBe("72% of the text changed (marks: 60% drift, 80% strong drift)");
  });

  it("never renders text into an href that is not http(s), for any URL in evidence", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ url: fc.string(), status: fc.integer({ min: 100, max: 599 }) }), {
          maxLength: 4,
        }),
        (redirectChain) => {
          const s = nowStatement(finding("permanent-redirect", { redirectChain }));
          for (const l of s.evidence) {
            if (l.href !== null) expect(/^https?:$/.test(new URL(l.href).protocol)).toBe(true);
          }
        },
      ),
    );
  });
});

const SPORTSBOOK =
  "Best Offshore Sportsbook for US Players 2025: Top-Rated Betting Sites Online In 2025, the online sports betting landscape continues to expand, giving U.S. players access to the Best Offshore Sportsbooks.";

describe("livePageQuote", () => {
  it("quotes the first words of the page, at most 14, cut at a word and at the last clause mark", () => {
    expect(livePageQuote(SPORTSBOOK)).toBe("Best Offshore Sportsbook for US Players 2025: Top-Rated Betting Sites Online In 2025");
    const words = Array.from({ length: 20 }, (_, i) => `w${i + 1}`).join(" ");
    expect(livePageQuote(words)).toBe(`${words.split(" ").slice(0, QUOTE_WORDS).join(" ")}…`);
    expect(livePageQuote("Cheap pills here.")).toBe("Cheap pills here.");
    expect(QUOTE_WORDS).toBe(14);
  });

  it("removes control and format characters and folds white space", () => {
    expect(livePageQuote("Win\u0000 big\u202E now\u0007\n\ttoday\u200B!")).toBe("Win big now today!");
    expect(livePageQuote("\u0000\u0007 \n")).toBeUndefined();
    expect(livePageQuote("")).toBeUndefined();
  });

  it("never quotes more than 120 characters, even for one long word", () => {
    expect(livePageQuote("x".repeat(500))).toBe(`${"x".repeat(120)}…`);
  });

  it("property: at most 14 words, no control characters, the start of the page's words", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (text) => {
        const q = livePageQuote(text);
        if (q === undefined) return;
        expect(q.split(" ").length).toBeLessThanOrEqual(QUOTE_WORDS);
        expect(q).not.toMatch(/[\p{Cc}\p{Cf}]/u);
        expect(q.length).toBeLessThanOrEqual(121);
        const start = q.replace(/…$/, "").split(" ")[0];
        expect(text.replace(/\p{Cf}/gu, "").replace(/\p{Cc}/gu, " ")).toContain(start.replace(/[,;:]$/, ""));
      }),
    );
  });
});

describe("page-hijacked quote", () => {
  const hijacked = (category: "gambling" | "adult" | "pharmacy" | "payday-loans" | undefined, liveText = SPORTSBOOK) =>
    finding("page-hijacked", {
      httpStatus: 200,
      ...(category ? { hijack: { category, terms: ["sportsbook"] } } : {}),
      seance: { snapshotTimestamp: "20180811204926", snapshotUrl: "https://web.archive.org/web/20180811204926id_/x", drift: 1, liveText, archiveText: "Old", wordDiff: "" },
    });

  it("quotes the live page after the sentence for a hijacked page", () => {
    const s = nowStatement(hijacked("gambling"));
    expect(s.headline).toBe("A different site. The page now shows gambling content that the archived copy did not have.");
    expect(s.quote).toBe("Best Offshore Sportsbook for US Players 2025: Top-Rated Betting Sites Online In 2025");
    expect(nowStatement(hijacked("pharmacy")).quote).toBeDefined();
  });

  it("uses the recalled live text when it is given", () => {
    expect(nowStatement(hijacked("gambling", ""), "Fresh odds every day").quote).toBe("Fresh odds every day");
  });

  it("never quotes adult content, a page without a category, or any other reason", () => {
    expect(nowStatement(hijacked("adult")).quote).toBeUndefined();
    expect(nowStatement(hijacked(undefined)).quote).toBeUndefined();
    for (const code of CODES.filter((c) => c !== "page-hijacked"))
      expect(nowStatement(finding(code, { httpStatus: 200, hijack: { category: "gambling", terms: [] } }), SPORTSBOOK).quote, code).toBeUndefined();
  });
});

describe("formatLongDate", () => {
  it("formats a UTC day as d Month yyyy", () => {
    expect(formatLongDate(new Date("2019-03-12T23:30:00Z"))).toBe("12 March 2019");
    expect(formatLongDate(new Date("2026-01-01T00:00:00Z"))).toBe("1 January 2026");
  });
});
