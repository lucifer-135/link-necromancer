import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckEvent, CheckRequest, PlanResponse, RecallQuery, RecallResponse } from "../../lib/api-types";
import { ApiError, createApiClient, type ScanApi } from "../../lib/scan/api-client";
import { resumeScan, runScan, type ScanContext } from "../../lib/scan/controller";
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

function findingEvent(key: string, status = 404): CheckEvent {
  const url = key.slice(0, -1);
  return {
    type: "finding",
    key,
    finding: wire(finding({ canonicalUrl: url, verdict: status === 200 ? "alive" : "ghost", reasonCode: status === 200 ? "ok" : "http-404", evidence: { httpStatus: status } })),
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
  it("plans, checks batches one at a time with at most 20 targets and 4 per host, then recalls", async () => {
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
    expect(h.state().entries.size).toBe(45);
    expect(h.state().phase).toBe("done");
    const recalls = api.calls.filter((c) => c.kind === "recall");
    expect(recalls.length).toBe(25);
    expect(recalls[0].query).toMatchObject({ want: "then", scan: "token", tag: "tag", date: "2018-01-01T00:00:00.000Z" });
    // Recalls come after every check.
    const lastCheck = api.calls.map((c) => c.kind).lastIndexOf("check");
    expect(api.calls.findIndex((c) => c.kind === "recall")).toBeGreaterThan(lastCheck);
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
    expect(h.state().entries.size).toBe(20);
  });

  it("shows the rate-limited state with the wait from Retry-After", async () => {
    const h = harness(new FakeApi(new ApiError(429, "rate-limited", "Too many scans", 120)));
    await runScan(h.ctx);
    expect(h.state()).toMatchObject({ phase: "rate-limited", error: { code: "rate-limited", retryAfterS: 120 } });
  });

  it("runs the selected row's recall between batches during the check pass", async () => {
    let h: ReturnType<typeof harness> | undefined;
    const api = new FakeApi(planOf(25), (body, call) => {
      if (call === 1) queueMicrotask(() => h?.ctx.dispatch({ type: "selected", key: keyFor(3) }));
      return allDecided(body, call);
    });
    h = harness(api);
    await runScan(h.ctx);
    const kinds = api.calls.map((c) => (c.kind === "recall" ? `recall:${c.query?.key}` : c.kind));
    expect(kinds.slice(0, 4)).toEqual(["plan", "check", `recall:${keyFor(3)}`, "check"]);
    expect(kinds.filter((k) => k === `recall:${keyFor(3)}`).length).toBe(1);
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
    expect(decided.size).toBe(20);
    const resumed = new AbortController();
    const before = api.calls.length;
    await resumeScan({ ...h.ctx, signal: resumed.signal });
    const later = api.calls.slice(before);
    expect(later.some((c) => c.kind === "plan")).toBe(false);
    const sent = later.filter((c) => c.kind === "check").flatMap((c) => c.body?.targets.map((t) => t.key) ?? []);
    expect(sent.length).toBe(10);
    for (const k of sent) expect(decided.has(k)).toBe(false);
    expect(h.state().entries.size).toBe(30);
    expect(h.state().phase).toBe("done");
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
