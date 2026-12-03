/**
 * Published census output: `out/census.json` and a Markdown snippet with the
 * same numbers (R12.1, R12.3, R12.5).
 *
 * Every string in the output is a fixed string from this file, the census
 * date, the engine version, or the committed input's `method` and
 * `selectedAt`. Numbers are read from `CensusTotals` through fixed key lists.
 */

import { CENSUS_VERSION } from "./index.js";
import { EXECUTION_KINDS, REASON_CODES, type CensusTotals } from "./aggregate.js";
import { isValidDate, parseInput, type CensusInput } from "./input.js";
import { MAX_URLS_PER_REPO, SAMPLING_RULE } from "./sample.js";
import { VERDICT_PRECEDENCE } from "@link-necromancer/core";

export const LIMITS: readonly string[] = Object.freeze([
  "Shallow clones: drift and re-registration are not measured.",
  `At most ${MAX_URLS_PER_REPO} links per repository were checked.`,
  "Unknown means the site blocked or did not answer, and is not counted as dead.",
  "A missing Wayback capture does not prove a page never existed.",
  "One network location and one date were used.",
  "Popular GitHub repositories are not representative of all repositories.",
  "`namespace-available` is unverified.",
]);

export interface PublishMeta {
  /** Census date, `YYYY-MM-DD`. */
  date: string;
  /** Core engine version. */
  engine: string;
  input: CensusInput;
}

const ENGINE_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

function count(n: number, name: string): number {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`total ${name} must be a whole non-negative number`);
  return n;
}

function pickCounts<K extends string>(source: Record<K, number>, keys: readonly K[], name: string): Record<K, number> {
  return Object.fromEntries(keys.map((k) => [k, count(source[k], `${name}.${k}`)])) as Record<K, number>;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([k, v]) => [k, sortKeys(v)]));
  }
  return value;
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]<>()#+!|~]/g, (c) => `\\${c}`);
}

export function publish(totals: CensusTotals, meta: PublishMeta): { json: string; markdown: string } {
  if (!isValidDate(meta.date)) throw new Error("census date must be YYYY-MM-DD");
  if (!ENGINE_RE.test(meta.engine)) throw new Error("engine version has unexpected characters");
  // Re-validate the input with the same rules as repos.json, including the
  // rule that `method` names no repository from the list.
  const input = parseInput(new TextEncoder().encode(JSON.stringify(meta.input)));

  const t = {
    uniqueUrlsSeen: count(totals.uniqueUrlsSeen, "uniqueUrlsSeen"),
    checked: count(totals.checked, "checked"),
    dead: count(totals.dead, "dead"),
    byVerdict: pickCounts(totals.byVerdict, VERDICT_PRECEDENCE, "byVerdict"),
    byReason: pickCounts(totals.byReason, REASON_CODES, "byReason"),
    runsCode: {
      checked: count(totals.runsCode.checked, "runsCode.checked"),
      dead: count(totals.runsCode.dead, "runsCode.dead"),
      byKind: pickCounts(totals.runsCode.byKind, EXECUTION_KINDS, "runsCode.byKind"),
    },
    neverCaptured: count(totals.neverCaptured, "neverCaptured"),
    ownerLookupFailed: count(totals.ownerLookupFailed, "ownerLookupFailed"),
    reposWithDead: count(totals.reposWithDead, "reposWithDead"),
    reposWithVampire: count(totals.reposWithVampire, "reposWithVampire"),
  };
  const sample = {
    method: input.method,
    selectedAt: input.selectedAt,
    repos: input.repos.length,
    scanned: count(totals.scanned, "scanned"),
    failed: count(totals.failed, "failed"),
  };

  const doc = {
    censusVersion: CENSUS_VERSION,
    date: meta.date,
    engineVersion: meta.engine,
    sample,
    methodology: {
      maxUrlsPerRepo: MAX_URLS_PER_REPO,
      sampling: SAMPLING_RULE,
      driftMeasured: false,
      historyChecked: true,
    },
    totals: t,
    limits: [...LIMITS],
  };
  const json = `${JSON.stringify(sortKeys(doc), null, 2)}\n`;

  const rows: Array<[string, number]> = [
    ["Repositories in the sample", sample.repos],
    ["Repositories scanned", sample.scanned],
    ["Repositories that failed to clone or scan", sample.failed],
    ["Unique links seen", t.uniqueUrlsSeen],
    ["Links checked", t.checked],
    ["Dead (vampire, ghost or zombie)", t.dead],
    ["Vampire", t.byVerdict.vampire],
    ["Ghost", t.byVerdict.ghost],
    ["Zombie", t.byVerdict.zombie],
    ["Wanderer", t.byVerdict.wanderer],
    ["Alive", t.byVerdict.alive],
    ["Unknown (blocked or no answer; not counted as dead)", t.byVerdict.unknown],
    ["No record that this page ever existed (no Wayback capture)", t.neverCaptured],
    ["GitHub links whose owner could not be looked up (namespace-available not checked)", t.ownerLookupFailed],
    ["Links that run code, checked", t.runsCode.checked],
    ["Links that run code, dead", t.runsCode.dead],
    ["Repositories with a dead link", t.reposWithDead],
    ["Repositories with a vampire link", t.reposWithVampire],
  ];

  const markdown = [
    `## Link census, ${meta.date}`,
    "",
    `Sample: ${escapeMarkdown(input.method)} Chosen on ${input.selectedAt}. Engine version ${escapeMarkdown(meta.engine)}.`,
    `Links per repository: at most ${MAX_URLS_PER_REPO}, chosen by ${SAMPLING_RULE}. Totals only; no repository, link or domain is named.`,
    "",
    "| Measure | Count |",
    "|---|---:|",
    ...rows.map(([label, n]) => `| ${label} | ${n} |`),
    "",
    "Limits of the method:",
    "",
    ...LIMITS.map((l) => `- ${l}`),
    "",
  ].join("\n");

  return { json, markdown };
}
