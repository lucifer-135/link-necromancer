/**
 * Runs one scan in the browser (design, Controller): the plan, then two
 * lanes side by side until both are empty.
 *
 * - Checks: up to 4 batches in flight, each at most 20 targets. A host never
 *   has more than 4 undecided targets across the running batches, and a new
 *   batch waits until it can be as large as the queue allows, so requests are
 *   not split into small pieces. A pending row the user selects moves to the
 *   front of the queue; when every batch slot is busy it goes out alone as
 *   one extra request. Time-limited targets are re-batched once at the end.
 * - Recalls: one from the automatic budget (25 per scan) at a time, the most
 *   severe finding first (dead verdicts while checks run, the rest of the
 *   budget once they end), plus one for the row the user selected.
 *
 * Every request shares the scan's abort signal, and the signal is checked
 * before every send, so nothing is sent once the scan is cancelled.
 */

import type { Verdict } from "@link-necromancer/core/pure";
import type { CheckEvent, PlanResponse, PlanTarget, RecallResponse } from "../api-types";
import type { Provenance } from "../compare/comparison";
import { LIMITS } from "../config";
import { decodeFinding } from "../wire";
import { ApiError, type ScanApi } from "./api-client";
import { nextRecall, pickRecalls, recallMode } from "./recall-queue";
import type { ScanEvent, ScanState } from "./state";

/** Hooks the demo scan uses to fall back on the saved result (Requirement 13). */
export interface DemoHooks {
  /** Show the saved result (plan slow, failed or rate limited). */
  showSaved(): void;
  /** Offer "Show saved result" without stopping the live scan. */
  offerSaved(): void;
  /** The saved recall for a key, when the saved result has one. */
  savedRecall(key: string): { response: RecallResponse; savedAt: string } | undefined;
}

export interface ScanContext {
  owner: string;
  repo: string;
  api: ScanApi;
  dispatch: (e: ScanEvent) => void;
  getState: () => ScanState;
  signal: AbortSignal;
  demo?: DemoHooks;
  /** Waits between retries; replaceable in tests. */
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Waits before the second and third attempt of a failed batch (Requirement 3.7). */
export const RETRY_WAITS_MS = [2000, 4000] as const;
/** Check batches in flight at once. */
export const CHECK_CONCURRENCY = 4;

const LIVE: Provenance = { source: "live" };
const DEAD: ReadonlySet<Verdict> = new Set<Verdict>(["vampire", "ghost", "zombie"]);

class Stop extends Error {}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Stop());
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Stop());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Rejects as soon as `signal` aborts, even when the promise ignores it. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(new Stop());
    const onAbort = () => reject(new Stop());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function retryable(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 0 || err.status >= 500);
}

function isRateLimit(err: ApiError): boolean {
  return err.status === 429 || (err.status === 503 && err.code === "github-budget");
}

function toScanError(err: unknown): { code: string; message: string; retryAfterS?: number } {
  if (err instanceof ApiError) {
    const e: { code: string; message: string; retryAfterS?: number } = { code: err.code, message: err.message };
    if (err.retryAfterS !== undefined) e.retryAfterS = err.retryAfterS;
    return e;
  }
  return { code: "client-error", message: "Something went wrong in the page while reading the results." };
}

/** Runs registered by their scan signal, so a selection can wake them. */
const RUNS = new WeakMap<AbortSignal, Set<Run>>();

/** Tells the running scan that the selection changed: a pending row is sent next, and its recall starts. */
export function selectionChanged(ctx: ScanContext): void {
  for (const run of RUNS.get(ctx.signal) ?? []) run.wake();
}

type Pass = "main" | "retry" | "done";

class Run {
  private readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly byKey: Map<string, PlanTarget>;
  /** Aborts with the scan, or when a batch fails in a way that ends the scan. */
  private readonly inner = new AbortController();

  private queue: PlanTarget[] = [];
  private pass: Pass = "main";
  private normalRunning = 0;
  private priorityRunning = false;
  private readonly hostLoad = new Map<string, number>();
  private readonly inFlight = new Set<string>();
  private readonly work = new Set<Promise<void>>();
  private fatal: { error: unknown } | undefined;

  private autoRunning: string | undefined;
  private selectedRunning: string | undefined;
  private recallOrder: string[] | undefined;

  private kicked = false;
  private kick: (() => void) | undefined;

  constructor(
    private readonly ctx: ScanContext,
    private readonly plan: PlanResponse,
  ) {
    this.wait = ctx.wait ?? sleep;
    this.byKey = new Map(plan.targets.map((t) => [t.key, t]));
    if (ctx.signal.aborted) this.inner.abort();
    else ctx.signal.addEventListener("abort", () => this.inner.abort(), { once: true });
  }

  private get signal(): AbortSignal {
    return this.inner.signal;
  }

  private guard(): void {
    if (this.signal.aborted) throw new Stop();
  }

  wake(): void {
    this.kicked = true;
    const kick = this.kick;
    this.kick = undefined;
    kick?.();
  }

  private woken(): Promise<void> {
    if (this.kicked || this.signal.aborted) {
      this.kicked = false;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.kick = () => {
        this.kicked = false;
        resolve();
      };
    });
  }

  private track(p: Promise<void>): void {
    this.work.add(p);
    void p.finally(() => {
      this.work.delete(p);
      this.wake();
    });
  }

  private isLive(key: string): boolean {
    return this.ctx.getState().entries.get(key)?.provenance.source === "live";
  }

  private target(key: string): PlanTarget | undefined {
    return this.byKey.get(key);
  }

  private userSelection(): string | undefined {
    const s = this.ctx.getState();
    return s.selectedBy === "user" ? s.selected : undefined;
  }

  /** A target's host slot is free once it is decided, even while its batch still searches for fixes. */
  private settle(key: string): void {
    if (!this.inFlight.delete(key)) return;
    const host = this.target(key)?.hostKey ?? "";
    this.hostLoad.set(host, Math.max(0, (this.hostLoad.get(host) ?? 1) - 1));
    this.wake();
  }

  private handle(e: CheckEvent, settled: Set<string>): void {
    switch (e.type) {
      case "finding":
        this.ctx.dispatch({ type: "finding", key: e.key, finding: decodeFinding(e.finding), checkedAt: e.checkedAt, provenance: LIVE });
        settled.add(e.key);
        this.settle(e.key);
        return;
      case "fixes":
        this.ctx.dispatch({ type: "fixes", key: e.key, fixes: e.fixes });
        return;
      case "fix-timeout":
        this.ctx.dispatch({ type: "fix-timeout", key: e.key });
        return;
      case "unchecked":
        this.ctx.dispatch({ type: "unchecked", key: e.key, reason: e.reason });
        settled.add(e.key);
        this.settle(e.key);
        return;
      case "done":
        return;
    }
  }

  /** One batch: up to three attempts, each sending only the targets still undecided. */
  private async sendBatch(batch: PlanTarget[]): Promise<void> {
    const settled = new Set<string>();
    const open = () => batch.filter((t) => !settled.has(t.key) && !this.isLive(t.key));
    for (let attempt = 0; attempt <= RETRY_WAITS_MS.length; attempt++) {
      const todo = open();
      if (todo.length === 0) return;
      this.guard();
      try {
        let done = false;
        const events = this.ctx.api.check(
          { scanToken: this.plan.scanToken, targets: todo.map((t) => ({ key: t.key, url: t.url, linkedAt: t.linkedAt, tag: t.tag })) },
          this.signal,
        );
        // Read to the end of the stream, past `done`, so the request finishes normally.
        for await (const e of events) {
          this.guard();
          this.handle(e, settled);
          if (e.type === "done") done = true;
        }
        if (done) return;
        throw new ApiError(0, "network", "The results stream ended early.");
      } catch (err) {
        this.guard();
        if (!retryable(err)) throw err;
        if (attempt === RETRY_WAITS_MS.length) break;
        await this.wait(RETRY_WAITS_MS[attempt], this.signal);
      }
    }
    for (const t of open()) this.ctx.dispatch({ type: "unchecked", key: t.key, reason: "request-failed" });
  }

  private launch(batch: PlanTarget[], priority: boolean): void {
    this.guard();
    for (const t of batch) {
      this.inFlight.add(t.key);
      this.hostLoad.set(t.hostKey, (this.hostLoad.get(t.hostKey) ?? 0) + 1);
    }
    if (priority) this.priorityRunning = true;
    else this.normalRunning++;
    const p = this.sendBatch(batch)
      .catch((err: unknown) => {
        if (err instanceof Stop || this.signal.aborted || this.fatal) return;
        this.fatal = { error: err };
        this.inner.abort();
      })
      .finally(() => {
        for (const t of batch) this.settle(t.key);
        if (priority) this.priorityRunning = false;
        else this.normalRunning--;
      });
    this.track(p);
  }

  private hostFree(t: PlanTarget, extra = 0): boolean {
    return (this.hostLoad.get(t.hostKey) ?? 0) + extra < LIMITS.perHostPerBatch;
  }

  /** The largest batch the queue could give if no host had targets in flight. */
  private idealSize(): number {
    const perHost = new Map<string, number>();
    for (const t of this.queue) perHost.set(t.hostKey, (perHost.get(t.hostKey) ?? 0) + 1);
    let n = 0;
    for (const c of perHost.values()) n += Math.min(c, LIMITS.perHostPerBatch);
    return Math.min(n, LIMITS.batchSize);
  }

  /** The next batch in queue order, or undefined when it would be smaller than it can be (unless nothing runs). */
  private takeBatch(forced: boolean): PlanTarget[] | undefined {
    const taken: PlanTarget[] = [];
    const inBatch = new Map<string, number>();
    for (const t of this.queue) {
      if (taken.length >= LIMITS.batchSize) break;
      const n = inBatch.get(t.hostKey) ?? 0;
      if (!this.hostFree(t, n)) continue;
      taken.push(t);
      inBatch.set(t.hostKey, n + 1);
    }
    if (taken.length === 0) return undefined;
    if (!forced && this.normalRunning > 0 && taken.length < this.idealSize()) return undefined;
    const out = new Set(taken);
    this.queue = this.queue.filter((t) => !out.has(t));
    return taken;
  }

  private pumpChecks(): void {
    if (this.queue.length === 0 && this.normalRunning === 0 && !this.priorityRunning && this.pass !== "done") {
      if (this.pass === "main") {
        const s = this.ctx.getState();
        this.queue = this.plan.targets.filter((t) => s.unchecked.get(t.key) === "time-limit");
        this.pass = this.queue.length > 0 ? "retry" : "done";
      } else {
        this.pass = "done";
      }
      if (this.pass === "done") this.planRecalls();
    }

    // A pending row the user selected goes to the front of the queue.
    const selected = this.userSelection();
    const at = selected === undefined ? -1 : this.queue.findIndex((t) => t.key === selected);
    let front = false;
    if (at >= 0) {
      const [t] = this.queue.splice(at, 1);
      this.queue.unshift(t);
      front = true;
      if (this.normalRunning >= CHECK_CONCURRENCY && !this.priorityRunning && this.hostFree(t)) {
        this.queue.shift();
        this.launch([t], true);
        front = false;
      }
    }

    while (this.normalRunning < CHECK_CONCURRENCY && this.queue.length > 0) {
      const batch = this.takeBatch(front && this.queue[0]?.key === selected);
      if (!batch) break;
      front = false;
      this.launch(batch, false);
    }
  }

  private eligible = (key: string): boolean => this.target(key)?.linkedAt !== undefined;

  /** Once checks end: the rest of the automatic budget, most severe first. */
  private planRecalls(): void {
    this.ctx.dispatch({ type: "phase", phase: "recalling" });
    const s = this.ctx.getState();
    if (s.recallPlanned) {
      this.recallOrder = this.plan.targets.map((t) => t.key).filter((k) => s.entries.get(k)?.recall.status === "queued");
      return;
    }
    this.recallOrder = pickRecalls(s.entries, this.plan.targets, Math.max(0, LIMITS.recallAuto - s.autoRecalls));
    this.ctx.dispatch({ type: "recall-queued", keys: this.recallOrder });
  }

  private nextAuto(): string | undefined {
    const s = this.ctx.getState();
    const skip = this.selectedRunning;
    if (this.pass !== "done") {
      if (s.autoRecalls >= LIMITS.recallAuto) return undefined;
      return pickRecalls(s.entries, this.plan.targets, 1, (e) => DEAD.has(e.finding.verdict) && e.key !== skip)[0];
    }
    const order = (this.recallOrder ?? []).filter((k) => k !== skip);
    return nextRecall(order, undefined, s.entries, this.eligible);
  }

  private pumpRecalls(): void {
    const selected = this.userSelection();
    if (selected !== undefined && this.selectedRunning === undefined && this.autoRunning !== selected) {
      const s = this.ctx.getState();
      if (nextRecall([], selected, s.entries, this.eligible) === selected) {
        this.selectedRunning = selected;
        this.track(
          this.recallOne(selected, false)
            .catch(() => undefined)
            .finally(() => {
              this.selectedRunning = undefined;
            }),
        );
      }
    }
    if (this.autoRunning === undefined) {
      const key = this.nextAuto();
      if (key !== undefined) {
        this.autoRunning = key;
        this.track(
          this.recallOne(key, true)
            .catch(() => undefined)
            .finally(() => {
              this.autoRunning = undefined;
            }),
        );
      }
    }
  }

  async recallOne(key: string, auto = false): Promise<void> {
    const t = this.target(key);
    const entry = this.ctx.getState().entries.get(key);
    if (!t?.linkedAt || !entry) return;
    this.guard();
    this.ctx.dispatch({ type: "recall-started", key, ...(auto ? { auto } : {}) });
    const limit = new AbortController();
    const onAbort = () => limit.abort();
    this.signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => limit.abort(), this.ctx.demo ? LIMITS.demoRecallMs : LIMITS.recallDeadlineMs);
    try {
      const query = { url: t.url, date: t.linkedAt, key, scan: this.plan.scanToken, tag: t.tag, want: recallMode(entry.finding) };
      const response = await abortable(this.ctx.api.recall(query, limit.signal), limit.signal);
      if (response.reason === "archive-unavailable" && this.useSaved(key)) return;
      this.ctx.dispatch({ type: "recall-done", key, response, provenance: LIVE });
    } catch {
      this.guard();
      if (!this.useSaved(key)) this.ctx.dispatch({ type: "recall-failed", key });
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener("abort", onAbort);
    }
  }

  private useSaved(key: string): boolean {
    const saved = this.ctx.demo?.savedRecall(key);
    if (!saved) return false;
    this.ctx.dispatch({ type: "recall-done", key, response: saved.response, provenance: { source: "saved", savedAt: saved.savedAt } });
    return true;
  }

  private idle(): boolean {
    return (
      this.pass === "done" &&
      this.normalRunning === 0 &&
      !this.priorityRunning &&
      this.autoRunning === undefined &&
      this.selectedRunning === undefined
    );
  }

  async checkAndRecall(): Promise<void> {
    const s = this.ctx.getState();
    this.queue = this.plan.targets.filter((t) => s.pending.has(t.key));
    const registered = RUNS.get(this.ctx.signal) ?? new Set<Run>();
    RUNS.set(this.ctx.signal, registered.add(this));
    const onAbort = () => this.wake();
    this.signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (;;) {
        if (this.fatal) break;
        this.guard();
        this.pumpChecks();
        this.pumpRecalls();
        if (this.idle()) break;
        await this.woken();
      }
      if (this.fatal) {
        await Promise.allSettled([...this.work]);
        throw this.fatal.error;
      }
      this.guard();
      this.ctx.dispatch({ type: "phase", phase: "done" });
    } finally {
      registered.delete(this);
      this.signal.removeEventListener("abort", onAbort);
    }
  }
}

async function guarded(ctx: ScanContext, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    if (err instanceof Stop || ctx.signal.aborted) return;
    ctx.dispatch({ type: "failed", error: toScanError(err) });
  }
}

function withFirstFindingOffer(ctx: ScanContext): { ctx: ScanContext; stop: () => void } {
  const demo = ctx.demo;
  if (!demo) return { ctx, stop: () => undefined };
  let seen = false;
  const timer = setTimeout(() => {
    if (!seen && !ctx.signal.aborted) demo.offerSaved();
  }, LIMITS.demoFirstFindingMs);
  const dispatch = (e: ScanEvent) => {
    if (e.type === "finding" && e.provenance.source === "live") seen = true;
    ctx.dispatch(e);
  };
  return { ctx: { ...ctx, dispatch }, stop: () => clearTimeout(timer) };
}

/** Runs a scan from the plan to the last recall. Resolves when it ends, fails or is cancelled. */
export async function runScan(ctx: ScanContext): Promise<void> {
  if (ctx.signal.aborted) return;
  ctx.dispatch({ type: "plan-started" });
  let plan: PlanResponse;
  const demoTimer = ctx.demo ? setTimeout(() => ctx.demo?.showSaved(), LIMITS.demoPlanMs) : undefined;
  try {
    plan = await abortable(ctx.api.plan(`https://github.com/${ctx.owner}/${ctx.repo}`, ctx.signal), ctx.signal);
  } catch (err) {
    if (err instanceof Stop || ctx.signal.aborted) return;
    if (err instanceof ApiError && isRateLimit(err)) ctx.dispatch({ type: "rate-limited", error: toScanError(err) });
    else ctx.dispatch({ type: "failed", error: toScanError(err) });
    ctx.demo?.showSaved();
    return;
  } finally {
    clearTimeout(demoTimer);
  }
  if (ctx.signal.aborted) return;
  ctx.dispatch({ type: "plan-ready", plan });
  const offer = withFirstFindingOffer(ctx);
  try {
    await guarded(offer.ctx, () => new Run(offer.ctx, plan).checkAndRecall());
  } finally {
    offer.stop();
  }
}

/** Continues a cancelled scan with the same plan and token; only remaining targets are sent. */
export async function resumeScan(ctx: ScanContext): Promise<void> {
  const plan = ctx.getState().plan;
  if (!plan || ctx.signal.aborted) return;
  ctx.dispatch({ type: "phase", phase: "checking" });
  await guarded(ctx, () => new Run(ctx, plan).checkAndRecall());
}

/** One recall for a row the user selected after the scan finished (Requirement 7.3), or "Try again". */
export async function recallNow(ctx: ScanContext, key: string): Promise<void> {
  const plan = ctx.getState().plan;
  if (!plan || ctx.signal.aborted) return;
  await guarded(ctx, () => new Run(ctx, plan).recallOne(key));
}
