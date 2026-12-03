/**
 * `scan()`: the three-phase scan over a set of files.
 *
 * Extraction: each file is read (through `Runtime.readFile` when given),
 * its occurrences get POSIX paths relative to `Runtime.rootDir`, and
 * `lineFilter` (keys `"<file>:<line>"` in the same form) keeps only the
 * occurrences on those lines. Occurrences are grouped into findings keyed by
 * canonical URL and fragment, in first-seen order. A file that cannot be
 * read or parsed is skipped; a file outside `rootDir` is never read.
 *
 * Phase A: Steps 1–8 for every finding, with one page check per canonical
 * URL. URLs past `Runtime.maxUrls` are not fetched and become
 * `unknown/skipped`.
 * Phase B: canonical URLs whose page answered 200 with HTML and that have a
 * linkedAt get a séance budget slot (re-registration first, then oldest),
 * up to `seance.maxLinks`. URLs with a `links.lock` fingerprint use the lock
 * drift instead and take no slot.
 * Phase C: séances run, then every finding is resolved (`applySeance`).
 * History_Check: each dead finding's canonical URL gets one Wayback query
 * for any capture (code-running findings first, then file order, up to
 * `seance.maxLinks`, none with the séance off); `never-captured` is
 * recorded only when the archive answered with no capture.
 *
 * Each finding is passed to `Runtime.onFinding` as soon as it is decided;
 * dead findings, when the séance is on, after their History_Check.
 * scan never fills `Finding.fixes`: surfaces call `resurrect`, passing one
 * `createResurrectCache()` for the whole scan. One failing file or URL never
 * aborts the scan; when `Runtime.signal` aborts, every unfinished URL
 * becomes `unknown/timeout`.
 */

import { readFile as fsReadFile } from "node:fs/promises";
import path from "node:path";
import { InMemoryCache } from "./cache/index.js";
import type { NecroConfig } from "./config.js";
import { extractUrlsWithSkipped } from "./extract/index.js";
import type { ExecutionKind } from "./exec/types.js";
import type { Ports } from "./ports/index.js";
import type { Runtime } from "./runtime.js";
import { Semaphore } from "./scheduler/semaphore.js";
import { allocateSeanceBudget } from "./seance/budget.js";
import type { Finding, Occurrence, ScanResult, SeanceResult } from "./types.js";
import {
  createClassifier,
  lockReferenceEvidence,
  resolveValidConfig,
  schedulerFor,
  settle,
  skippedFinding,
  timedOutFinding,
  type PageCheck,
} from "./check/index.js";
import { earliestLinkedAt } from "./check/re-registration.js";
import { checkHistory, isDead, withHistory } from "./check/history-check.js";

/** Files read and parsed at the same time. */
const FILE_CONCURRENCY = 8;

interface Group {
  canonicalUrl: string;
  fragment: string | undefined;
  occurrences: Occurrence[];
  /** Set for findings decided without a network check. */
  preset?: Finding;
  result?: Finding;
}

interface PendingSeance {
  group: Group;
  finding: Finding;
}

function runsCodeOf(occurrences: readonly Occurrence[]): ExecutionKind[] {
  const kinds = new Set<ExecutionKind>();
  for (const o of occurrences) if (o.execution !== undefined) kinds.add(o.execution);
  return [...kinds].sort();
}

/** POSIX path of `abs` relative to `root`, or undefined when it is not inside. */
function relativeInside(root: string, abs: string): string | undefined {
  const rel = path.relative(root, abs);
  if (rel === "" || path.isAbsolute(rel) || rel === ".." || rel.startsWith(`..${path.sep}`)) return undefined;
  return rel.split(path.sep).join("/");
}

async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const gate = new Semaphore(Math.max(1, limit));
  return Promise.all(
    items.map(async (item) => {
      await gate.acquire();
      try {
        return await fn(item);
      } finally {
        gate.release();
      }
    }),
  );
}

/** Scan a set of files and return all findings. */
export async function scan(
  files: string[],
  config: NecroConfig,
  ports: Ports,
  runtime: Runtime = {},
  lineFilter?: Set<string>,
): Promise<ScanResult> {
  const startedAt = Date.now();
  const resolved = resolveValidConfig(config);
  const rootDir = path.resolve(runtime.rootDir ?? process.cwd());
  const read = runtime.readFile ?? ((p: string) => fsReadFile(p));
  const signal = runtime.signal;

  // ── Extraction ──────────────────────────────────────────────────────────
  const extracted = await mapLimited(files, FILE_CONCURRENCY, async (file) => {
    const abs = path.resolve(rootDir, file);
    const rel = relativeInside(rootDir, abs);
    if (rel === undefined) return undefined;
    try {
      const content = await read(abs);
      return await extractUrlsWithSkipped(content, rel, ports.blame, resolved);
    } catch {
      return undefined;
    }
  });

  const inFilter = (o: Occurrence): boolean => lineFilter === undefined || lineFilter.has(`${o.file}:${o.line}`);
  const groups = new Map<string, Group>();
  const groupFor = (canonicalUrl: string, fragment: string | undefined): Group => {
    const k = `${canonicalUrl}#${fragment ?? ""}`;
    let g = groups.get(k);
    if (!g) {
      g = { canonicalUrl, fragment, occurrences: [] };
      groups.set(k, g);
    }
    return g;
  };
  for (const result of extracted) {
    if (!result) continue;
    // Checked and skipped occurrences together, in file order.
    const entries: Array<{ o: Occurrence; preset?: Finding }> = result.occurrences.map((o) => ({ o }));
    for (const skipped of result.skipped) {
      for (const o of skipped.occurrences) entries.push({ o, preset: skipped });
    }
    entries.sort((a, b) => a.o.byteRange.start - b.o.byteRange.start);
    for (const { o, preset } of entries) {
      if (!inFilter(o)) continue;
      const g = groupFor(o.canonicalUrl, o.fragment);
      g.occurrences.push(o);
      if (preset) g.preset ??= preset;
    }
  }
  const all = [...groups.values()];

  // URLs past maxUrls are not fetched.
  const maxUrls = runtime.maxUrls;
  if (maxUrls !== undefined) {
    const allowed = new Set<string>();
    for (const g of all) {
      if (g.preset) continue;
      if (allowed.has(g.canonicalUrl)) continue;
      if (allowed.size >= Math.max(0, maxUrls)) {
        g.preset = skippedFinding(g.canonicalUrl, g.fragment, []);
        continue;
      }
      allowed.add(g.canonicalUrl);
    }
  }

  const classifier = createClassifier(ports, {
    config: resolved,
    scheduler: schedulerFor(runtime, resolved),
    cache: runtime.cache ?? new InMemoryCache(),
    ...(signal ? { signal } : {}),
  });

  const historyOn = resolved.seance.enabled !== false;
  const notify = (finding: Finding): void => {
    try {
      runtime.onFinding?.(finding);
    } catch {
      // A failing callback must not stop the scan.
    }
  };
  const decide = (g: Group, finding: Finding): void => {
    g.result = { ...finding, occurrences: g.occurrences, runsCode: runsCodeOf(g.occurrences) };
    // A dead finding is passed on after its History_Check.
    if (!(historyOn && isDead(g.result))) notify(g.result);
  };
  const timeout = (g: Group): Finding => timedOutFinding(g.canonicalUrl, g.fragment, g.occurrences);
  const failed = (g: Group): Finding => skippedFinding(g.canonicalUrl, g.fragment, g.occurrences);

  // Earliest linkedAt and re-registration signal per canonical URL, for the budget.
  const linkedAtByUrl = new Map<string, Date>();
  for (const g of all) {
    const d = earliestLinkedAt(g.occurrences);
    const prev = linkedAtByUrl.get(g.canonicalUrl);
    if (d && (!prev || d.getTime() < prev.getTime())) linkedAtByUrl.set(g.canonicalUrl, d);
  }

  // ── Phase A ─────────────────────────────────────────────────────────────
  const pending: PendingSeance[] = [];
  const pageOf = new Map<string, PageCheck>();
  const inFlight = Math.max(16, (resolved.concurrency.global ?? 16) * 4);
  await mapLimited(all, inFlight, async (g) => {
    if (g.preset) {
      decide(g, { ...g.preset, occurrences: g.occurrences });
      return;
    }
    const outcome = await settle(
      async () => {
        const { finding, page } = await classifier.classify(g.canonicalUrl, g.fragment, g.occurrences);
        const reference = lockReferenceEvidence(runtime.lockReference?.get(g.canonicalUrl), page);
        const withReference = reference ? { ...finding, evidence: { ...finding.evidence, reference } } : finding;
        return { finding: withReference, page };
      },
      signal,
      () => undefined,
      () => null,
    );
    if (outcome === undefined) return decide(g, timeout(g));
    if (outcome === null) return decide(g, failed(g));

    const { finding, page } = outcome;
    pageOf.set(g.canonicalUrl, page);
    const eligible =
      resolved.seance.enabled !== false &&
      page.pageChecks &&
      linkedAtByUrl.has(g.canonicalUrl) &&
      finding.evidence.reference === undefined;
    if (eligible) {
      pending.push({ group: g, finding });
    } else {
      decide(g, classifier.resolve(finding, { ran: false }));
    }
  });

  // ── Phase B ─────────────────────────────────────────────────────────────
  const byUrl = new Map<string, PendingSeance[]>();
  for (const p of pending) {
    const list = byUrl.get(p.group.canonicalUrl) ?? [];
    list.push(p);
    byUrl.set(p.group.canonicalUrl, list);
  }
  const items = [...byUrl.entries()].map(([canonicalUrl, list]) => ({
    canonicalUrl,
    list,
    linkedAt: linkedAtByUrl.get(canonicalUrl)!,
    reRegistrationSignal: list.some((p) => p.finding.reRegistrationSignal),
  }));
  const allocation = allocateSeanceBudget(items, resolved.seance);
  for (const item of allocation.skipped) {
    for (const p of item.list) decide(p.group, classifier.resolve(p.finding, { ran: false }));
  }

  // ── Phase C ─────────────────────────────────────────────────────────────
  await Promise.all(
    allocation.selected.map(async (item) => {
      const page = pageOf.get(item.canonicalUrl)!;
      const result: SeanceResult = await settle(
        () => classifier.seance(item.canonicalUrl, page, item.linkedAt),
        signal,
        () => ({ ran: false }),
        () => ({ ran: false }),
      );
      for (const p of item.list) decide(p.group, classifier.resolve(p.finding, result));
    }),
  );

  // ── History_Check: dead findings, code-running first, then file order ──
  if (historyOn) {
    const dead = all.filter((g) => g.result !== undefined && isDead(g.result));
    const ordered = [...dead.filter((g) => g.result!.runsCode!.length > 0), ...dead.filter((g) => g.result!.runsCode!.length === 0)];
    const history = await checkHistory(
      ordered.map((g) => g.result!),
      ports.wayback,
      resolved.seance,
      signal,
    );
    for (const g of ordered) {
      g.result = withHistory(g.result!, history);
      notify(g.result);
    }
  }

  const findings = all.map((g) => g.result ?? failed(g));
  return {
    findings,
    skippedSeanceCount: allocation.skippedCount,
    durationMs: Date.now() - startedAt,
  };
}
