/**
 * POST /api/plan: finds every link in a public GitHub repository at its
 * default branch's commit, with the date and commit that added each line,
 * and signs a scan token plus one tag per target.
 *
 * The submitted string is never fetched: only the parsed owner and repo reach
 * GitHub. The repository's own necromancer.config.json is never read (v1).
 */

import { randomBytes } from "node:crypto";
import { extractUrls, icannRegistrableDomain } from "@link-necromancer/core";
import { type LockFile, type Occurrence } from "@link-necromancer/core/pure";
import type { LockStatus, PlanLimits, PlanResponse, PlanTarget } from "../api-types";
import { lockViewFrom } from "../compare/unbreakable";
import { LIMITS, WEB_CONFIG } from "../config";
import { HttpError, jsonResponse, toErrorResponse } from "../http/errors";
import { guardRequest } from "../http/guard";
import type { ApiBudget } from "../ports/api-fetch";
import type { BlameRef, PrefetchedBlame } from "../ports/blame";
import { githubBudget, type GitHubPlanApi, type PlanTreeEntry } from "../ports/github-plan";
import { RawReadError, type RawRef } from "../ports/raw";
import type { RateLimiter } from "../rate-limit";
import { parseRepoUrl } from "../repo-url";
import { signToken, tagTarget } from "../scan-token";
import type { ServerConfig } from "../server-config";
import { findingKey, type WireOccurrence } from "../wire";
import { LOCK_PATH, readLockAt } from "./lock-cache";

export const PLAN_MAX_BODY_BYTES = 2 * 1024;
/** Raw reads in flight at once. */
export const READ_CONCURRENCY = 8;
/** A budget reading older than this is refreshed with GET /rate_limit. */
export const BUDGET_MAX_AGE_MS = 60_000;

export interface PlanDeps {
  config: ServerConfig;
  limiter: RateLimiter;
  /** The GitHub budget recorded by the api.github.com fetch. */
  budget: ApiBudget;
  github: GitHubPlanApi;
  /** Reads one file at the pinned commit (lib/ports/raw.ts in production). */
  readFile(ref: RawRef, path: string, maxBytes: number, signal: AbortSignal): Promise<Buffer>;
  /** Batched GraphQL blame (lib/ports/blame.ts in production). */
  blame(ref: BlameRef, paths: string[], signal: AbortSignal): Promise<PrefetchedBlame>;
  now?: () => number;
  /** Scan id for the token; random by default. */
  newScanId?: () => string;
  deadlineMs?: number;
  /** Defaults to the request URL's origin. */
  appOrigin?: string;
}

// ── File selection ──────────────────────────────────────────────────────────

const TEXT_EXTENSIONS: Readonly<Record<string, number>> = {
  ".md": 1,
  ".mdx": 1,
  ".markdown": 1,
  ".html": 2,
  ".htm": 2,
  ".txt": 4,
  ".rst": 4,
  ".adoc": 4,
};
const README_GROUP = 0;
const PACKAGE_JSON_GROUP = 3;
const SYMLINK_MODE = "120000";

function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

/** Group in the scan order (0 README, 1 Markdown, 2 HTML, 3 package.json, 4 other text), or undefined. */
function groupOf(path: string): number | undefined {
  if (path.split("/").includes("node_modules")) return undefined;
  const name = basename(path);
  if (name === "package.json") return PACKAGE_JSON_GROUP;
  const group = TEXT_EXTENSIONS[extension(name)];
  if (group === undefined) return undefined;
  return /^readme\./i.test(name) ? README_GROUP : group;
}

export function isScannablePath(path: string): boolean {
  return groupOf(path) !== undefined;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface FileSelection {
  files: PlanTreeEntry[];
  /** Blobs over 1 MB. */
  filesTooLarge: number;
  /** Qualifying files left out by the 300-file or 30 MB cap. */
  filesOverCap: number;
}

/** Scannable blobs (no symlinks, submodules or node_modules), at most 1 MB each, in scan order, capped. */
export function selectFiles(entries: readonly PlanTreeEntry[]): FileSelection {
  let filesTooLarge = 0;
  const qualifying: { entry: PlanTreeEntry; group: number }[] = [];
  for (const entry of entries) {
    if (entry.type !== "blob" || entry.mode === SYMLINK_MODE) continue;
    const group = groupOf(entry.path);
    if (group === undefined) continue;
    if (entry.size !== undefined && entry.size > LIMITS.maxFileBytes) {
      filesTooLarge++;
      continue;
    }
    qualifying.push({ entry, group });
  }
  qualifying.sort((a, b) => a.group - b.group || compareCodeUnits(a.entry.path, b.entry.path));

  const files: PlanTreeEntry[] = [];
  let total = 0;
  for (const { entry } of qualifying) {
    if (files.length >= LIMITS.maxFiles) break;
    const size = entry.size ?? 0;
    if (total + size > LIMITS.maxTotalBytes) break;
    total += size;
    files.push(entry);
  }
  return { files, filesTooLarge, filesOverCap: qualifying.length - files.length };
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function planTimeout(): HttpError {
  return new HttpError(
    504,
    "plan-timeout",
    "Reading the repository took longer than 150 s. Try again, or try a smaller repository.",
  );
}

/** Runs `fn` on every item with at most `limit` in flight; results keep input order. */
async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Rejects with `onAbort()` as soon as `signal` aborts. */
function raced<T>(work: Promise<T>, signal: AbortSignal, onAbort: () => Error): Promise<T> {
  if (signal.aborted) return Promise.reject(onAbort());
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => reject(onAbort());
    signal.addEventListener("abort", abort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener("abort", abort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(e);
      },
    );
  });
}

function repoUrlOf(body: unknown): string {
  if (typeof body === "object" && body !== null && typeof (body as { repoUrl?: unknown }).repoUrl === "string") {
    return (body as { repoUrl: string }).repoUrl;
  }
  // parseRepoUrl("") throws the standard 400 invalid-repo-url.
  return "";
}

function hostKeyOf(url: string): string {
  try {
    const host = new URL(url).hostname;
    return icannRegistrableDomain(host);
  } catch {
    return "";
  }
}

const URL_HINT = /https?:/i;

/** ISO string of a valid date; undefined for a missing or invalid one. */
function isoOf(d: Date | undefined): string | undefined {
  return d !== undefined && Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
}

// ── links.lock ──────────────────────────────────────────────────────────────

export { LOCK_PATH };

type LockRead = { status: Exclude<LockStatus, "unsupported">; lock?: LockFile };

/**
 * Reads and validates `links.lock` at the pinned commit. The file comes from
 * the scanned repository, so any problem (size, read failure, a symlink,
 * anything the core validator refuses) gives `invalid` and nothing from it
 * is used. The lock is parsed as data only; it never reaches the checks.
 */
async function readLock(
  deps: PlanDeps,
  ref: RawRef,
  entries: readonly PlanTreeEntry[],
  now: number,
  signal: AbortSignal,
): Promise<LockRead> {
  const entry = entries.find((e) => e.path === LOCK_PATH);
  if (entry === undefined) return { status: "absent" };
  if (entry.type !== "blob" || entry.mode === SYMLINK_MODE) return { status: "invalid" };
  if (entry.size !== undefined && entry.size > LIMITS.lockMaxBytes) return { status: "invalid" };
  const lock = await readLockAt(deps.readFile, ref, now, signal);
  return lock === null ? { status: "invalid" } : { status: "valid", lock };
}

// ── Planning ────────────────────────────────────────────────────────────────

interface ReadFile {
  path: string;
  bytes: Buffer;
}

async function buildPlan(
  deps: PlanDeps,
  config: Extract<ServerConfig, { ok: true }>,
  repoUrl: string,
  signal: AbortSignal,
): Promise<PlanResponse> {
  const now = deps.now ?? Date.now;
  const { owner, repo } = parseRepoUrl(repoUrl);

  if (deps.budget.isStale(BUDGET_MAX_AGE_MS)) {
    try {
      await deps.github.refreshRateLimit(signal);
    } catch {
      // A failed refresh leaves the last reading; the calls below fail on their own if GitHub is down.
    }
  }
  if (deps.budget.isBelowReserve()) throw githubBudget(deps.budget.retryAfterS());

  const { defaultBranch } = await deps.github.getRepo(owner, repo, signal);
  const sha = await deps.github.getBranchSha(owner, repo, defaultBranch, signal);
  const tree = await deps.github.getTree(owner, repo, sha, signal);
  const ref: RawRef = { owner, repo, sha };

  const selection = selectFiles(tree.entries);
  let filesTooLarge = selection.filesTooLarge;
  const reads = await mapLimited(selection.files, READ_CONCURRENCY, async (entry): Promise<ReadFile | undefined> => {
    if (signal.aborted) return undefined;
    try {
      return { path: entry.path, bytes: await deps.readFile(ref, entry.path, LIMITS.maxFileBytes, signal) };
    } catch (err) {
      if (err instanceof RawReadError && err.code === "too-large") filesTooLarge++;
      return undefined;
    }
  });
  if (signal.aborted) throw planTimeout();
  const files = reads.filter((r): r is ReadFile => r !== undefined);

  const lockRead = await readLock(deps, ref, tree.entries, now(), signal);
  if (signal.aborted) throw planTimeout();

  const needBlame = files.filter((f) => URL_HINT.test(f.bytes.toString("latin1"))).map((f) => f.path);
  const blame = await deps.blame(ref, needBlame, signal);

  const extracted: { path: string; occurrences: Occurrence[] }[] = [];
  for (const file of files) {
    if (signal.aborted) throw planTimeout();
    try {
      extracted.push({ path: file.path, occurrences: await extractUrls(file.bytes, file.path, blame, WEB_CONFIG) });
    } catch {
      // A file core cannot parse is skipped.
    }
  }

  // Targets: the first 1,000 finding keys in file order.
  const all = extracted.flatMap((f) => f.occurrences);
  const keyOf = (o: Occurrence): string => findingKey(o.canonicalUrl, o.fragment);
  const keys: string[] = [];
  const kept = new Set<string>();
  const seen = new Set<string>();
  for (const o of all) {
    const k = keyOf(o);
    if (seen.has(k)) continue;
    seen.add(k);
    if (keys.length < LIMITS.maxTargets) {
      keys.push(k);
      kept.add(k);
    }
  }
  const targetsOverCap = seen.size - keys.length;

  // Occurrences: every target keeps its first one, then the rest in file order up to 5,000.
  const candidates = all.filter((o) => kept.has(keyOf(o)));
  const keepIndex = new Set<number>();
  const firstSeen = new Set<string>();
  candidates.forEach((o, i) => {
    const k = keyOf(o);
    if (!firstSeen.has(k)) {
      firstSeen.add(k);
      keepIndex.add(i);
    }
  });
  for (let i = 0; i < candidates.length && keepIndex.size < LIMITS.maxOccurrences; i++) keepIndex.add(i);
  const occurrences = candidates.filter((_, i) => keepIndex.has(i));
  const occurrencesOverCap = candidates.length - occurrences.length;

  const perFile = new Map<string, number>();
  for (const o of occurrences) perFile.set(o.file, (perFile.get(o.file) ?? 0) + 1);

  const commits: Record<string, string> = {};
  for (const o of occurrences) {
    const oid = blame.commitFor(o.file, o.line);
    if (oid !== undefined) commits[`${o.file}:${o.line}`] = oid;
  }

  const sid = (deps.newScanId ?? (() => randomBytes(16).toString("base64url")))();
  const exp = now() + LIMITS.tokenTtlMs;
  const scanToken = signToken({ v: 1, sid, o: owner, r: repo, sha, exp }, config.keys.token);

  const firstByKey = new Map<string, Occurrence>();
  const earliest = new Map<string, number>();
  for (const o of occurrences) {
    const k = keyOf(o);
    if (!firstByKey.has(k)) firstByKey.set(k, o);
    const t = o.linkedAt?.getTime();
    if (t !== undefined && Number.isFinite(t) && t < (earliest.get(k) ?? Infinity)) earliest.set(k, t);
  }
  const targets: PlanTarget[] = keys.map((key) => {
    const first = firstByKey.get(key);
    const url = first?.url ?? key;
    const t = earliest.get(key);
    const linkedAt = t === undefined ? undefined : new Date(t).toISOString();
    const target: PlanTarget = { key, url, hostKey: hostKeyOf(url), tag: tagTarget(sid, key, url, linkedAt, config.keys.tag) };
    if (linkedAt !== undefined) target.linkedAt = linkedAt;
    // The lock adds facts to show and nothing else: URL, linkedAt and tag
    // above are the same with or without it, so it cannot steer a check.
    const view = first === undefined ? undefined : lockViewFrom(lockRead.lock?.links.get(first.canonicalUrl));
    if (view !== undefined) {
      // The lock's written date stands in for "Linked" only when blame has none.
      if (linkedAt !== undefined) delete view.writtenAt;
      target.lock = view;
    }
    return target;
  });

  const limits: PlanLimits = {
    filesOverCap: selection.filesOverCap,
    filesTooLarge,
    targetsOverCap,
    occurrencesOverCap,
    filesWithoutBlame: blame.failedFiles.size,
    treeTruncated: tree.truncated,
  };

  return {
    scanToken,
    expiresAt: new Date(exp).toISOString(),
    repo: { owner, repo, ref: defaultBranch, commitSha: sha },
    files: extracted.map((f) => ({ path: f.path, occurrences: perFile.get(f.path) ?? 0 })),
    occurrences: occurrences.map((o): WireOccurrence => ({ ...o, linkedAt: isoOf(o.linkedAt) })),
    commits,
    targets,
    lock: lockRead.status,
    limits,
  };
}

export function createPlanHandler(deps: PlanDeps): (req: Request) => Promise<Response> {
  return async (req) => {
    const guarded = await guardRequest(req, {
      methods: ["POST"],
      maxBodyBytes: PLAN_MAX_BODY_BYTES,
      serverConfig: deps.config,
      limiter: deps.limiter,
      ...(deps.appOrigin !== undefined ? { appOrigin: deps.appOrigin } : {}),
    });
    if (!guarded.ok) return guarded.response;

    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), deps.deadlineMs ?? LIMITS.planDeadlineMs);
    const signal = AbortSignal.any([deadline.signal, req.signal]);
    try {
      const plan = await raced(buildPlan(deps, guarded.config, repoUrlOf(guarded.body), signal), signal, planTimeout);
      return jsonResponse(plan);
    } catch (err) {
      if (signal.aborted) return toErrorResponse(planTimeout());
      return toErrorResponse(err);
    } finally {
      clearTimeout(timer);
    }
  };
}
