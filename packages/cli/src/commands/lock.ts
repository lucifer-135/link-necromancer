/**
 * `necro lock`: keep `links.lock`, the committed record of every external
 * link (unbreakable-links R1, R2, R4, R6).
 *
 * Flow: read and validate the lock (a bad file stops here, before any
 * request) → select files → extract URLs, grouped by canonical URL, leaving
 * out Statically_Skipped URLs → then one of:
 *
 * - `--check`: compare lock and Selection offline; exit 1 on any problem.
 * - default: observe URLs that have no entry or a null fingerprint or
 *   snapshot, merge fill-only, and write the file when its bytes change. A
 *   page is recorded only when the check (with the link date and, unless
 *   --no-archive, the séance) verifies it as the page the author linked;
 *   otherwise the entry keeps null page fields and stderr says why.
 * - `--update [url]`: re-observe and replace; exit 1 when one fails.
 *   Naming a URL accepts a page whose only problem is content drift.
 *
 * Page and Wayback requests go through core `observePage`, so the SSRF
 * guard and the scheduler apply. Titles and URLs from the lock or from
 * pages are untrusted and pass through sanitizeTerminal when printed.
 */

import {
  checkLock,
  extractUrlsWithSkipped,
  isNeverChecked,
  lockKeyProblem,
  mergeLock,
  normalizeUrl,
  observePage,
  serializeLock,
  updateLock,
  type BlameProvider,
  type LockEntry,
  type LockFile,
  type LockObservation,
  type LockProblem,
} from "@link-necromancer/core";
import { nullBlameProvider, readContained, type SurfaceConfig } from "@link-necromancer/core/node";
import type { Command } from "../args.js";
import { CliError } from "../errors.js";
import type { ExitCode } from "../main.js";
import { writeReport } from "../output.js";
import { sanitizeTerminal } from "../pretty.js";
import { writableTarget } from "./baseline.js";
import { LOCK_FILE, loadLock, selectCandidates, type CommandContext } from "./prepare.js";

type LockCommand = Extract<Command, { name: "lock" }>;

interface SelectedUrl {
  occurrences: Array<{ file: string; line: number }>;
  linkedAt: Date | null;
}

/** Canonical URLs in the Selection that can be lock keys, in code-unit order. */
async function collectSelection(
  ctx: CommandContext,
  files: readonly string[],
  config: SurfaceConfig,
  blame: BlameProvider,
): Promise<Map<string, SelectedUrl>> {
  const out = new Map<string, SelectedUrl>();
  const refused = new Set<string>();
  for (const file of files) {
    const read = await readContained(ctx.root, file);
    if (read.status !== "ok") continue;
    let occurrences;
    try {
      ({ occurrences } = await extractUrlsWithSkipped(read.content, file, blame, config));
    } catch {
      ctx.warn(`necro: skipped ${JSON.stringify(file)}: it could not be parsed`);
      continue;
    }
    for (const o of occurrences) {
      const key = o.canonicalUrl;
      // Never-checked URLs are recorded as unknown/skipped without network
      // access, so they never get a lock entry (R1.1).
      if (isNeverChecked(key)) continue;
      const problem = lockKeyProblem(key);
      if (problem !== undefined) {
        if (!refused.has(key)) ctx.warn(`necro: not recorded in ${LOCK_FILE} (${problem}): ${key}`);
        refused.add(key);
        continue;
      }
      const entry = out.get(key) ?? { occurrences: [], linkedAt: null };
      entry.occurrences.push({ file: o.file, line: o.line });
      const d = o.linkedAt;
      if (d !== undefined && Number.isFinite(d.getTime()) && (entry.linkedAt === null || d < entry.linkedAt)) {
        entry.linkedAt = d;
      }
      out.set(key, entry);
    }
  }
  return out;
}

function describeProblem(p: LockProblem): string {
  switch (p.kind) {
    case "missing": {
      const where = p.occurrences.map((o) => `${o.file}:${o.line}`).join(", ");
      return `missing: ${p.canonicalUrl}${where ? ` (${where})` : ""}`;
    }
    case "unused":
      return `unused: ${p.canonicalUrl}`;
    case "not-canonical":
      return `${LOCK_FILE} is not in canonical form; run "necro lock" to rewrite it`;
  }
}

function emptyLock(): LockFile {
  return { lockfileVersion: 1, links: new Map() };
}

function lockedLinkedAt(entry: LockEntry | undefined): Date | null {
  if (entry?.linkedAt == null) return null;
  const d = new Date(entry.linkedAt);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Observation of a URL without any request: only the blame date can fill the entry. */
function offline(canonicalUrl: string, linkedAt: Date | null): LockObservation {
  return { canonicalUrl, linkedAt, ok: false, finalUrl: null, title: null, fingerprint: null, snapshot: "not-queried" };
}

async function observeAll(
  ctx: CommandContext,
  targets: ReadonlyArray<{ canonicalUrl: string; linkedAt: Date | null; archive: boolean }>,
  acceptContentDrift = false,
): Promise<LockObservation[]> {
  return Promise.all(
    targets.map((t) =>
      observePage(
        { canonicalUrl: t.canonicalUrl, linkedAt: t.linkedAt },
        ctx.ports,
        { cache: ctx.cache, scheduler: ctx.scheduler },
        {
          archive: t.archive,
          timeoutMs: ctx.config.timeoutMs,
          seance: ctx.config.seance,
          acceptContentDrift,
        },
      ),
    ),
  );
}

/**
 * Stderr line for a page that answered but was not verified as the page the
 * author linked. Only content drift can be accepted with `--update <url>`.
 */
function notVerifiedMessage(obs: LockObservation): string {
  const url = sanitizeTerminal(obs.canonicalUrl);
  const why = `${obs.verdict ?? "unknown"}/${obs.reasonCode ?? "skipped"}`;
  const next =
    obs.reasonCode === "content-drift"
      ? `after a person has looked at the page, necro lock --update ${url} records the page as it is now`
      : "necro lock --update does not record a page with this verdict";
  return `necro: not recorded in ${LOCK_FILE}: ${url} is ${why}; ${next}.`;
}

/** Writes the lock when its bytes change; returns whether it wrote. */
async function save(ctx: CommandContext, lock: LockFile, previous: Buffer | null): Promise<boolean> {
  const text = serializeLock(lock);
  if (previous !== null && Buffer.from(text, "utf8").equals(previous)) return false;
  const file = await writableTarget(ctx.root, LOCK_FILE);
  await writeReport(text, { file, stdout: ctx.deps.stdout });
  return true;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export async function lockCommand(cmd: LockCommand, ctx: CommandContext): Promise<ExitCode> {
  const { lock, bytes } = await loadLock(ctx);
  const files = await selectCandidates(ctx, cmd.paths, ctx.config);
  // --check is offline: blame runs git only, but the dates are not needed.
  const blame = cmd.check ? nullBlameProvider : ctx.ports.blame;
  const selection = await collectSelection(ctx, files, ctx.config, blame);

  if (cmd.check) {
    const inSelection = new Map([...selection].map(([url, s]) => [url, s.occurrences]));
    const problems = checkLock(lock, bytes, inSelection, { reportUnused: cmd.paths.length === 0 });
    if (problems.length === 0) {
      await writeReport(`${LOCK_FILE} is complete: ${plural(lock?.links.size ?? 0, "entry", "entries")}.\n`, {
        stdout: ctx.deps.stdout,
      });
      return 0;
    }
    const lines = problems.map((p) => sanitizeTerminal(describeProblem(p)));
    if (lock === null) lines.unshift(`${LOCK_FILE} does not exist; run "necro lock" to create it.`);
    await writeReport(`${lines.join("\n")}\n`, { stdout: ctx.deps.stdout });
    return 1;
  }

  const base = lock ?? emptyLock();
  const today = ctx.now().toISOString().slice(0, 10);

  if (cmd.update) {
    let keys: string[];
    if (cmd.updateUrl !== undefined) {
      let key: string;
      try {
        key = normalizeUrl(cmd.updateUrl);
      } catch {
        throw new CliError(`--update: not a valid URL: ${cmd.updateUrl}`);
      }
      if (!base.links.has(key) && !selection.has(key)) {
        throw new CliError(`--update: ${key} is neither in ${LOCK_FILE} nor in the selected files`);
      }
      keys = [key];
    } else {
      keys = [...selection.keys()];
    }
    const observed = await observeAll(
      ctx,
      keys.map((k) => ({
        canonicalUrl: k,
        linkedAt: selection.get(k)?.linkedAt ?? lockedLinkedAt(base.links.get(k)),
        archive: cmd.archive,
      })),
      // Naming one URL is the explicit acceptance of its page as it is now.
      cmd.updateUrl !== undefined,
    );
    const { lock: updated, failed } = updateLock(base, observed, today);
    const wrote = await save(ctx, updated, bytes);
    const failedSet = new Set(failed);
    const reported = new Set<string>();
    for (const obs of observed) {
      if (obs.notVerified === true && failedSet.has(obs.canonicalUrl) && !reported.has(obs.canonicalUrl)) {
        ctx.warn(`${notVerifiedMessage(obs)} Kept its previous values.`);
        reported.add(obs.canonicalUrl);
      }
    }
    for (const url of failed) {
      if (reported.has(url)) continue;
      ctx.warn(`necro: could not re-observe ${sanitizeTerminal(url)} (no 200 page with HTML or text, or no decision); kept its previous values`);
    }
    ctx.warn(
      `necro: ${wrote ? "updated" : "no change to"} ${LOCK_FILE}: ${plural(keys.length - failed.length, "entry", "entries")} re-observed${failed.length > 0 ? `, ${failed.length} failed` : ""}.`,
    );
    return failed.length > 0 ? 1 : 0;
  }

  const targets: Array<{ canonicalUrl: string; linkedAt: Date | null; archive: boolean }> = [];
  const offlineObs: LockObservation[] = [];
  const pageNeeded = new Set<string>();
  for (const [url, s] of selection) {
    const entry = base.links.get(url);
    const needsPage = entry === undefined || entry.fingerprint === null;
    const needsSnapshot = cmd.archive && (entry === undefined || entry.snapshot === null);
    if (needsPage) pageNeeded.add(url);
    // The séance needs archive access whenever a page may be recorded.
    const archive = needsSnapshot || (needsPage && cmd.archive);
    if (needsPage || needsSnapshot) targets.push({ canonicalUrl: url, linkedAt: s.linkedAt, archive });
    else offlineObs.push(offline(url, s.linkedAt));
  }
  const fresh = await observeAll(ctx, targets);
  // The entry keeps null page fields, so later scans use the archive séance.
  for (const obs of fresh) {
    if (obs.notVerified === true && pageNeeded.has(obs.canonicalUrl)) ctx.warn(notVerifiedMessage(obs));
  }
  const observed = [...fresh, ...offlineObs];
  const prune = cmd.paths.length === 0 ? new Set(selection.keys()) : null;
  const merged = mergeLock(base, observed, { prune, today });
  const wrote = await save(ctx, merged, bytes);
  const added = [...merged.links.keys()].filter((k) => !base.links.has(k)).length;
  const removed = [...base.links.keys()].filter((k) => !merged.links.has(k)).length;
  ctx.warn(
    wrote
      ? `necro: wrote ${LOCK_FILE}: ${plural(merged.links.size, "entry", "entries")} (${added} added, ${removed} removed).`
      : `necro: ${LOCK_FILE} is up to date: ${plural(merged.links.size, "entry", "entries")}.`,
  );
  return 0;
}
