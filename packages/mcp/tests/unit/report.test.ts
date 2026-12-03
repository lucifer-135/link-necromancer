import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NO_HISTORY_SENTENCE, icannRegistrableDomain, type FixCandidate } from "@link-necromancer/core";
import {
  DropCounter,
  MAX_OCCURRENCES,
  MAX_HOPS,
  compareScanFindings,
  guardVampireFixes,
  snapshotDateOf,
  toFixReport,
  toLinkReport,
  toScanFindingReport,
} from "../../src/output/report.js";
import { finding, findingArb, fixArb, markerArb, occurrence, seanceEvidence } from "../support/findings.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { OUTPUT_SCHEMAS } from "../../src/tools/schemas.js";

const DEAD = new Set(["vampire", "ghost", "zombie"]);

describe("Property 7: verdict fidelity", () => {
  it("keeps verdict, reason code, confidence and unverified; dead is exactly vampire, ghost, zombie", () => {
    fc.assert(
      fc.property(markerArb.chain(findingArb), (f) => {
        const link = toLinkReport("https://acme.dev/input", f, new DropCounter());
        expect(link.verdict).toBe(f.verdict);
        expect(link.reasonCode).toBe(f.reasonCode);
        expect(link.confidence).toBe(f.confidence);
        expect(link.unverified).toBe(f.unverified);
        expect(link.dead).toBe(DEAD.has(f.verdict));
        const scanned = toScanFindingReport(f, new DropCounter());
        if (scanned !== null) {
          expect(scanned.verdict).toBe(f.verdict);
          expect(scanned.reasonCode).toBe(f.reasonCode);
          expect(scanned.confidence).toBe(f.confidence);
          expect(scanned.unverified).toBe(f.unverified);
        }
      }),
      { numRuns: 200 },
    );
  }, 60_000);
});

describe("Property 4: page and file text stay out of reports", () => {
  it("a marker in liveText, archiveText, titles, linkText or owner never appears", () => {
    fc.assert(
      fc.property(markerArb, fc.context(), (marker, ctx) => {
        const f = fc.sample(findingArb(marker), 1)[0]!;
        const drops = new DropCounter();
        const out = JSON.stringify([
          toLinkReport("https://acme.dev/input", f, drops),
          toScanFindingReport(f, drops),
          f.fixes.map((x) => toFixReport(x, drops)),
        ]);
        ctx.log(out.slice(0, 200));
        expect(out).not.toContain(marker);
      }),
      { numRuns: 200 },
    );
  }, 60_000);
});

describe("Property 8: vampire fix guard", () => {
  it("drops every fix on the input's registrable domain unless it is a web.archive.org snapshot", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("https://acme.dev/x", "https://docs.acme.dev/y", "https://a.b.co.uk/z"),
        fc.array(fixArb, { maxLength: 10 }),
        (input, fixes) => {
          const kept = guardVampireFixes(input, "vampire", fixes);
          const inputDomain = icannRegistrableDomain(new URL(input).hostname);
          for (const fix of kept) {
            if (fix.source === "unlink") continue;
            let host: string;
            try {
              host = new URL(fix.url).hostname;
            } catch {
              continue;
            }
            if (host === "web.archive.org") continue;
            expect(icannRegistrableDomain(host)).not.toBe(inputDomain);
          }
          // Order is kept.
          expect(kept).toEqual(fixes.filter((f) => kept.includes(f)));
        },
      ),
      { numRuns: 200 },
    );
  }, 60_000);

  it("keeps fixes for other verdicts untouched", () => {
    const fixes: FixCandidate[] = [
      { url: "https://acme.dev/new", confidence: 0.98, source: "live-redirect", autoApply: true },
    ];
    expect(guardVampireFixes("https://acme.dev/old", "ghost", fixes)).toEqual(fixes);
    expect(guardVampireFixes("https://acme.dev/old", "vampire", fixes)).toEqual([]);
    const pin: FixCandidate = {
      url: "https://web.archive.org/web/20190101000000/https://acme.dev/old",
      confidence: 0.6,
      source: "snapshot-pin",
      autoApply: true,
    };
    expect(guardVampireFixes("https://web.archive.org/x", "vampire", [pin])).toEqual([pin]);
  });
});

describe("toLinkReport", () => {
  it("re-serializes the URLs, converts the RDAP date to ISO and keeps only listed evidence", () => {
    const f = finding("domain-reregistered", {
      canonicalUrl: "https://acme.dev/page",
      fragment: "intro",
      unverified: true,
      confidence: 0.6,
      evidence: {
        httpStatus: 200,
        dnsResult: "resolved",
        rdapRegistrationDate: new Date("2024-03-01T12:00:00Z"),
        parkingNs: false,
        pageSignatureMatch: false,
        softProbeStatus: 404,
        softProbeSimilarity: 0.12,
        ssrfRejected: false,
        githubOwner: { name: "someone", status: "missing" },
        reference: {
          source: "links.lock",
          recordedAt: "2024-01-01",
          drift: 0.2,
          titleThen: "then",
          titleNow: "now",
        },
      },
    });
    const link = toLinkReport("HTTPS://ACME.dev/page#intro", f, new DropCounter());
    expect(link.url).toBe("https://acme.dev/page#intro");
    expect(link.canonicalUrl).toBe("https://acme.dev/page");
    expect(link.fragment).toBe("intro");
    expect(link.evidence).toEqual({
      summary: "The domain was registered again on 2024-03-01, after the link was added.",
      httpStatus: 200,
      dnsResult: "resolved",
      rdapRegistrationDate: "2024-03-01T12:00:00.000Z",
      parkingNs: false,
      pageSignatureMatch: false,
      softProbeStatus: 404,
      softProbeSimilarity: 0.12,
      ssrfRejected: false,
    });
  });

  it("caps the redirect chain at 10 hops and drops unusable hop URLs", () => {
    const chain = [
      { url: "javascript:alert(1)", status: 301 },
      ...Array.from({ length: 14 }, (_, i) => ({ url: `https://acme.dev/${i}`, status: 301 })),
    ];
    const drops = new DropCounter();
    const link = toLinkReport(
      "https://acme.dev/start",
      finding("permanent-redirect", { evidence: { redirectChain: chain } }),
      drops,
    );
    expect(link.evidence.redirectChain).toHaveLength(MAX_HOPS);
    expect(link.evidence.redirectChain![0]!.url).toBe("https://acme.dev/0");
    expect(drops.count).toBe(1);
    expect(link.evidence.summary).toBe(
      "The link moved permanently to another page on the same site (redirect hops: 15).",
    );
  });

  it("reports séance numbers and snapshot without page text", () => {
    const f = finding("content-drift", { evidence: { httpStatus: 200, seance: seanceEvidence() } });
    const link = toLinkReport("https://acme.dev/page", f, new DropCounter());
    expect(link.evidence.seance).toEqual({
      drift: 0.7,
      snapshotTimestamp: "20200102030405",
      snapshotUrl: "https://web.archive.org/web/20200102030405id_/https://acme.dev/page",
    });
    expect(JSON.stringify(link)).not.toMatch(/live text|archive text|title/i);
  });

  it("drops séance evidence whose snapshot URL is unusable and counts it", () => {
    const drops = new DropCounter();
    const f = finding("ok", { evidence: { seance: seanceEvidence({ snapshotUrl: "file:///etc/passwd" }) } });
    const link = toLinkReport("https://acme.dev/page", f, drops);
    expect(link.evidence.seance).toBeUndefined();
    expect(drops.count).toBe(1);
  });

  it("sets archiveHistory and ends the summary with the no-history sentence for never-captured", () => {
    const f = finding("http-404", { evidence: { httpStatus: 404, archiveHistory: "never-captured" } });
    const link = toLinkReport("https://acme.dev/page", f, new DropCounter());
    expect(link.archiveHistory).toBe("never-captured");
    expect(link.evidence.summary.endsWith(NO_HISTORY_SENTENCE)).toBe(true);
    const captured = toLinkReport(
      "https://acme.dev/page",
      finding("http-404", { evidence: { archiveHistory: "captured" } }),
      new DropCounter(),
    );
    expect(captured.archiveHistory).toBe("captured");
    expect(captured.evidence.summary).not.toContain(NO_HISTORY_SENTENCE);
  });
});

describe("toFixReport", () => {
  it("marks snapshot pins archived with the ISO snapshot date", () => {
    const report = toFixReport(
      {
        url: "https://web.archive.org/web/20190304050607/https://acme.dev/old",
        confidence: 0.9,
        source: "snapshot-pin",
        autoApply: true,
      },
      new DropCounter(),
    );
    expect(report).toEqual({
      action: "replace",
      url: "https://web.archive.org/web/20190304050607/https://acme.dev/old",
      source: "snapshot-pin",
      confidence: 0.9,
      autoApply: true,
      archived: true,
      snapshotDate: "2019-03-04T05:06:07Z",
    });
  });

  it("gives unlink fixes no url", () => {
    const report = toFixReport({ url: "", confidence: 0.6, source: "unlink", autoApply: false }, new DropCounter());
    expect(report).toEqual({
      action: "unlink",
      source: "unlink",
      confidence: 0.6,
      autoApply: false,
      archived: false,
    });
  });

  it("drops fixes with unusable URLs and counts them", () => {
    const drops = new DropCounter();
    expect(
      toFixReport({ url: "data:text/html,x", confidence: 0.9, source: "sitemap", autoApply: false }, drops),
    ).toBeNull();
    expect(drops.count).toBe(1);
  });

  it("parses only valid 14-digit Wayback timestamps", () => {
    expect(snapshotDateOf("https://web.archive.org/web/20191231235959/https://a.dev/")).toBe(
      "2019-12-31T23:59:59Z",
    );
    expect(snapshotDateOf("https://web.archive.org/web/20191331235959/https://a.dev/")).toBeUndefined();
    expect(snapshotDateOf("https://web.archive.org/web/2019/https://a.dev/")).toBeUndefined();
    expect(snapshotDateOf("https://acme.dev/web/20191231235959/x")).toBeUndefined();
  });
});

describe("toScanFindingReport", () => {
  it("lists at most 5 occurrences as sanitized POSIX paths with the total count", () => {
    const occurrences = Array.from({ length: 7 }, (_, i) =>
      occurrence({ file: `docs\\sub\u200b/f${i}.md`, line: i + 1, col: 2, linkText: "secret text" }),
    );
    const report = toScanFindingReport(finding("http-404", { occurrences }), new DropCounter())!;
    expect(report.occurrenceCount).toBe(7);
    expect(report.occurrences).toHaveLength(MAX_OCCURRENCES);
    expect(report.occurrences[0]).toEqual({ file: "docs/sub/f0.md", line: 1, col: 2 });
    expect(JSON.stringify(report)).not.toContain("secret text");
  });

  it("labels links that run code", () => {
    const report = toScanFindingReport(
      finding("http-404", {
        occurrences: [occurrence({ execution: "pipe-to-shell" }), occurrence({ execution: "git-clone" })],
      }),
      new DropCounter(),
    )!;
    expect(report.runsCode).toEqual(["git-clone", "pipe-to-shell"]);
    expect(report.runsCodeLabel).toBe("Runs code: git-clone, pipe-to-shell");
    const plain = toScanFindingReport(finding("http-404"), new DropCounter())!;
    expect(plain).not.toHaveProperty("runsCode");
    expect(plain).not.toHaveProperty("runsCodeLabel");
  });

  it("drops a finding whose canonical URL is unusable and counts it", () => {
    const drops = new DropCounter();
    expect(toScanFindingReport(finding("skipped", { canonicalUrl: "mailto:a@b.c" }), drops)).toBeNull();
    expect(drops.count).toBe(1);
  });
});

describe("compareScanFindings", () => {
  it("orders code-running first, then vampire, ghost, zombie, wanderer, unknown, confidence, URL", () => {
    const list = [
      finding("timeout", { canonicalUrl: "https://a.dev/1", confidence: 0.5 }),
      finding("http-404", { canonicalUrl: "https://b.dev/", confidence: 0.8 }),
      finding("http-404", { canonicalUrl: "https://a.dev/", confidence: 0.8 }),
      finding("http-410", { canonicalUrl: "https://c.dev/", confidence: 0.95 }),
      finding("parked", { canonicalUrl: "https://z.dev/", confidence: 0.9 }),
      finding("soft-404", { canonicalUrl: "https://a.dev/s", confidence: 0.9 }),
      finding("permanent-redirect", { canonicalUrl: "https://a.dev/w", confidence: 0.98 }),
      finding("timeout", {
        canonicalUrl: "https://run.dev/install.sh",
        confidence: 0,
        occurrences: [occurrence({ execution: "pipe-to-shell" })],
      }),
    ];
    const sorted = [...list].sort(compareScanFindings).map((f) => f.canonicalUrl);
    expect(sorted).toEqual([
      "https://run.dev/install.sh",
      "https://z.dev/",
      "https://c.dev/",
      "https://a.dev/",
      "https://b.dev/",
      "https://a.dev/s",
      "https://a.dev/w",
      "https://a.dev/1",
    ]);
  });
});

describe("page-hijacked evidence", () => {
  const hijacked = finding("page-hijacked", {
    evidence: {
      httpStatus: 200,
      seance: seanceEvidence({ drift: 0.95 }),
      hijack: { category: "pharmacy", terms: ["viagra", "cialis", "online pharmacy"] },
    },
  });
  const checkLinkValid = new AjvJsonSchemaValidator().getValidator(OUTPUT_SCHEMAS.check_link);

  it("passes evidence.hijack through and names the category in the summary", () => {
    const link = toLinkReport("https://acme.dev/page", hijacked, new DropCounter());
    expect(link.evidence.hijack).toEqual({ category: "pharmacy", terms: ["viagra", "cialis", "online pharmacy"] });
    expect(link.evidence.summary).toContain("pharmacy spam");
    expect(link.evidence.summary).not.toMatch(/gambling|adult|payday/);
    expect(toScanFindingReport(hijacked, new DropCounter())?.summary).toBe(link.evidence.summary);
  });

  it("matches the check_link output schema", () => {
    const link = toLinkReport("https://acme.dev/page", hijacked, new DropCounter());
    const r = checkLinkValid({ link, droppedUrls: 0 });
    expect(r.errorMessage).toBeUndefined();
    expect(r.valid).toBe(true);
  });

  it("drops a category it does not know and keeps the generic sentence", () => {
    const odd = finding("page-hijacked", {
      evidence: { hijack: { category: "crypto" as never, terms: ["x"] } },
    });
    const link = toLinkReport("https://acme.dev/page", odd, new DropCounter());
    expect(link.evidence.hijack).toBeUndefined();
    expect(link.evidence.summary).toContain("gambling, adult, pharmacy or payday-loan spam");
  });

  it("keeps at most five short terms with no control characters", () => {
    const many = finding("page-hijacked", {
      evidence: {
        hijack: { category: "gambling", terms: ["casino", "slots\u202e", "poker", "x".repeat(200), "bet", "roulette", "jackpot"] },
      },
    });
    const terms = toLinkReport("https://acme.dev/page", many, new DropCounter()).evidence.hijack?.terms ?? [];
    expect(terms.length).toBeLessThanOrEqual(5);
    for (const t of terms) {
      expect(t.length).toBeLessThanOrEqual(40);
      expect(t).not.toMatch(/[\u202e]/);
    }
  });
});
