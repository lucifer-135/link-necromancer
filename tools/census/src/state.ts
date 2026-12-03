/**
 * Per-repository census results in `.census/results/` (R11.6, R12.2).
 *
 * One file per repository, named by the SHA-256 of its slug, holding the
 * input digest and engine version it was made with. A result counts as done
 * only for the same digest and engine, so a changed input or engine rescans.
 * Files are written to a temporary name and renamed, so a run stopped at any
 * moment leaves either the old file or the new one, never half of one.
 *
 * These files name repositories and URLs. They stay in the git-ignored
 * `.census/` folder and are never published.
 */

import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { REASON_CODE_VERDICT, VERDICT_PRECEDENCE } from "@link-necromancer/core";
import { EXECUTION_KINDS, OWNER_LOOKUP_REASONS, type RepoResult } from "./aggregate.js";
import { isValidSlug } from "./input.js";

export type { RepoResult } from "./aggregate.js";

const DIGEST_RE = /^[0-9a-f]{64}$/;
const ENGINE_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;
const RESULT_FILE_RE = /^[0-9a-f]{64}\.json$/;
const MAX_RESULT_BYTES = 8 * 1024 * 1024;

interface StoredResult {
  digest: string;
  engine: string;
  result: RepoResult;
}

function slugKey(slug: string): string {
  return createHash("sha256").update(slug, "utf8").digest("hex");
}

function resultsDir(dir: string): string {
  return join(dir, "results");
}

/** Where the result for `slug` is stored. */
export function resultPath(dir: string, slug: string): string {
  return join(resultsDir(dir), `${slugKey(slug)}.json`);
}

function isCount(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const VERDICTS = new Set<string>(VERDICT_PRECEDENCE);
const REASONS = new Set<string>(Object.keys(REASON_CODE_VERDICT));
const KINDS = new Set<string>(EXECUTION_KINDS);

function isFinding(v: unknown): boolean {
  if (!isRecord(v)) return false;
  const history = v["archiveHistory"];
  const ownerLookup = v["ownerLookupFailed"];
  return (
    typeof v["verdict"] === "string" &&
    VERDICTS.has(v["verdict"]) &&
    typeof v["reasonCode"] === "string" &&
    REASONS.has(v["reasonCode"]) &&
    Array.isArray(v["runsCode"]) &&
    v["runsCode"].every((k) => typeof k === "string" && KINDS.has(k)) &&
    (history === undefined || history === "captured" || history === "never-captured") &&
    (ownerLookup === undefined || (ownerLookup === true && OWNER_LOOKUP_REASONS.has(v["reasonCode"]))) &&
    typeof v["canonicalUrl"] === "string"
  );
}

/** True when `v` has the shape of a `RepoResult`. */
export function isRepoResult(v: unknown): v is RepoResult {
  if (!isRecord(v)) return false;
  const status = v["status"];
  const failure = v["failure"];
  if (typeof v["slug"] !== "string" || !isValidSlug(v["slug"])) return false;
  if (status !== "ok" && status !== "failed") return false;
  if (failure !== undefined && failure !== "clone" && failure !== "timeout" && failure !== "scan") return false;
  if (!isCount(v["uniqueUrls"]) || !isCount(v["checked"])) return false;
  const findings = v["findings"];
  return Array.isArray(findings) && findings.every(isFinding);
}

function readStored(path: string): StoredResult | undefined {
  let doc: unknown;
  try {
    const bytes = readFileSync(path);
    if (bytes.byteLength > MAX_RESULT_BYTES) return undefined;
    doc = JSON.parse(bytes.toString("utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(doc)) return undefined;
  const { digest, engine, result } = doc;
  if (typeof digest !== "string" || typeof engine !== "string" || !isRepoResult(result)) return undefined;
  return { digest, engine, result };
}

/** Every well-formed stored result for this digest and engine, filed under its own slug. */
function storedResults(dir: string, digest: string, engine: string): Map<string, RepoResult> {
  const out = new Map<string, RepoResult>();
  let names: string[];
  try {
    names = readdirSync(resultsDir(dir));
  } catch {
    return out;
  }
  for (const name of names) {
    if (!RESULT_FILE_RE.test(name)) continue;
    const stored = readStored(join(resultsDir(dir), name));
    if (!stored || stored.digest !== digest || stored.engine !== engine) continue;
    if (`${slugKey(stored.result.slug)}.json` !== name) continue;
    out.set(stored.result.slug, stored.result);
  }
  return out;
}

/** Slugs whose result is stored for this input digest and engine version. */
export function loadDone(dir: string, digest: string, engine: string): Set<string> {
  return new Set(storedResults(dir, digest, engine).keys());
}

/** Stored results for `slugs`, in that order; slugs without a result are left out. */
export function loadResults(dir: string, digest: string, engine: string, slugs: readonly string[]): RepoResult[] {
  const stored = storedResults(dir, digest, engine);
  const out: RepoResult[] = [];
  for (const slug of slugs) {
    const r = stored.get(slug);
    if (r) out.push(r);
  }
  return out;
}

/** Writes the result atomically: a temporary file in the same folder, then a rename. */
export async function saveResult(dir: string, digest: string, engine: string, r: RepoResult): Promise<void> {
  if (!DIGEST_RE.test(digest)) throw new Error("input digest must be 64 hex characters");
  if (!ENGINE_RE.test(engine)) throw new Error("engine version has unexpected characters");
  if (!isRepoResult(r)) throw new Error("result is not well formed");
  const target = resultPath(dir, r.slug);
  const tmp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
  await mkdir(resultsDir(dir), { recursive: true });
  const stored: StoredResult = { digest, engine, result: r };
  try {
    await writeFile(tmp, `${JSON.stringify(stored)}\n`, "utf8");
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/** Removes temporary files left by a run that was killed while writing. */
export async function removeTemporaryFiles(dir: string): Promise<void> {
  let names: string[];
  try {
    names = readdirSync(resultsDir(dir));
  } catch {
    return;
  }
  await Promise.all(
    names.filter((n) => n.endsWith(".tmp")).map((n) => rm(join(resultsDir(dir), n), { force: true })),
  );
}
