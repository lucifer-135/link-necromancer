/**
 * Builders and fast-check arbitraries for core Findings, used by the report,
 * tool and budget tests.
 */
import fc from "fast-check";
import {
  REASON_CODE_VERDICT,
  type ExecutionKind,
  type Finding,
  type FixCandidate,
  type FixSource,
  type Occurrence,
  type ReasonCode,
  type SeanceEvidence,
} from "@link-necromancer/core/pure";

export const REASONS = Object.keys(REASON_CODE_VERDICT) as ReasonCode[];
export const FIX_SOURCES: FixSource[] = [
  "live-redirect",
  "archived-redirect",
  "github-rename",
  "github-move",
  "sitemap",
  "snapshot-pin",
  "unlink",
];
export const EXECUTION_KINDS: ExecutionKind[] = [
  "pipe-to-shell",
  "git-clone",
  "package-install",
  "script-src",
  "workflow-uses",
];

export function occurrence(over: Partial<Occurrence> = {}): Occurrence {
  const url = over.url ?? "https://acme.dev/page";
  return {
    url,
    rawUrl: url,
    canonicalUrl: over.canonicalUrl ?? url,
    fragment: undefined,
    file: "docs/README.md",
    line: 1,
    col: 1,
    byteRange: { start: 0, end: url.length },
    nodeRange: { start: 0, end: url.length },
    kind: "bare-url",
    linkText: "",
    linkedAt: undefined,
    ...over,
  };
}

export function finding(reasonCode: ReasonCode, over: Partial<Finding> = {}): Finding {
  const verdict = REASON_CODE_VERDICT[reasonCode];
  return {
    canonicalUrl: "https://acme.dev/page",
    fragment: undefined,
    occurrences: [],
    verdict,
    reasonCode,
    confidence: 0.9,
    unverified: false,
    evidence: {},
    fixes: [],
    candidates: [{ verdict, reasonCode, confidence: 0.9 }],
    reRegistrationSignal: false,
    ...over,
  };
}

export function seanceEvidence(over: Partial<SeanceEvidence> = {}): SeanceEvidence {
  return {
    snapshotTimestamp: "20200102030405",
    snapshotUrl: "https://web.archive.org/web/20200102030405id_/https://acme.dev/page",
    drift: 0.7,
    liveText: "live text",
    archiveText: "archive text",
    wordDiff: "--- archive\n+++ live\n-old words\n+new words\n",
    liveTitle: "Live title",
    archiveTitle: "Archive title",
    ...over,
  };
}

const host = fc.constantFrom("acme.dev", "docs.acme.dev", "other.org", "web.archive.org", "a.b.co.uk");
const pathPart = fc.stringMatching(/^[a-z0-9/._-]{0,30}$/);
export const urlArb = fc
  .tuple(fc.constantFrom("http", "https"), host, pathPart)
  .map(([s, h, p]) => `${s}://${h}/${p}`);

/** URLs that are often not usable: other schemes, too long, unparsable. */
export const anyUrlArb = fc.oneof(
  { weight: 4, arbitrary: urlArb },
  { weight: 1, arbitrary: fc.constant("javascript:alert(1)") },
  { weight: 1, arbitrary: fc.constant("not a url") },
  { weight: 1, arbitrary: fc.constant(`https://acme.dev/${"a".repeat(2100)}`) },
);

export const fixArb: fc.Arbitrary<FixCandidate> = fc
  .record({
    url: anyUrlArb,
    confidence: fc.double({ min: 0, max: 1, noNaN: true }),
    source: fc.constantFrom(...FIX_SOURCES),
    autoApply: fc.boolean(),
  })
  .map((f) => (f.source === "unlink" ? { ...f, url: "" } : f));

export const markerArb = fc.stringMatching(/^[A-Z]{12}$/).map((s) => `MARK${s}`);

/** A Finding with every evidence field possibly set and `marker` planted in page and file text. */
export function findingArb(marker: string): fc.Arbitrary<Finding> {
  return fc
    .record({
      reasonCode: fc.constantFrom(...REASONS),
      canonicalUrl: urlArb,
      fragment: fc.option(fc.stringMatching(/^[a-z0-9-]{1,20}$/), { nil: undefined }),
      confidence: fc.double({ min: 0, max: 1, noNaN: true }),
      unverified: fc.boolean(),
      httpStatus: fc.option(fc.integer({ min: 100, max: 599 }), { nil: undefined }),
      chain: fc.option(
        fc.array(fc.record({ url: anyUrlArb, status: fc.integer({ min: 300, max: 399 }) }), {
          maxLength: 14,
        }),
        { nil: undefined },
      ),
      rdap: fc.option(fc.date({ min: new Date("1995-01-01"), max: new Date("2030-01-01"), noInvalidDate: true }), {
        nil: undefined,
      }),
      seance: fc.option(
        fc.record({
          drift: fc.double({ min: 0, max: 1, noNaN: true }),
          snapshotUrl: anyUrlArb,
        }),
        { nil: undefined },
      ),
      archiveHistory: fc.option(fc.constantFrom("captured" as const, "never-captured" as const), {
        nil: undefined,
      }),
      occurrences: fc.array(
        fc.record({
          file: fc.constantFrom("README.md", "docs/a b.md", "docs\\win.md"),
          line: fc.integer({ min: 1, max: 1000 }),
          col: fc.integer({ min: 1, max: 200 }),
          execution: fc.option(fc.constantFrom(...EXECUTION_KINDS), { nil: undefined }),
        }),
        { maxLength: 8 },
      ),
      fixes: fc.array(fixArb, { maxLength: 8 }),
    })
    .map((r) =>
      finding(r.reasonCode, {
        canonicalUrl: r.canonicalUrl,
        fragment: r.fragment,
        confidence: r.confidence,
        unverified: r.unverified,
        evidence: {
          ...(r.httpStatus !== undefined ? { httpStatus: r.httpStatus } : {}),
          ...(r.chain !== undefined ? { redirectChain: r.chain } : {}),
          ...(r.rdap !== undefined ? { rdapRegistrationDate: r.rdap } : {}),
          ...(r.seance !== undefined
            ? {
                seance: seanceEvidence({
                  drift: r.seance.drift,
                  snapshotUrl: r.seance.snapshotUrl,
                  liveText: `live ${marker} text`,
                  archiveText: `archived ${marker} text`,
                  liveTitle: `title ${marker}`,
                  archiveTitle: `old title ${marker}`,
                }),
              }
            : {}),
          ...(r.archiveHistory !== undefined ? { archiveHistory: r.archiveHistory } : {}),
          parkingNs: false,
          githubOwner: { name: `owner${marker}`, status: "missing" },
        },
        occurrences: r.occurrences.map((o) =>
          occurrence({
            url: r.canonicalUrl,
            canonicalUrl: r.canonicalUrl,
            file: o.file,
            line: o.line,
            col: o.col,
            linkText: `link ${marker} text`,
            ...(o.execution !== undefined ? { execution: o.execution } : {}),
          }),
        ),
        runsCode: [...new Set(r.occurrences.flatMap((o) => (o.execution ? [o.execution] : [])))].sort(),
        fixes: r.fixes,
      }),
    );
}
