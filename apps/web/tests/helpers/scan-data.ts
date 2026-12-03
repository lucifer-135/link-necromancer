/**
 * Builders for findings, occurrences, plans and recall responses shared by the
 * browser-side tests.
 */

import type { Finding, Occurrence, SeanceEvidence } from "@link-necromancer/core/pure";
import type { PlanResponse, PlanTarget, RecallResponse } from "../../lib/api-types";
import { encodeFinding, findingKey } from "../../lib/wire";

export const URL_A = "https://old-docs.example.com/guide";

export function occurrence(over: Partial<Occurrence> = {}): Occurrence {
  const url = over.url ?? over.canonicalUrl ?? URL_A;
  return {
    url,
    rawUrl: url,
    canonicalUrl: url,
    fragment: undefined,
    file: "README.md",
    line: 14,
    col: 1,
    byteRange: { start: 0, end: url.length },
    nodeRange: { start: 0, end: url.length },
    kind: "inline-link",
    linkText: "the guide",
    linkedAt: new Date("2019-03-12T10:00:00Z"),
    ...over,
  };
}

export function finding(over: Partial<Finding> = {}): Finding {
  return {
    canonicalUrl: URL_A,
    fragment: undefined,
    occurrences: [],
    verdict: "ghost",
    reasonCode: "http-404",
    confidence: 0.98,
    unverified: false,
    evidence: { httpStatus: 404 },
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
    ...over,
  };
}

export function keyOf(f: Pick<Finding, "canonicalUrl" | "fragment">): string {
  return findingKey(f.canonicalUrl, f.fragment);
}

export function seanceEvidence(over: Partial<SeanceEvidence> = {}): SeanceEvidence {
  return {
    snapshotTimestamp: "20190304120000",
    snapshotUrl: `https://web.archive.org/web/20190304120000id_/${URL_A}`,
    drift: 0.7,
    liveText: "Install with the new tool. Run the command below.",
    archiveText: "Install with make. Run the command below.",
    wordDiff: "",
    ...over,
  };
}

export function target(over: Partial<PlanTarget> = {}): PlanTarget {
  return {
    key: findingKey(URL_A, undefined),
    url: URL_A,
    linkedAt: "2019-03-12T10:00:00.000Z",
    hostKey: "example.com",
    tag: "tag",
    ...over,
  };
}

export function plan(over: Partial<PlanResponse> = {}, occurrences: Occurrence[] = [occurrence()]): PlanResponse {
  const targets = over.targets ?? [
    ...new Map(
      occurrences.map((o) => {
        const key = findingKey(o.canonicalUrl, o.fragment);
        return [key, target({ key, url: o.url, linkedAt: o.linkedAt?.toISOString(), hostKey: new URL(o.url).hostname })] as const;
      }),
    ).values(),
  ];
  return {
    scanToken: "token",
    expiresAt: "2026-01-10T09:00:00.000Z",
    repo: { owner: "octocat", repo: "haunted-docs", ref: "main", commitSha: "abc1234def5678" },
    files: [{ path: "README.md", occurrences: occurrences.length }],
    occurrences: occurrences.map((o) => ({ ...o, linkedAt: o.linkedAt?.toISOString() })),
    commits: {},
    targets,
    lock: "unsupported",
    limits: {
      filesOverCap: 0,
      filesTooLarge: 0,
      targetsOverCap: 0,
      occurrencesOverCap: 0,
      filesWithoutBlame: 0,
      treeTruncated: false,
    },
    ...over,
  };
}

export function recallBoth(key: string, evidence: SeanceEvidence | undefined, newest?: { timestamp: string; status: number }): RecallResponse {
  return {
    key,
    want: "both",
    seance: evidence ? { ran: true, evidence } : { ran: false },
    archive: { status: "ok", newest },
  };
}

export function wire(f: Finding) {
  return encodeFinding(f);
}
