/**
 * Web app configuration: the core config the app passes to every core call,
 * and the limits of the hosted app.
 */

import type { NecroConfig } from "@link-necromancer/core/pure";

export const WEB_CONFIG: NecroConfig = { seance: { enabled: true, driftThreshold: 0.6, maxLinks: 25 } };

export const LIMITS = {
  maxFiles: 300,
  maxFileBytes: 1_048_576,
  maxTotalBytes: 31_457_280,
  maxTargets: 1000,
  maxOccurrences: 5000,
  lockMaxBytes: 2_097_152,
  batchSize: 20,
  perHostPerBatch: 4,
  recallAuto: 25,
  /** Automatic recalls ghosts may take while checks run, so places remain for zombies decided later. */
  recallGhostsWhileChecking: 10,
  planDeadlineMs: 150_000,
  checkDeadlineMs: 120_000,
  fixDeadlineMs: 200_000,
  recallDeadlineMs: 60_000,
  demoRecallMs: 20_000,
  demoPlanMs: 10_000,
  demoFirstFindingMs: 20_000,
  tokenTtlMs: 1_800_000,
  githubReserve: 500,
  textCap: 20_000,
  align: { maxChars: 60_000, timeoutMs: 400, absorbSameWords: 2 },
  rate: { plan: [3, 600_000], check: [160, 600_000], seance: [90, 600_000] },
} as const;
