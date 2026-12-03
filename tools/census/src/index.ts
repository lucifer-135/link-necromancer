/**
 * Link-health census over a fixed sample of public repositories.
 *
 * The command line is `src/main.ts`; `run.ts` clones and checks, `state.ts`
 * stores per-repository results, `aggregate.ts` and `publish.ts` write the
 * totals-only output.
 */

/** `censusVersion` written into the published `out/census.json`. */
export const CENSUS_VERSION = 1;
