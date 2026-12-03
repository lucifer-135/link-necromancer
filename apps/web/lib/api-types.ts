/**
 * Request, response and event types shared by the server routes, the browser
 * scan logic and the comparison model. Types only.
 */

import type { FixCandidate } from "@link-necromancer/core/pure";
import type { WireFinding, WireOccurrence, WireSeanceResult } from "./wire";

/** What the screen shows from a `links.lock` entry; `lib/compare/unbreakable.ts` re-exports it and maps core entries into it. */
export interface LockView {
  writtenAt?: string;
  title?: string;
  finalUrl?: string;
  snapshotUrl?: string;
  hasFingerprint: boolean;
}

/** Body ≤ 2 KB. */
export interface PlanRequest {
  repoUrl: string;
}

export interface PlanTarget {
  key: string;
  url: string;
  linkedAt?: string;
  hostKey: string;
  tag: string;
  lock?: LockView;
}

export type LockStatus = "absent" | "valid" | "invalid" | "unsupported";

export interface PlanLimits {
  filesOverCap: number;
  filesTooLarge: number;
  targetsOverCap: number;
  occurrencesOverCap: number;
  filesWithoutBlame: number;
  treeTruncated: boolean;
}

export interface PlanResponse {
  scanToken: string;
  expiresAt: string;
  repo: { owner: string; repo: string; ref: string; commitSha: string };
  files: { path: string; occurrences: number }[];
  occurrences: WireOccurrence[];
  /** "file:line" → blamed commit oid, only for lines with a URL. */
  commits: Record<string, string>;
  targets: PlanTarget[];
  /** `links.lock` at the repository root. The plan sends absent, valid or invalid; `unsupported` is kept for results saved before the lock was read. */
  lock: LockStatus;
  limits: PlanLimits;
}

export interface CheckRequestTarget {
  key: string;
  url: string;
  linkedAt?: string;
  tag: string;
}

/** Body ≤ 32 KB, ≤ 20 targets. */
export interface CheckRequest {
  scanToken: string;
  targets: CheckRequestTarget[];
}

export type CheckEvent =
  | { type: "finding"; key: string; finding: WireFinding; checkedAt: string }
  | { type: "fixes"; key: string; fixes: FixCandidate[] }
  | { type: "unchecked"; key: string; reason: "time-limit" }
  | { type: "fix-timeout"; key: string }
  | { type: "done" };

export type RecallWant = "both" | "then";

export interface RecallQuery {
  url: string;
  date: string;
  key: string;
  scan: string;
  tag: string;
  want: RecallWant;
}

export type ThenRecall =
  | { ran: false }
  | { ran: true; snapshotTimestamp: string; snapshotUrl: string; archiveText: string };

export type ArchiveFacts =
  { status: "ok"; newest?: { timestamp: string; status: number } } | { status: "unavailable" };

export interface RecallResponse {
  key: string;
  want: RecallWant;
  /** want=both */
  seance?: WireSeanceResult;
  /** want=then */
  then?: ThenRecall;
  archive: ArchiveFacts;
  /** Share of the text that changed, estimated from the links.lock fingerprint (Requirement 8.2). */
  lockEstimate?: number;
  reason?: "archive-unavailable";
}

export interface ApiErrorBody {
  code: string;
  message: string;
}
