import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckEvent, CheckRequest, PlanResponse, RecallQuery, RecallResponse } from "../../lib/api-types";
import { ApiError, createApiClient, type ScanApi } from "../../lib/scan/api-client";
import { MAX_OPEN_REQUESTS, openRequestLimit, resumeScan, runScan, selectionChanged, type ScanContext } from "../../lib/scan/controller";
import { initialScanState, scanReducer, type ScanEvent, type ScanState } from "../../lib/scan/state";
import { finding, occurrence, plan, recallBoth, seanceEvidence, wire } from "../helpers/scan-data";

const urlFor = (i: number) => `https://h${i % 5}.example/p/${i}`;
const keyFor = (i: number) => `${urlFor(i)}#`;

function planOf(n: number): PlanResponse {
  return plan(
    {},
    Array.from({ length: n }, (_, i) =>
      occurrence({ url: urlFor(i), canonicalUrl: urlFor(i), line: i + 1, linkedAt: new Date(Date.UTC(2018, 0, 1 + i)) }),
    ),
  );
}

type CheckScript = (body: CheckRequest, call: number) => CheckEvent[] | Error;

function findingEvent(key: string, status = 404, zombie = false): CheckEvent {
  const url = key.slice(0, -1);
  const f = zombie
    ? finding({ canonicalUrl: url, verdict: "zombie", reasonCode: "soft-404", confidence: 0.75, evidence: { httpStatus: 200 } })
    : finding({ canonicalUrl: url, verdict: status === 200 ? "alive" : "ghost", reasonCode: status === 200 ? "ok" : "http-404", evidence: { httpStatus: status } });
  return {
    type: "finding",
    key,
    finding: wire(f),
    checkedAt: "2026-01-10T08:00:00.000Z",
  };
}

const allDecided: CheckScript = (body) => [...body.targets.map((t) => findingEvent(t.key)), { type: "done" }];

class FakeApi implements ScanApi {
  calls: { kind: "plan" | "check" | "recall"; body?: CheckRequest; query?: RecallQuery }[] = [];
  constructor(
    readonly planResponse: PlanResponse | Error,
    readonly script: CheckScript = allDecided,
    readonly recallFn: (q: RecallQuery, signal: AbortSignal) => Promise<RecallResponse> = async (q) => recallBoth(q.key, undefined),
    readonly onCall: () => void = () => undefined,
  ) {}
  async plan(): Promise<PlanResponse> {
    this.calls.push({ kind: "plan" });
    this.onCall();
    if (this.planResponse instanceof Error) throw this.planResponse;
    return this.planResponse;
  }
  check(body: CheckRequest): AsyncIterable<CheckEvent> {
    this.calls.push({ kind: "check", body });
    this.onCall();
    const out = this.script(body, this.calls.filter((c) => c.kind === "check").length);
    return (async function* () {
      if (out instanceof Error) throw out;
      for (const e of out) yield e;
    })();
  }
  recall(q: RecallQuery, signal: AbortSignal): Promise<RecallResponse> {
    this.calls.push({ kind: "recall", query: q });
    this.onCall();
    return this.recallFn(q, signal);
  }
}

function harness(api: ScanApi, over: Partial<ScanContext> = {}) {
  let state: ScanState = initialScanState();
  const events: ScanEvent[] = [];
  const controller = new AbortController();
  const waits: number[] = [];
  const ctx: ScanContext = {
    owner: "octocat",
    repo: "haunted-docs",
    api,
    dispatch: (e) => {
      events.push(e);
      state = scanReducer(state, e);
    },
    getState: () => state,
    signal: controller.signal,
    wait: async (ms) => {
      waits.push(ms);
    },
    ...over,
  };
  return { ctx, events, controller, waits, state: () => state };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("runScan", () => {
  it("plans, checks batches of at most 20 targets and 4 per host, and recalls at most 25 on its own", async () => {
    const api = new FakeApi(planOf(45));
    const h = harness(api);
    await runScan(h.ctx);
    const checks = api.calls.filter((c) => c.kind === "check");
    expect(checks.length).toBeGreaterThanOrEqual(3);
    for (const c of checks) {
      expect(c.body?.targets.length).toBeLessThanOrEqual(20);
      const hosts = new Map<string, number>();
      for (const t of c.body?.targets ?? []) hosts.set(new URL(t.url).hostname, (hosts.get(new URL(t.url).hostname) ?? 0) + 1);
      for (const n of hosts.values()) expect(n).toBeLessThanOrEqual(4);
      expect(c.body?.scanToken).toBe("token");
    }
    const sent = checks.flatMap((c) => c.body?.targets.map((t) => t.key) ?? []);
    expect(new Set(sent).size).toBe(45);
    expect(sent.length).toBe(45);
    expect(h.state().entries.size).toBe(45);
    expect(h.state().phase).toBe("done");
    const recalls = api.calls.filter((c) => c.kind === "recall");
    expect(recalls.length).toBe(25);
    expect(recalls[0].query).toMatchObject({ want: "then", scan: "token", tag: "tag", date: "2018-01-01T00:00:00.000Z" });
  });

  it("retries a failed batch with 2 s and 4 s waits, then marks it request-failed", async () => {
    const api = new FakeApi(planOf(3), () => new ApiError(502, "bad-gateway", "Bad gateway"));
    const h = harness(api);
    await runScan(h.ctx);
    expect(api.calls.filter((c) => c.kind === "check").length).toBe(3);
    expect(h.waits).toEqual([2000, 4000]);
    expect([...h.state().unchecked.values()]).toEqual(["request-failed", "request-failed", "request-failed"]);
    expect(h.state().phase).toBe("done");
  });

  it("resends only the undecided targets of a batch whose stream broke", async () => {
    const api = new FakeApi(planOf(3), (body, call) =>
      call === 1 ? [findingEvent(body.targets[0].key)] : [...body.targets.map((t) => findingEvent(t.key)), { type: "done" }],
    );
    const h = harness(api);
    await runScan(h.ctx);
    const checks = api.calls.filter((c) => c.kind === "check");
    expect(checks[1].body?.targets.map((t) => t.key)).toEqual([keyFor(1), keyFor(2)]);
    expect(h.state().entries.size).toBe(3);
  });

  it("re-batches time-limit keys once", async () => {
    const api = new FakeApi(planOf(3), (body) => [
      ...body.targets.map((t, i): CheckEvent => (i === 0 ? findingEvent(t.key) : { type: "unchecked", key: t.key, reason: "time-limit" })),
      { type: "done" },
    ]);
    const h = harness(api);
    await runScan(h.ctx);
    const checks = api.calls.filter((c) => c.kind === "check");
    expect(checks.map((c) => c.body?.targets.length)).toEqual([3, 2]);
    expect([...h.state().unchecked.entries()]).toEqual([[keyFor(2), "time-limit"]]);
  });

  it("stops with an error on a 401 and keeps decided findings", async () => {
    const api = new FakeApi(planOf(25), (body, call) =>
      call === 1 ? allDecided(body, call) : new ApiError(401, "expired-token", "This scan expired."),
    );
    const h = harness(api);
    await runScan(h.ctx);
    expect(h.state().phase).toBe("error");
    expect(h.state().error?.code).toBe("expired-token");
    expect(h.state().entries.size).toBeGreaterThan(0);
    expect(h.state().entries.size).toBeLessThan(25);
  });

  it("shows the rate-limited state with the wait from Retry-After", async () => {
    const h = harness(new FakeApi(new ApiError(429, "rate-limited", "Too many scans", 120)));
    await runScan(h.ctx);
    expect(h.state()).toMatchObject({ phase: "rate-limited", error: { code: "rate-limited", retryAfterS: 120 } });
  });

  it("runs the selected row's recall at once, beside the checks", async () => {
    let h: ReturnType<typeof harness> | undefined;
    const api = new FakeApi(planOf(25), (body, call) => {
      if (call === 1)
        queueMicrotask(() => {
          h?.ctx.dispatch({ type: "selected", key: keyFor(3) });
          if (h) selectionChanged(h.ctx);
        });
      return allDecided(body, call);
    });
    h = harness(api);
    await runScan(h.ctx);
    const kinds = api.calls.map((c) => (c.kind === "recall" ? `recall:${c.query?.key}` : c.kind));
    expect(kinds.filter((k) => k === `recall:${keyFor(3)}`).length).toBe(1);
    const started = h.events.findIndex((e) => e.type === "recall-started" && e.key === keyFor(3));
    const checksEnded = h.events.findIndex((e) => e.type === "phase" && e.phase === "recalling");
    expect(started).toBeGreaterThanOrEqual(0);
    expect(started).toBeLessThan(checksEnded);
  });

  it("asks for both sides for pages that answer 200 and applies the séance", async () => {
    const api = new FakeApi(
      planOf(1),
      (body) => [findingEvent(body.targets[0].key, 200), { type: "done" }],
      async (q) => recallBoth(q.key, seanceEvidence({ drift: 0.9 })),
    );
    const h = harness(api);
    await runScan(h.ctx);
    expect(api.calls.find((c) => c.kind === "recall")?.query?.want).toBe("both");
    expect(h.state().entries.get(keyFor(0))?.finding.verdict).toBe("zombie");
    expect(h.state().entries.get(keyFor(0))?.previousVerdict).toBe("alive");
  });

  it("gives up on a recall after 60 s and continues the queue", async () => {
    vi.useFakeTimers();
    const api = new FakeApi(
      planOf(2),
      allDecided,
      (q, signal) =>
        q.key === keyFor(0)
          ? new Promise((_r, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))
          : Promise.resolve(recallBoth(q.key, undefined)),
    );
    const h = harness(api);
    const done = runScan(h.ctx);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(h.state().entries.get(keyFor(0))?.recall.status).toBe("running");
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(h.state().entries.get(keyFor(0))?.recall.status).toBe("failed");
    expect(h.state().entries.get(keyFor(1))?.recall.status).toBe("done");
  });

  it("property 22: once aborted, no further API calls are made", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 12 }), fc.boolean(), async (abortAt, failing) => {
        let count = 0;
        let h: ReturnType<typeof harness> | undefined;
        const api = new FakeApi(
          planOf(30),
          failing ? (body, call) => (call % 2 === 0 ? new ApiError(503, "x", "x") : allDecided(body, call)) : allDecided,
          async (q) => recallBoth(q.key, undefined),
          () => {
            count++;
            if (count === abortAt) h?.controller.abort();
          },
        );
        h = harness(api);
        await runScan(h.ctx);
        expect(count).toBe(Math.min(abortAt, count));
        expect(api.calls.length).toBeLessThanOrEqual(abortAt);
      }),
      { numRuns: 40 },
    );
  });

  it("Resume sends only the remaining keys and reuses the plan and token", async () => {
    let h: ReturnType<typeof harness> | undefined;
    const api = new FakeApi(planOf(30), (body, call) => {
      if (call === 2) h?.controller.abort();
      return allDecided(body, call);
    });
    h = harness(api);
    await runScan(h.ctx);
    h.ctx.dispatch({ type: "cancelled" });
    const decided = new Set(h.state().entries.keys());
    expect(decided.size).toBeGreaterThan(0);
    expect(decided.size).toBeLessThan(30);
    const resumed = new AbortController();
    const before = api.calls.length;
    await resumeScan({ ...h.ctx, signal: resumed.signal });
    const later = api.calls.slice(before);
    expect(later.some((c) => c.kind === "plan")).toBe(false);
    const sent = later.filter((c) => c.kind === "check").flatMap((c) => c.body?.targets.map((t) => t.key) ?? []);
    expect(sent.length).toBe(30 - decided.size);
    for (const k of sent) expect(decided.has(k)).toBe(false);
    expect(h.state().entries.size).toBe(30);
    expect(h.state().phase).toBe("done");
  });
});

/** A check API whose batches only stream when the test releases them, so concurrency can be watched. */
class GatedApi implements ScanApi {
  calls: { kind: "plan" | "check" | "recall"; body?: CheckRequest; query?: RecallQuery }[] = [];
  batches: { body: CheckRequest; release(n?: number): void; end(): void; finished: boolean }[] = [];
  running = 0;
  maxRunning = 0;
  hosts = new Map<string, number>();
  maxPerHost = 0;
  recallsRunning = 0;
  maxRecalls = 0;
  /** Most check and recall requests open at the same time. */
  maxOpen = 0;
  /** Batches with a link still undecided, now and at most. */
  deciding = 0;
  maxDeciding = 0;
  recallGates: { query: RecallQuery; release(): void }[] = [];
  /** Keys decided as zombies (200, soft-404) instead of by `status`. */
  zombies = new Set<string>();

  constructor(
    readonly planResponse: PlanResponse,
    readonly status: (key: string) => number = () => 404,
    readonly gateRecalls = false,
    /** Keeps each stream open after its last finding, as a fix search does, until `end()` is called. */
    readonly holdDone = false,
  ) {}

  private opened(): void {
    this.maxOpen = Math.max(this.maxOpen, this.running + this.recallsRunning);
  }

  async plan(): Promise<PlanResponse> {
    this.calls.push({ kind: "plan" });
    return this.planResponse;
  }

  check(body: CheckRequest): AsyncIterable<CheckEvent> {
    this.calls.push({ kind: "check", body });
    this.running++;
    this.maxRunning = Math.max(this.maxRunning, this.running);
    this.opened();
    for (const t of body.targets) {
      const host = new URL(t.url).hostname;
      const n = (this.hosts.get(host) ?? 0) + 1;
      this.hosts.set(host, n);
      this.maxPerHost = Math.max(this.maxPerHost, n);
    }
    let allowed = 0;
    let ending = !this.holdDone;
    let wake: (() => void) | undefined;
    const batch = {
      body,
      finished: false,
      release(n = Infinity) {
        allowed += n;
        wake?.();
      },
      end() {
        ending = true;
        wake?.();
      },
    };
    this.batches.push(batch);
    const decided = (url: string) => {
      const host = new URL(url).hostname;
      this.hosts.set(host, (this.hosts.get(host) ?? 1) - 1);
    };
    const ended = () => {
      batch.finished = true;
      this.running--;
    };
    this.deciding++;
    this.maxDeciding = Math.max(this.maxDeciding, this.deciding);
    const allDecided = () => this.deciding--;
    const status = this.status;
    const zombies = this.zombies;
    return (async function* () {
      try {
        for (let i = 0; i < body.targets.length; i++) {
          while (allowed <= i) await new Promise<void>((r) => (wake = r));
          const t = body.targets[i];
          decided(t.url);
          if (i === body.targets.length - 1) allDecided();
          yield findingEvent(t.key, status(t.key), zombies.has(t.key));
        }
        while (!ending) await new Promise<void>((r) => (wake = r));
        yield { type: "done" } as CheckEvent;
      } finally {
        ended();
      }
    })();
  }

  async recall(q: RecallQuery): Promise<RecallResponse> {
    this.calls.push({ kind: "recall", query: q });
    this.recallsRunning++;
    this.maxRecalls = Math.max(this.maxRecalls, this.recallsRunning);
    this.opened();
    if (this.gateRecalls) await new Promise<void>((release) => this.recallGates.push({ query: q, release }));
    this.recallsRunning--;
    return recallBoth(q.key, undefined);
  }

  checks() {
    return this.calls.filter((c) => c.kind === "check");
  }
}

const flush = async (rounds = 5) => {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
};

function manyHosts(n: number, hosts: number): PlanResponse {
  return plan(
    {},
    Array.from({ length: n }, (_, i) => {
      const url = `https://g${i % hosts}.example/p/${i}`;
      return occurrence({ url, canonicalUrl: url, line: i + 1, linkedAt: new Date(Date.UTC(2018, 0, 1 + i)) });
    }),
  );
}

const keyOfUrl = (i: number, hosts: number) => `https://g${i % hosts}.example/p/${i}#`;

async function drain(api: GatedApi, done: Promise<void>) {
  let finished = false;
  void done.then(() => (finished = true));
  for (let i = 0; i < 500 && !finished; i++) {
    for (const b of api.batches) {
      b.release();
      b.end();
    }
    for (const g of api.recallGates.splice(0)) g.release();
    await flush(2);
  }
  await done;
}

describe("concurrent checks and recalls", () => {
  it("runs up to four check batches at the same time", async () => {
    const api = new GatedApi(manyHosts(200, 50));
    const h = harness(api);
    const done = runScan(h.ctx);
    await flush();
    expect(api.running).toBe(4);
    expect(api.checks().map((c) => c.body?.targets.length)).toEqual([20, 20, 20, 20]);
    await drain(api, done);
    expect(api.maxDeciding).toBe(4);
    expect(api.maxRunning).toBeLessThanOrEqual(MAX_OPEN_REQUESTS - 1);
    expect(api.maxPerHost).toBeLessThanOrEqual(4);
    const sent = api.checks().flatMap((c) => c.body?.targets.map((t) => t.key) ?? []);
    expect(sent.length).toBe(200);
    expect(new Set(sent).size).toBe(200);
    expect(h.state().entries.size).toBe(200);
    expect(h.state().phase).toBe("done");
  });

  it("frees a batch's slot once every link in it is decided, while its fix search still streams", async () => {
    const api = new GatedApi(manyHosts(200, 50), () => 404, false, true);
    const h = harness(api);
    const done = runScan(h.ctx);
    await flush();
    expect(api.running).toBe(4);
    api.batches[0].release();
    await flush();
    // Batch 1 still streams its fixes; a fifth request already decides the next 20 links.
    expect(api.batches[0].finished).toBe(false);
    expect(api.running).toBe(5);
    expect(api.checks()[4].body?.targets.length).toBe(20);
    // Five requests are open: the sixth place is kept for the row on screen, so no sixth batch starts.
    api.batches[1].release();
    await flush();
    expect(api.running).toBe(5);
    expect(api.deciding).toBe(3);
    // A fix stream that ends gives its place to the next batch.
    api.batches[0].end();
    await flush();
    expect(api.running).toBe(5);
    expect(api.deciding).toBe(4);
    expect(h.state().phase).toBe("checking");
    await drain(api, done);
    expect(api.maxDeciding).toBe(4);
    expect(api.maxOpen).toBeLessThanOrEqual(MAX_OPEN_REQUESTS);
    expect(h.state().entries.size).toBe(200);
    expect(h.state().phase).toBe("done");
  });

  it("ends the scan only after every fix stream has ended", async () => {
    const api = new GatedApi(manyHosts(10, 10), () => 404, false, true);
    const h = harness(api);
    const done = runScan(h.ctx);
    await flush();
    api.batches[0].release();
    await flush(20);
    expect(h.state().pending.size).toBe(0);
    expect(h.state().phase).not.toBe("done");
    api.batches[0].end();
    await done;
    expect(h.state().phase).toBe("done");
  });

  it("keeps checks and recalls together within the open-request limit", async () => {
    for (const limit of [MAX_OPEN_REQUESTS, 10]) {
      const api = new GatedApi(manyHosts(300, 100), () => 404, true, true);
      const h = harness(api, { maxOpenRequests: limit });
      const done = runScan(h.ctx);
      let finished = false;
      void done.then(() => (finished = true));
      for (let i = 0; i < 800 && !finished; i++) {
        // Findings first, fix streams later, recalls one at a time: requests pile up as they would in a browser.
        const open = api.batches.filter((b) => !b.finished);
        open[i % Math.max(open.length, 1)]?.release();
        if (i % 3 === 0) open[0]?.end();
        if (i % 2 === 0) api.recallGates.shift()?.release();
        if (i === 40) {
          const key = [...h.state().entries.keys()][5];
          if (key !== undefined) {
            h.ctx.dispatch({ type: "selected", key });
            selectionChanged(h.ctx);
          }
        }
        await flush(2);
      }
      await drain(api, done);
      expect(api.maxOpen, `limit ${limit}`).toBeLessThanOrEqual(limit);
      expect(api.maxDeciding).toBeLessThanOrEqual(4);
      expect(api.maxRecalls).toBeLessThanOrEqual(2);
      expect(h.state().phase).toBe("done");
    }
  });

  it("opens up to 10 requests over HTTP/2 or HTTP/3 and 6 otherwise", () => {
    expect(openRequestLimit("h2")).toBe(10);
    expect(openRequestLimit("h3")).toBe(10);
    expect(openRequestLimit("http/1.1")).toBe(MAX_OPEN_REQUESTS);
    expect(openRequestLimit("")).toBe(MAX_OPEN_REQUESTS);
    expect(openRequestLimit(undefined)).toBe(MAX_OPEN_REQUESTS);
    expect(MAX_OPEN_REQUESTS).toBe(6);
  });

  it("recalls the row on screen first when the page chose it, while another recall runs", async () => {
    const pl = planOf(3);
    const ghost = (i: number, confidence: number): CheckEvent => ({
      type: "finding",
      key: keyFor(i),
      finding: wire(finding({ canonicalUrl: urlFor(i), confidence })),
      checkedAt: "2026-01-10T08:00:00.000Z",
    });
    const gates: (() => void)[] = [];
    const api = new FakeApi(
      pl,
      () => [ghost(0, 0.5), ghost(1, 0.4), ghost(2, 0.95), { type: "done" }],
      (q) => new Promise((resolve) => gates.push(() => resolve(recallBoth(q.key, undefined)))),
    );
    const h = harness(api);
    const done = runScan(h.ctx);
    await flush(10);
    // The most severe row is on screen; the automatic queue alone would start with the oldest link.
    expect(h.state().selected).toBe(keyFor(2));
    expect(h.state().selectedBy).toBe("auto");
    expect(h.state().entries.get(keyFor(2))?.recall.status).toBe("running");
    const recalled = api.calls.filter((c) => c.kind === "recall").map((c) => c.query?.key);
    expect(recalled).toContain(keyFor(2));
    expect(recalled.length).toBeLessThanOrEqual(2);
    for (let i = 0; i < 20 && gates.length > 0; i++) {
      for (const g of gates.splice(0)) g();
      await flush(2);
    }
    await done;
    expect(h.state().phase).toBe("done");
  });

  it("never has more than 4 undecided links of one host across the running batches", async () => {
    const api = new GatedApi(manyHosts(12, 1));
    const h = harness(api);
    const done = runScan(h.ctx);
    await flush();
    expect(api.checks().map((c) => c.body?.targets.length)).toEqual([4]);
    api.batches[0].release(2);
    await flush();
    // Two settled, two still undecided: a second batch would have to be smaller than it could be.
    expect(api.checks().length).toBe(1);
    await drain(api, done);
    expect(api.maxPerHost).toBeLessThanOrEqual(4);
    expect(api.checks().map((c) => c.body?.targets.length)).toEqual([4, 4, 4]);
    expect(h.state().entries.size).toBe(12);
  });

  it("sends a selected pending link at once, ahead of the queue", async () => {
    const api = new GatedApi(manyHosts(200, 50));
    const h = harness(api);
    const done = runScan(h.ctx);
    await flush();
    expect(api.running).toBe(4);
    const late = keyOfUrl(199, 50);
    h.ctx.dispatch({ type: "selected", key: late });
    selectionChanged(h.ctx);
    await flush();
    const fifth = api.checks()[4];
    expect(fifth?.body?.targets.map((t) => t.key)).toEqual([late]);
    api.batches[4].release();
    await flush();
    expect(h.state().entries.has(late)).toBe(true);
    expect(api.running).toBe(4);
    await drain(api, done);
    const sent = api.checks().flatMap((c) => c.body?.targets.map((t) => t.key) ?? []);
    expect(sent.filter((k) => k === late).length).toBe(1);
    expect(sent.length).toBe(200);
  });

  it("sends a selected pending link as soon as its host has a free slot", async () => {
    const api = new GatedApi(manyHosts(12, 1));
    const h = harness(api);
    const done = runScan(h.ctx);
    await flush();
    const late = keyOfUrl(11, 1);
    h.ctx.dispatch({ type: "selected", key: late });
    selectionChanged(h.ctx);
    await flush();
    expect(api.checks().length).toBe(1);
    api.batches[0].release(1);
    await flush();
    expect(api.checks()[1]?.body?.targets.map((t) => t.key)).toEqual([late]);
    await drain(api, done);
    expect(api.maxPerHost).toBeLessThanOrEqual(4);
    expect(h.state().entries.size).toBe(12);
  });

  it("recalls dead findings while checks still run, one automatic recall at a time, the selected row beside it", async () => {
    const api = new GatedApi(manyHosts(40, 40), () => 404, true);
    const h = harness(api);
    const done = runScan(h.ctx);
    await flush();
    expect(api.running).toBe(2);
    api.batches[0].release(3);
    await flush();
    const recalls = () => api.calls.filter((c) => c.kind === "recall").map((c) => c.query?.key);
    expect(recalls()).toEqual([keyOfUrl(0, 40)]);
    expect(api.running).toBe(2);
    h.ctx.dispatch({ type: "selected", key: keyOfUrl(2, 40) });
    selectionChanged(h.ctx);
    await flush();
    expect(recalls()).toEqual([keyOfUrl(0, 40), keyOfUrl(2, 40)]);
    expect(api.recallsRunning).toBe(2);
    await drain(api, done);
    expect(api.maxRecalls).toBe(2);
    expect(recalls().length).toBe(26);
    expect(h.state().autoRecalls).toBe(25);
    expect(h.state().phase).toBe("done");
  });

  it("recalls only dead findings during the check pass, then the rest of the budget in severity order", async () => {
    const api = new GatedApi(manyHosts(6, 6), (key) => (key === keyOfUrl(5, 6) ? 404 : 200));
    const h = harness(api);
    const done = runScan(h.ctx);
    await flush();
    api.batches[0].release(1);
    await flush();
    expect(api.calls.filter((c) => c.kind === "recall")).toEqual([]);
    await drain(api, done);
    const order = api.calls.filter((c) => c.kind === "recall").map((c) => c.query?.key);
    expect(order[0]).toBe(keyOfUrl(5, 6));
    expect(order.length).toBe(6);
  });

  it("keeps places for a zombie decided after 30 ghosts: ghosts use at most 10 recalls while checks run", async () => {
    const api = new GatedApi(manyHosts(31, 31), () => 404, true);
    const zombie = keyOfUrl(30, 31);
    api.zombies.add(zombie);
    const h = harness(api);
    const done = runScan(h.ctx);
    await flush();
    expect(api.batches.map((b) => b.body.targets.length)).toEqual([20, 11]);
    api.batches[0].release();
    api.batches[1].release(10);
    const recalls = () => api.calls.filter((c) => c.kind === "recall").map((c) => c.query?.key);
    for (let i = 0; i < 40; i++) {
      for (const g of api.recallGates.splice(0)) g.release();
      await flush(2);
    }
    expect(recalls().length).toBe(10);
    expect(recalls()).not.toContain(zombie);
    expect(h.state().selected).toBe(keyOfUrl(0, 31));
    api.batches[1].release();
    await flush();
    expect(recalls().at(-1)).toBe(zombie);
    expect(api.calls.find((c) => c.query?.key === zombie)?.query?.want).toBe("both");
    await drain(api, done);
    expect(recalls().length).toBe(25);
    expect(new Set(recalls()).size).toBe(25);
    expect(h.state().autoRecalls).toBe(25);
    expect(h.state().selected).toBe(keyOfUrl(0, 31));
  });
});

describe("createApiClient", () => {
  function response(body: string, init: ResponseInit = {}) {
    return new Response(body, { status: 200, ...init });
  }

  it("posts the plan as JSON to the same origin", async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => response(JSON.stringify(planOf(1))));
    const api = createApiClient(fetchFn);
    const p = await api.plan("https://github.com/octocat/haunted-docs", new AbortController().signal);
    expect(p.targets.length).toBe(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("/api/plan");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({ repoUrl: "https://github.com/octocat/haunted-docs" });
  });

  it("turns an error body and Retry-After into an ApiError", async () => {
    const api = createApiClient(async () =>
      response(JSON.stringify({ code: "rate-limited", message: "Too many scans" }), { status: 429, headers: { "retry-after": "90" } }),
    );
    await expect(api.plan("x", new AbortController().signal)).rejects.toMatchObject({ status: 429, code: "rate-limited", message: "Too many scans", retryAfterS: 90 });
  });

  it("reports a network failure as status 0", async () => {
    const api = createApiClient(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(api.plan("x", new AbortController().signal)).rejects.toMatchObject({ status: 0, code: "network" });
  });

  it("reads the check stream to its end after done, and never cancels a stream that ends normally", async () => {
    const log: string[] = [];
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(`${JSON.stringify(findingEvent(keyFor(0)))}\n${JSON.stringify({ type: "done" })}\n`));
        setTimeout(() => {
          log.push("closed");
          c.close();
        }, 10);
      },
      cancel() {
        log.push("cancelled");
      },
    });
    const api = new FakeApi(planOf(1));
    const client = createApiClient(async () => new Response(body, { status: 200 }));
    const h = harness({ plan: api.plan.bind(api), recall: api.recall.bind(api), check: client.check });
    await runScan(h.ctx);
    expect(log).toEqual(["closed"]);
    expect(h.state().phase).toBe("done");
  });

  it("reads check events from NDJSON split across chunks", async () => {
    const text = `${JSON.stringify(findingEvent(keyFor(0)))}\n\n${JSON.stringify({ type: "done" })}\n`;
    const bytes = new TextEncoder().encode(text);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, 7));
        c.enqueue(bytes.slice(7));
        c.close();
      },
    });
    const api = createApiClient(async () => new Response(stream, { status: 200 }));
    const events: CheckEvent[] = [];
    for await (const e of api.check({ scanToken: "t", targets: [] }, new AbortController().signal)) events.push(e);
    expect(events.map((e) => e.type)).toEqual(["finding", "done"]);
  });

  it("rejects an event of an unknown type", async () => {
    const api = createApiClient(async () => response(`{"type":"surprise"}\n`));
    const read = async () => {
      for await (const _e of api.check({ scanToken: "t", targets: [] }, new AbortController().signal)) void _e;
    };
    await expect(read()).rejects.toMatchObject({ code: "bad-response" });
  });

  it("sends the recall query string", async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => response(JSON.stringify(recallBoth(keyFor(0), undefined))));
    await createApiClient(fetchFn).recall({ url: "https://a.example/x?y=1", date: "2019-01-01T00:00:00.000Z", key: "k#", scan: "s", tag: "t", want: "then" }, new AbortController().signal);
    const url = new URL(fetchFn.mock.calls[0][0], "https://app.example");
    expect(url.pathname).toBe("/api/seance");
    expect(Object.fromEntries(url.searchParams)).toEqual({ url: "https://a.example/x?y=1", date: "2019-01-01T00:00:00.000Z", key: "k#", scan: "s", tag: "t", want: "then" });
  });
});
