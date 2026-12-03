/**
 * Request, response and event types shared by the server routes, the browser
 * scan logic and the comparison model. Types only.
 */

import type { FixCandidate } from "@link-necromancer/core/pure";
import type { WireFinding, WireOccurrence, WireSeanceResult } from "./wire";

/**
 * What the screen shows from a `links.lock` entry. Defined here until
 * `lib/compare/unbreakable.ts` owns it; that module should re-export this type.
 */
export interface LockView {
  writtenAt?: string;
  title?: string;
  finalUrl?: string;
  snapshotUrl?: string;
  hasFingerprint: boolean;
}

// ── POST /api/plan ──────────────────────────────────────────────────────────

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
  /** 'unsupported' until unbreakable-links lands. */
  lock: LockStatus;
  limits: PlanLimits;
}

// ── POST /api/check ─────────────────────────────────────────────────────────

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

// ── GET /api/seance (recall) ────────────────────────────────────────────────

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
  /** unbreakable-links only */
  lockEstimate?: number;
  reason?: "archive-unavailable";
}

// ── Errors ──────────────────────────────────────────────────────────────────

export interface ApiErrorBody {
  code: string;
  message: string;
}
