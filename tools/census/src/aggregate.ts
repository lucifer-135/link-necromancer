/**
 * Totals over per-repository census results (R12.1, R12.4).
 *
 * `CensusTotals` holds numbers only, keyed by fixed names, so nothing taken
 * from a repository or URL can reach the published file. Error messages give
 * the result index, never the slug or URL.
 */

import {
  REASON_CODE_VERDICT,
  VERDICT_PRECEDENCE,
  type ExecutionKind,
  type ReasonCode,
  type Verdict,
} from "@link-necromancer/core";

/**
 * One repository's stored result in `.census/results/<sha256(slug)>.json`.
 * Never published. Shape from the design's `state.ts`.
 */
export interface RepoResult {
  slug: string;
  status: "ok" | "failed";
  failure?: "clone" | "timeout" | "scan";
  uniqueUrls: number;
  checked: number;
  findings: Array<{
    verdict: Verdict;
    reasonCode: ReasonCode;
    runsCode: ExecutionKind[];
    archiveHistory?: "captured" | "never-captured";
    /**
     * Set on a GitHub link that answered 404 or 410 when the GitHub owner
     * lookup failed (rate limit, 5xx, network): `namespace-available` was
     * not decided for it.
     */
    ownerLookupFailed?: true;
    canonicalUrl: string;
  }>;
}

export interface CensusTotals {
  scanned: number;
  failed: number;
  uniqueUrlsSeen: number;
  checked: number;
  /** vampire + ghost + zombie. `unknown` is never dead. */
  dead: number;
  byVerdict: Record<Verdict, number>;
  byReason: Record<ReasonCode, number>;
  runsCode: { checked: number; dead: number; byKind: Record<ExecutionKind, number> };
  neverCaptured: number;
  /** GitHub links whose owner lookup failed, so `namespace-available` was not decided. */
  ownerLookupFailed: number;
  reposWithDead: number;
  reposWithVampire: number;
}

const KIND_SET: Record<ExecutionKind, true> = {
  "pipe-to-shell": true,
  "git-clone": true,
  "package-install": true,
  "script-src": true,
  "workflow-uses": true,
};

/** Every `ExecutionKind`; the record above makes the compiler check the list is complete. */
export const EXECUTION_KINDS: readonly ExecutionKind[] = Object.freeze(Object.keys(KIND_SET) as ExecutionKind[]);

export const DEAD_VERDICTS: readonly Verdict[] = Object.freeze(["vampire", "ghost", "zombie"] as const);

export const REASON_CODES: readonly ReasonCode[] = Object.freeze(Object.keys(REASON_CODE_VERDICT) as ReasonCode[]);

const VERDICT_SET = new Set<string>(VERDICT_PRECEDENCE);
const REASON_SET = new Set<string>(REASON_CODES);
const KIND_NAMES = new Set<string>(EXECUTION_KINDS);
/** The only reasons a failed owner lookup can leave in place of `namespace-available`. */
export const OWNER_LOOKUP_REASONS: ReadonlySet<string> = new Set<ReasonCode>(["http-404", "http-410"]);

function zeroes<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
}

function isCount(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

export function emptyTotals(): CensusTotals {
  return {
    scanned: 0,
    failed: 0,
    uniqueUrlsSeen: 0,
    checked: 0,
    dead: 0,
    byVerdict: zeroes(VERDICT_PRECEDENCE),
    byReason: zeroes(REASON_CODES),
    runsCode: { checked: 0, dead: 0, byKind: zeroes(EXECUTION_KINDS) },
    neverCaptured: 0,
    ownerLookupFailed: 0,
    reposWithDead: 0,
    reposWithVampire: 0,
  };
}

export function aggregate(results: readonly RepoResult[]): CensusTotals {
  const totals = emptyTotals();
  const seen = new Set<string>();

  results.forEach((result, i) => {
    const where = `result ${i}`;
    const key = result.slug.toLowerCase();
    if (seen.has(key)) throw new Error(`${where}: repository appears twice`);
    seen.add(key);

    if (result.status === "failed") {
      totals.failed++;
      return;
    }
    if (result.status !== "ok") throw new Error(`${where}: unknown status`);
    if (!isCount(result.uniqueUrls) || !isCount(result.checked)) {
      throw new Error(`${where}: counts must be whole non-negative numbers`);
    }

    totals.scanned++;
    totals.uniqueUrlsSeen += result.uniqueUrls;
    totals.checked += result.checked;
    let hasDead = false;
    let hasVampire = false;

    result.findings.forEach((f, j) => {
      const at = `${where}, finding ${j}`;
      if (!VERDICT_SET.has(f.verdict)) throw new Error(`${at}: unknown verdict`);
      if (!REASON_SET.has(f.reasonCode)) throw new Error(`${at}: unknown reason code`);
      if (!Array.isArray(f.runsCode) || !f.runsCode.every((k) => KIND_NAMES.has(k))) {
        throw new Error(`${at}: unknown code-run kind`);
      }
      const dead = DEAD_VERDICTS.includes(f.verdict);
      totals.byVerdict[f.verdict]++;
      totals.byReason[f.reasonCode]++;
      if (dead) {
        totals.dead++;
        hasDead = true;
      }
      if (f.verdict === "vampire") hasVampire = true;
      if (f.archiveHistory === "never-captured") totals.neverCaptured++;
      if (f.ownerLookupFailed !== undefined) {
        if (f.ownerLookupFailed !== true || !OWNER_LOOKUP_REASONS.has(f.reasonCode)) {
          throw new Error(`${at}: owner lookup mark on a link that was not a 404 or 410`);
        }
        totals.ownerLookupFailed++;
      }
      const kinds = new Set(f.runsCode);
      if (kinds.size > 0) {
        totals.runsCode.checked++;
        if (dead) totals.runsCode.dead++;
        for (const kind of kinds) totals.runsCode.byKind[kind]++;
      }
    });

    if (hasDead) totals.reposWithDead++;
    if (hasVampire) totals.reposWithVampire++;
  });

  return totals;
}
