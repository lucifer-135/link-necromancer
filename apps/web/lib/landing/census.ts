/**
 * The census totals on the landing page. Reads `demo/census.json`, a copy of
 * what `census publish` writes (tools/census/src/publish.ts), and gives the
 * few totals the page shows. Missing, unreadable or implausible data gives
 * undefined, and the page leaves the section out: no number is ever made up.
 */

import { readFileSync } from "node:fs";

export interface CensusView {
  /** Census date, YYYY-MM-DD. */
  date: string;
  /** Repositories in the sample, and those scanned. */
  repos: number;
  scanned: number;
  checked: number;
  /** Vampire, ghost or zombie. */
  dead: number;
  vampire: number;
  reposWithDead: number;
}

type Obj = Record<string, unknown>;

const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const isCount = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;

function isDay(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function parseCensus(x: unknown): CensusView | undefined {
  if (!isObj(x) || x.censusVersion !== 1 || !isDay(x.date)) return undefined;
  const { sample, totals } = x;
  if (!isObj(sample) || !isObj(totals) || !isObj(totals.byVerdict)) return undefined;
  const view = {
    date: x.date,
    repos: sample.repos,
    scanned: sample.scanned,
    checked: totals.checked,
    dead: totals.dead,
    vampire: totals.byVerdict.vampire,
    reposWithDead: totals.reposWithDead,
  };
  const { repos, scanned, checked, dead, vampire, reposWithDead } = view;
  if (!isCount(repos) || !isCount(scanned) || !isCount(checked) || !isCount(dead) || !isCount(vampire) || !isCount(reposWithDead))
    return undefined;
  if (scanned === 0 || checked === 0 || scanned > repos || dead > checked || vampire > dead || reposWithDead > scanned) return undefined;
  return { date: view.date, repos, scanned, checked, dead, vampire, reposWithDead };
}

/** The census at `path`, or undefined when there is no such file or it does not hold a real census. */
export function loadCensus(path: string): CensusView | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  try {
    return parseCensus(JSON.parse(text));
  } catch {
    return undefined;
  }
}
