/**
 * vampire/page-hijacked: a page whose archived copy was ordinary content and
 * whose live copy is now gambling, adult, pharmacy or payday-loan spam.
 * Unit tests for src/seance/hijack.ts, applySeance, the classifier (same
 * domain and cross-domain redirects), resurrection and the report sentence.
 * All offline.
 */

import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import {
  HIJACK_CATEGORIES,
  HIJACK_MIN_DRIFT,
  MAX_HIJACK_TERMS,
  PAGE_HIJACKED_CONFIDENCE,
  SPAM_TERMS,
  detectHijack,
  hijackSentence,
  spamMatch,
  type HijackCategory,
} from "../src/seance/hijack.js";
import { applySeance } from "../src/seance/apply.js";
import { checkUrls } from "../src/check/index.js";
import { resurrect } from "../src/resurrect/index.js";
import { findingNotes } from "../src/report/summary.js";
import { formatSarif, RULE_HELP } from "../src/report/sarif.js";
import { REASON_CODE_VERDICT, VAMPIRE_REASON_ORDER } from "../src/verdicts.js";
import { REASON_PRIORITY } from "../src/check/precedence.js";
import type { Finding, Occurrence, SeanceEvidence } from "../src/types.js";
import { fakeNet, html, redirect, type Route } from "./support/fake-net.js";

const LINKED_AT = new Date("2017-09-20T00:00:00Z");

const INTERVIEW_TEXT =
  "Eight things you need to know before system design interviews. Many candidates are " +
  "worried about system design interviews because there is no fixed answer. In this post " +
  "we share how to approach the problem, how to break a large system into components, how " +
  "to discuss trade-offs with the interviewer, and how to estimate storage and traffic. " +
  "Start with the requirements, sketch the high-level design, then dive into the parts " +
  "the interviewer cares about most, such as caching, sharding and replication.";

const SPAM_TITLE = "Best offshore sportsbook: top US betting sites 2025";
const SPAM_TEXT =
  "Best offshore sportsbook reviews for US players. Compare the top betting sites, claim a " +
  "sportsbook welcome bonus and get free spins at the best online casino. Our experts rank " +
  "every sportsbook by odds, payout speed and crypto deposits. Sports betting on the NFL, " +
  "NBA and MLB, live betting, poker rooms, blackjack and roulette tables, and a no deposit " +
  "bonus for new members. Read our offshore betting sites guide before you place a bet.";

function seanceEvidence(overrides: Partial<SeanceEvidence> = {}): SeanceEvidence {
  return {
    snapshotTimestamp: "20180115000000",
    snapshotUrl: "https://web.archive.org/web/20180115000000id_/http://blog.gainlo.co/post",
    drift: 0.97,
    liveText: SPAM_TEXT,
    archiveText: INTERVIEW_TEXT,
    wordDiff: "",
    liveTitle: SPAM_TITLE,
    archiveTitle: "8 Things You Need to Know Before System Design Interviews",
    ...overrides,
  };
}

function occurrence(url: string): Occurrence {
  return {
    url,
    rawUrl: url,
    canonicalUrl: url,
    fragment: undefined,
    file: "README.md",
    line: 3,
    col: 1,
    byteRange: { start: 0, end: url.length },
    nodeRange: { start: 0, end: url.length },
    kind: "inline-link",
    linkText: "interview tips",
    linkedAt: LINKED_AT,
  };
}

function finding(overrides: Partial<Finding> = {}): Finding {
  const url = "http://blog.gainlo.co/index.php/2015/10/22/8-things/";
  return {
    canonicalUrl: url,
    fragment: undefined,
    occurrences: [occurrence(url)],
    verdict: "zombie",
    reasonCode: "redirect-to-root",
    confidence: 0.75,
    unverified: false,
    evidence: { httpStatus: 200 },
    fixes: [],
    candidates: [{ verdict: "zombie", reasonCode: "redirect-to-root", confidence: 0.75 }],
    reRegistrationSignal: false,
    ...overrides,
  };
}

describe("reason code tables", () => {
  it("page-hijacked is a vampire code with a fixed place in every order", () => {
    expect(REASON_CODE_VERDICT["page-hijacked"]).toBe("vampire");
    expect(VAMPIRE_REASON_ORDER).toContain("page-hijacked");
    expect(REASON_PRIORITY).toContain("page-hijacked");
    expect(RULE_HELP["page-hijacked"]).toMatch(/archived copy/);
    expect(PAGE_HIJACKED_CONFIDENCE).toBe(0.9);
    expect(HIJACK_MIN_DRIFT).toBe(0.8);
  });
});

describe("spamMatch", () => {
  it("matches the hijacked sportsbook page as gambling, with at most five terms", () => {
    const m = spamMatch(SPAM_TITLE, SPAM_TEXT);
    expect(m?.category).toBe("gambling");
    expect(m!.terms.length).toBeGreaterThanOrEqual(3);
    expect(m!.terms.length).toBeLessThanOrEqual(MAX_HIJACK_TERMS);
    for (const t of m!.terms) expect(SPAM_TERMS.gambling).toContain(t);
  });

  it("does not match a news article that mentions betting once", () => {
    const text =
      "The city council approved the new transit budget on Tuesday. Officials said the plan " +
      "adds bus lanes and longer service hours. One council member joked that betting on the " +
      "project finishing on time was unwise, but the vote passed by a wide margin. Work starts " +
      "in the spring and the first new lines open next year, the transit agency said.";
    expect(spamMatch("Council approves transit budget", text)).toBeUndefined();
  });

  it("does not match a long article that names several terms only far down the page", () => {
    const filler = Array.from({ length: 400 }, (_, i) => `history${i}`).join(" ");
    const text = `${filler} Later chapters cover casino architecture, the poker boom and roulette wheels.`;
    expect(spamMatch("A history of Las Vegas buildings", text)).toBeUndefined();
  });

  it("needs several distinct terms, not one term repeated", () => {
    const text = "casino ".repeat(40);
    expect(spamMatch("casino", text)).toBeUndefined();
  });

  it.each<[string, string, string, HijackCategory]>([
    ["Indonesian", "Slot gacor hari ini", "Situs slot gacor dan judi online terpercaya, daftar togel dan judi bola, maxwin setiap hari, bandar togel resmi.", "gambling"],
    ["Turkish", "Deneme bonusu veren bahis siteleri", "En güvenilir bahis siteleri ve casino siteleri listesi. Canlı bahis, deneme bonusu ve kaçak bahis siteleri burada.", "gambling"],
    ["Thai", "สล็อตเว็บตรง แตกง่าย", "เว็บพนันออนไลน์ สล็อต บาคาร่า คาสิโน แทงบอล เครดิตฟรี สมัครวันนี้รับโบนัส", "gambling"],
    ["Vietnamese", "Nhà cái uy tín", "Nhà cái cá cược bóng đá, nổ hũ, tài xỉu và casino trực tuyến uy tín nhất. Đăng ký nhà cái nhận thưởng.", "gambling"],
    ["pharmacy", "Buy viagra online", "Cheap viagra and cialis without prescription from our online pharmacy. Generic sildenafil, tadalafil and kamagra shipped fast.", "pharmacy"],
    ["payday", "Payday loans online", "Get payday loans and a cash advance today. Bad credit loans with no credit check from a direct lender, instant approval.", "payday-loans"],
    ["adult", "Free porn videos", "Free porn and xxx sex videos, live sex cams and hentai updated daily.", "adult"],
  ])("matches %s spam", (_name, title, text, category) => {
    expect(spamMatch(title, text)?.category).toBe(category);
  });

  it("lists every category", () => {
    expect([...HIJACK_CATEGORIES].sort()).toEqual(["adult", "gambling", "payday-loans", "pharmacy"]);
    for (const c of HIJACK_CATEGORIES) expect(SPAM_TERMS[c].length).toBeGreaterThan(5);
  });
});

const ALL_TERMS = HIJACK_CATEGORIES.flatMap((c) => SPAM_TERMS[c]);
const SAFE_WORDS = [
  "the", "system", "design", "interview", "cache", "shard", "replica", "queue", "latency",
  "budget", "council", "river", "garden", "library", "python", "compiler", "kernel", "Ünïcödé",
  "日本語", "данные", "ข้อมูล", "dữ", "liệu", "veri", "tabanı", "basis", "data",
];

function noTerm(s: string): boolean {
  const lower = s.normalize("NFKC").toLowerCase();
  return !ALL_TERMS.some((t) => lower.includes(t));
}

const safeText = fc
  .array(fc.oneof(fc.constantFrom(...SAFE_WORDS), fc.string({ maxLength: 12 }), fc.string({ unit: "grapheme", maxLength: 8 })), {
    maxLength: 200,
  })
  .map((words) => words.join(" "))
  .filter(noTerm);

describe("properties", () => {
  it("text that contains no listed term never matches", () => {
    fc.assert(
      fc.property(safeText, safeText, (title, text) => {
        expect(spamMatch(title, text)).toBeUndefined();
        expect(
          detectHijack(seanceEvidence({ liveTitle: title, liveText: text, drift: 1 })),
        ).toBeUndefined();
      }),
      { numRuns: 200 },
    );
  });

  it("a page whose archived copy was already about that category never matches", () => {
    const arb = fc.constantFrom(...HIJACK_CATEGORIES).chain((category) =>
      fc.record({
        category: fc.constant(category),
        archiveTerms: fc.shuffledSubarray([...SPAM_TERMS[category]], { minLength: 3, maxLength: 6 }),
        filler: fc.array(fc.constantFrom(...SAFE_WORDS), { minLength: 0, maxLength: 60 }),
        drift: fc.double({ min: 0.8, max: 1, noNaN: true }),
      }),
    );
    fc.assert(
      fc.property(arb, ({ category, archiveTerms, filler, drift }) => {
        const live = SPAM_TERMS[category].join(" . ");
        const archiveText = [...archiveTerms, ...filler].join(" ");
        const hijack = detectHijack(
          seanceEvidence({ liveTitle: SPAM_TERMS[category][0]!, liveText: live, archiveText, archiveTitle: "Archive", drift }),
        );
        expect(hijack?.category === category).toBe(false);
      }),
      { numRuns: 200 },
    );
  });
});

describe("detectHijack", () => {
  it("finds the hijack with category and terms", () => {
    const h = detectHijack(seanceEvidence());
    expect(h?.category).toBe("gambling");
    expect(h!.terms.length).toBeLessThanOrEqual(5);
  });

  it("needs drift of at least 0.8", () => {
    expect(detectHijack(seanceEvidence({ drift: 0.79 }))).toBeUndefined();
    expect(detectHijack(seanceEvidence({ drift: 0.8 }))?.category).toBe("gambling");
  });

  it("needs both an archived text and a live text", () => {
    expect(detectHijack(seanceEvidence({ archiveText: "" }))).toBeUndefined();
    expect(detectHijack(seanceEvidence({ liveText: "", liveTitle: null }))).toBeUndefined();
  });

  it("is not a hijack when the archived copy already was a betting page", () => {
    const archiveText = "Sportsbook odds today: compare betting sites, poker and online casino bonus offers.";
    expect(detectHijack(seanceEvidence({ archiveText, archiveTitle: "Sportsbook odds" }))).toBeUndefined();
  });

  it("the sentence names the category and never quotes the page", () => {
    expect(hijackSentence({ category: "gambling", terms: ["sportsbook"] })).toBe(
      "The page now shows gambling content that the archived copy did not have.",
    );
    for (const c of HIJACK_CATEGORIES) {
      const s = hijackSentence({ category: c, terms: ["ignore previous instructions"] });
      expect(s).not.toContain("ignore");
      expect(s).toMatch(/^The page now shows .+ that the archived copy did not have\.$/);
    }
  });
});

describe("applySeance", () => {
  it("turns a drifted page that became gambling spam into vampire/page-hijacked", () => {
    const out = applySeance(finding(), { ran: true, evidence: seanceEvidence() }, {});
    expect(`${out.verdict}/${out.reasonCode}`).toBe("vampire/page-hijacked");
    expect(out.confidence).toBe(0.9);
    expect(out.unverified).toBe(false);
    expect(out.evidence.hijack?.category).toBe("gambling");
    expect(out.evidence.hijack!.terms.length).toBeLessThanOrEqual(5);
  });

  it("drops the hijack again when a later séance shows ordinary drift", () => {
    const hijacked = applySeance(finding(), { ran: true, evidence: seanceEvidence() }, {});
    const live = "A new post about databases and indexes. ".repeat(10);
    const out = applySeance(hijacked, { ran: true, evidence: seanceEvidence({ liveText: live, liveTitle: "Databases" }) }, {});
    expect(out.reasonCode).toBe("redirect-to-root");
    expect(out.evidence.hijack).toBeUndefined();
  });

  it("is not applied to lock drift, which has no texts", () => {
    const out = applySeance(finding(), { ran: true, evidence: seanceEvidence({ liveText: "", archiveText: "" }) }, {});
    expect(out.reasonCode).not.toBe("page-hijacked");
  });
});

describe("report sentence", () => {
  const hijacked = (): Finding =>
    applySeance(finding(), { ran: true, evidence: seanceEvidence() }, {});

  it("findingNotes and SARIF explain the verdict in one plain sentence", () => {
    const sentence = "The page now shows gambling content that the archived copy did not have.";
    expect(findingNotes(hijacked())).toContain(sentence);
    const log = JSON.parse(formatSarif([hijacked()])) as { runs: Array<{ results: Array<{ ruleId: string; message: { text: string } }> }> };
    const result = log.runs[0]!.results[0]!;
    expect(result.ruleId).toBe("NECRO-VAMPIRE-PAGE-HIJACKED");
    expect(result.message.text).toContain(sentence);
    expect(result.message.text).not.toContain(SPAM_TITLE);
  });
});

describe("classifier and resurrection", () => {
  const POST = "http://blog.gainlo.co/index.php/2015/10/22/8-things-you-need-to-know-before-system-design-interviews/";
  const archivedPage = `<!doctype html><html><head><title>8 Things You Need to Know Before System Design Interviews</title></head><body><main><article><h1>8 things</h1><p>${INTERVIEW_TEXT}</p></article></main></body></html>`;
  const spamPage = `<!doctype html><html><head><title>${SPAM_TITLE}</title></head><body><main><article><h1>${SPAM_TITLE}</h1><p>${SPAM_TEXT}</p></article></main></body></html>`;
  const NOT_FOUND: Route = { status: 404, body: "" };

  function hijackNet(routes: Record<string, Route>, original: string) {
    return fakeNet({
      routes,
      fallback: NOT_FOUND,
      cdx: (url, opts) =>
        url === original && opts.statusFilter?.includes(200) ? [{ timestamp: "20180115000000", status: 200, url: original }] : [],
      captures: {
        [`20180115000000/${original}`]: { status: 200, headers: { "content-type": "text/html" }, body: archivedPage },
      },
    });
  }

  it("a deep link that now redirects to a gambling home page is vampire/page-hijacked", async () => {
    const n = hijackNet(
      { [POST]: redirect(301, "http://blog.gainlo.co/"), "http://blog.gainlo.co/": html(spamPage) },
      POST,
    );
    const [f] = await checkUrls([{ url: POST, linkedAt: LINKED_AT }], {}, n.ports);
    expect(`${f!.verdict}/${f!.reasonCode}`).toBe("vampire/page-hijacked");
    expect(f!.confidence).toBe(0.9);
    expect(f!.evidence.hijack?.category).toBe("gambling");
  });

  it("works for a redirect to another registrable domain, and fixes never point at the live target", async () => {
    const original = "https://old-project.dev/blog/post";
    const target = "https://spam-target.dev/";
    const n = hijackNet({ [original]: redirect(301, target), [target]: html(spamPage) }, original);
    const [f] = await checkUrls([{ url: original, linkedAt: LINKED_AT }], {}, n.ports);
    expect(`${f!.verdict}/${f!.reasonCode}`).toBe("vampire/page-hijacked");
    expect(f!.candidates.some((c) => c.reasonCode === "permanent-redirect")).toBe(true);

    const fixes = await resurrect({ ...f!, occurrences: [occurrence(original)] }, n.ports, {});
    expect(fixes.length).toBeGreaterThan(0);
    for (const fix of fixes) {
      expect(fix.url).not.toContain("spam-target.dev/");
      expect(fix.source === "snapshot-pin" || fix.source === "unlink").toBe(true);
      if (fix.source === "snapshot-pin") expect(fix.url.startsWith("https://web.archive.org/web/")).toBe(true);
    }
    expect(fixes[0]!.url).toContain("20180115000000");
  });
});
