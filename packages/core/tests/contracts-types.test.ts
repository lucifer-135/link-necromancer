/**
 * Shape checks for the additive contract types in src/types.ts and
 * src/runtime.ts. The typed literals below fail to compile if a field is
 * missing or mistyped; the assertions check the values survive a round trip
 * through the types unchanged.
 */

import { describe, it, expect, expectTypeOf } from "vitest";
import type {
  AppliedFix,
  Evidence,
  Finding,
  Occurrence,
  OccurrenceKind,
  PatchSummary,
  SeanceEvidence,
} from "../src/types.js";
import type { CheckOptions, CheckTarget, LockReference, Runtime } from "../src/runtime.js";
import type { ExecutionKind } from "../src/exec/types.js";
import type { LockEntry } from "../src/lock/types.js";
import { Scheduler } from "../src/scheduler/index.js";
import { InMemoryCache } from "../src/cache/index.js";

const occurrence: Occurrence = {
  url: "https://a.org/x%20y",
  rawUrl: "https://a.org/x%20y",
  canonicalUrl: "https://a.org/x%20y",
  fragment: undefined,
  file: "README.md",
  line: 1,
  col: 1,
  byteRange: { start: 0, end: 19 },
  nodeRange: { start: 0, end: 19 },
  kind: "code-command",
  linkText: "",
  linkedAt: undefined,
  execution: "pipe-to-shell",
};

describe("Occurrence additions", () => {
  it("accepts the new kinds and the execution field", () => {
    const kinds: OccurrenceKind[] = ["code-command", "workflow-uses"];
    expect(kinds).toHaveLength(2);
    expect(occurrence.execution).toBe("pipe-to-shell");
    expectTypeOf<Occurrence["execution"]>().toEqualTypeOf<ExecutionKind | undefined>();
  });

  it("keeps percent-encoding in url", () => {
    expect(occurrence.url).toContain("%20");
  });
});

describe("Evidence and SeanceEvidence additions", () => {
  it("carries githubOwner, archiveHistory and reference", () => {
    const evidence: Evidence = {
      httpStatus: 404,
      githubOwner: { name: "gone-owner", status: "missing" },
      archiveHistory: "never-captured",
      reference: {
        source: "links.lock",
        recordedAt: "2025-06-01",
        drift: 0.7,
        titleThen: "Install",
        titleNow: null,
      },
    };
    expect(evidence.githubOwner?.status).toBe("missing");
    expectTypeOf<Evidence["archiveHistory"]>().toEqualTypeOf<"captured" | "never-captured" | undefined>();
  });

  it("carries optional live and archive titles", () => {
    const seance: SeanceEvidence = {
      snapshotTimestamp: "20200101000000",
      snapshotUrl: "https://web.archive.org/web/20200101000000id_/https://a.org/",
      drift: 0.1,
      liveText: "",
      archiveText: "",
      wordDiff: "",
      liveTitle: "Now",
      archiveTitle: null,
    };
    expect(seance.archiveTitle).toBeNull();
    expectTypeOf<SeanceEvidence["liveTitle"]>().toEqualTypeOf<string | null | undefined>();
  });
});

describe("Finding.runsCode and PatchSummary.applied", () => {
  it("are optional and typed", () => {
    const finding: Finding = {
      canonicalUrl: occurrence.canonicalUrl,
      fragment: undefined,
      occurrences: [occurrence],
      verdict: "vampire",
      reasonCode: "namespace-available",
      confidence: 0.6,
      unverified: true,
      evidence: {},
      fixes: [],
      candidates: [],
      reRegistrationSignal: false,
      runsCode: ["pipe-to-shell"],
    };
    const applied: AppliedFix = {
      file: "README.md",
      line: 1,
      oldUrl: "http://a.org/",
      newUrl: "https://a.org/",
      source: "live-redirect",
      confidence: 0.98,
      verdict: "wanderer",
      reasonCode: "https-upgrade",
    };
    const summary: PatchSummary = { patchedFiles: ["README.md"], skippedFixes: 0, applied: [applied] };
    const legacy: PatchSummary = { patchedFiles: [], skippedFixes: 0 };
    expect(finding.runsCode).toEqual(["pipe-to-shell"]);
    expect(summary.applied?.[0]?.newUrl).toBe("https://a.org/");
    expect(legacy.applied).toBeUndefined();
  });
});

describe("Runtime, CheckTarget and CheckOptions", () => {
  it("accept every optional field", async () => {
    const entry: LockEntry = {
      linkedAt: null,
      recordedAt: null,
      finalUrl: null,
      title: null,
      fingerprint: null,
      snapshot: null,
    };
    const lockReference: LockReference = {
      get: (u) => (u === "https://a.org/" ? entry : undefined),
    };
    const seen: Finding[] = [];
    const runtime: Runtime = {
      cache: new InMemoryCache(),
      scheduler: new Scheduler(),
      signal: new AbortController().signal,
      rootDir: "/repo",
      readFile: async (p) => Buffer.from(p),
      onFinding: (f) => seen.push(f),
      maxUrls: 1000,
      lockReference,
    };
    const empty: Runtime = {};
    const target: CheckTarget = { url: "https://a.org/#top", linkedAt: new Date(0) };
    const options: CheckOptions = {
      seance: { enabled: false },
      timeoutMs: 5000,
      ignoreUrls: ["^https://internal\\."],
      concurrency: { global: 4, perHost: 1 },
    };
    expect(runtime.lockReference?.get("https://a.org/")).toBe(entry);
    expect((await runtime.readFile?.("x"))?.toString()).toBe("x");
    expect(Object.keys(empty)).toEqual([]);
    expect(target.url).toContain("#top");
    expect(options.concurrency?.perHost).toBe(1);
  });
});
