import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runSeance as coreRunSeance, type SchedulerLike } from "@link-necromancer/core";
import type { CdxCapture, HttpClient, HttpResponse, Ports, SeanceConfig, SeanceResult, WaybackClient } from "@link-necromancer/core/pure";
import { resetWaybackSlotForTesting } from "@link-necromancer/core/testing";
import type { ArchiveFacts, RecallResponse, ThenRecall } from "../../lib/api-types";
import { LIMITS, WEB_CONFIG } from "../../lib/config";
import { nullBlame } from "../../lib/ports/index";
import { createRateLimiter } from "../../lib/rate-limit";
import { signToken, tagTarget } from "../../lib/scan-token";
import { loadServerConfig } from "../../lib/server-config";
import { createSeanceHandler, type SeanceDeps } from "../../lib/server/seance";

const WAYBACK = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../fixtures/web/wayback");
const CAPTURE = readFileSync(join(WAYBACK, "capture-guide-2019.html"), "utf8");
const LIVE = readFileSync(join(WAYBACK, "live-guide-2025.html"), "utf8");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const NOW = Date.parse("2025-12-01T12:00:00Z");
const CONFIG = loadServerConfig({ NECRO_SERVER_SECRET: "e".repeat(40), GITHUB_TOKEN: "ghp_seanceToken" });
if (!CONFIG.ok) throw new Error("test config must be ok");
const KEYS = CONFIG.keys;
const SID = "sid-seance-1";
// Core never fetches reserved names (example.*, .test), so the real-core test needs a host with a lasting owner.
const URL_ = "https://www.rfc-editor.org/rfc/rfc2606.html";
const KEY = "https://www.rfc-editor.org/rfc/rfc2606.html#";
const DATE = "2019-03-12T09:30:00.000Z";

function token(exp = NOW + LIMITS.tokenTtlMs): string {
  return signToken({ v: 1, sid: SID, o: "octocat", r: "haunted-docs", sha: SHA, exp }, KEYS.token);
}

interface Query {
  url: string;
  date: string;
  key: string;
  scan: string;
  tag: string;
  want: string;
}

function query(overrides: Partial<Query> = {}): Query {
  return { url: URL_, date: DATE, key: KEY, scan: token(), tag: tagTarget(SID, KEY, URL_, DATE, KEYS.tag), want: "both", ...overrides };
}

function seanceRequest(q: Partial<Query> | Query = query(), init: { signal?: AbortSignal; headers?: Record<string, string>; method?: string } = {}) {
  const params = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => typeof e[1] === "string"));
  return new Request(`https://necro.example/api/seance?${params.toString()}`, {
    method: init.method ?? "GET",
    headers: { "x-real-ip": "203.0.113.5", ...init.headers },
    ...(init.signal ? { signal: init.signal } : {}),
  });
}

function fakeWayback(rows: CdxCapture[] = []): WaybackClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async cdxQuery(_url, options) {
      calls.push(`cdx ${options.sort ?? ""}`);
      return rows;
    },
    async fetchCapture(ts) {
      calls.push(`capture ${ts}`);
      return { status: 200, headers: {}, body: CAPTURE };
    },
  };
}

function fakePorts(overrides: Partial<Ports> = {}): Ports {
  return {
    http: {
      fetch: async () => {
        throw new Error("no network in tests");
      },
    },
    dns: { resolve: async () => ({ status: "ok", addresses: ["93.184.216.34"] }), resolveNs: async () => [] },
    rdap: { lookup: async () => ({ status: "error", message: "offline" }) },
    wayback: fakeWayback(),
    github: {
      graphqlBlame: async () => [],
      repoTree: async () => [],
      resolveRename: async () => ({ owner: "o", repo: "r" }),
      ownerStatus: async () => "unknown",
    },
    blame: nullBlame,
    ...overrides,
  };
}

type RunSeanceFn = (
  url: string,
  linkedAt: Date,
  ports: Pick<Ports, "http" | "dns" | "wayback">,
  config: SeanceConfig,
  runtime?: { scheduler?: SchedulerLike; signal?: AbortSignal },
) => Promise<SeanceResult>;
type RecallThenFn = (url: string, linkedAt: Date, wayback: WaybackClient, signal?: AbortSignal) => Promise<ThenRecall>;
type NewestFn = (url: string, wayback: WaybackClient, signal?: AbortSignal) => Promise<ArchiveFacts>;

const RAN: SeanceResult = {
  ran: true,
  evidence: {
    snapshotTimestamp: "20190304101010",
    snapshotUrl: `https://web.archive.org/web/20190304101010id_/${URL_}`,
    drift: 0.84,
    liveText: "now text",
    archiveText: "then text",
    wordDiff: "",
  },
};

function deps(overrides: Partial<SeanceDeps> = {}): SeanceDeps {
  return {
    config: CONFIG,
    limiter: createRateLimiter(10_000, 600_000),
    makePorts: () => fakePorts(),
    now: () => NOW,
    runSeance: vi.fn<RunSeanceFn>(async () => RAN),
    recallThen: vi.fn<RecallThenFn>(async () => ({ ran: false })),
    newestCapture: vi.fn<NewestFn>(async () => ({ status: "ok", newest: { timestamp: "20230510120000", status: 404 } })),
    ...overrides,
  };
}

async function recall(d: SeanceDeps, req: Request = seanceRequest()): Promise<{ status: number; body: RecallResponse; res: Response }> {
  const res = await createSeanceHandler(d)(req);
  return { status: res.status, body: (await res.json()) as RecallResponse, res };
}

afterEach(() => {
  vi.useRealTimers();
  resetWaybackSlotForTesting();
});

describe("GET /api/seance: modes", () => {
  it("asks the archive for the address without its #fragment, so fragment links get a Last archived date", async () => {
    const url = `${URL_}#section-3`;
    const key = `${URL_}#section-3`;
    const d = deps();
    const q = query({ url, key, tag: tagTarget(SID, key, url, DATE, KEYS.tag) });
    const { status, body } = await recall(d, seanceRequest(q));
    expect(status).toBe(200);
    expect(body.archive).toEqual({ status: "ok", newest: { timestamp: "20230510120000", status: 404 } });
    expect(vi.mocked(d.newestCapture as NewestFn).mock.calls[0][0]).toBe(URL_);
    expect(vi.mocked(d.runSeance as RunSeanceFn).mock.calls[0][0]).toBe(URL_);
    const t = deps();
    await recall(t, seanceRequest({ ...q, want: "then" }));
    expect(vi.mocked(t.recallThen as RecallThenFn).mock.calls[0][0]).toBe(URL_);
    expect(vi.mocked(t.newestCapture as NewestFn).mock.calls[0][0]).toBe(URL_);
  });
  it("want=both runs core runSeance with the link date and the web séance config, plus the newest capture", async () => {
    const d = deps();
    const { status, body, res } = await recall(d);
    expect(status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual({
      key: KEY,
      want: "both",
      seance: RAN,
      archive: { status: "ok", newest: { timestamp: "20230510120000", status: 404 } },
    });
    const run = vi.mocked(d.runSeance as RunSeanceFn);
    expect(run).toHaveBeenCalledTimes(1);
    const [url, linkedAt, , config, runtime] = run.mock.calls[0];
    expect(url).toBe(URL_);
    expect(linkedAt).toEqual(new Date(DATE));
    expect(config).toBe(WEB_CONFIG.seance);
    expect(runtime?.signal).toBeInstanceOf(AbortSignal);
    expect(runtime?.scheduler).toBeDefined();
    expect(d.recallThen).not.toHaveBeenCalled();
    expect(d.newestCapture).toHaveBeenCalledTimes(1);
  });

  it("want=then runs the then-only recall and never runSeance", async () => {
    const then: ThenRecall = { ran: true, snapshotTimestamp: "20190304101010", snapshotUrl: "https://web.archive.org/web/x", archiveText: "then" };
    const d = deps({ recallThen: vi.fn<RecallThenFn>(async () => then) });
    const { body } = await recall(d, seanceRequest(query({ want: "then" })));
    expect(body).toEqual({
      key: KEY,
      want: "then",
      then,
      archive: { status: "ok", newest: { timestamp: "20230510120000", status: 404 } },
    });
    expect(d.runSeance).not.toHaveBeenCalled();
    const [url, linkedAt] = vi.mocked(d.recallThen as RecallThenFn).mock.calls[0];
    expect([url, linkedAt]).toEqual([URL_, new Date(DATE)]);
    expect(d.newestCapture).toHaveBeenCalledTimes(1);
  });

  it("passes an unavailable newest-capture answer through", async () => {
    const d = deps({ newestCapture: vi.fn<NewestFn>(async () => ({ status: "unavailable" })) });
    const { body } = await recall(d);
    expect(body.archive).toEqual({ status: "unavailable" });
    expect(body.reason).toBeUndefined();
  });

  it("answers ran: false with archive-unavailable when the then-only recall fails", async () => {
    const d = deps({
      recallThen: vi.fn<RecallThenFn>(async () => {
        throw new Error("CDX 503");
      }),
    });
    const { status, body } = await recall(d, seanceRequest(query({ want: "then" })));
    expect(status).toBe(200);
    expect(body).toEqual({ key: KEY, want: "then", then: { ran: false }, archive: { status: "unavailable" }, reason: "archive-unavailable" });
  });

  it("answers ran: false with archive-unavailable when runSeance fails", async () => {
    const d = deps({
      runSeance: vi.fn<RunSeanceFn>(async () => {
        throw new Error("CDX 503");
      }),
    });
    const { status, body } = await recall(d);
    expect(status).toBe(200);
    expect(body).toEqual({ key: KEY, want: "both", seance: { ran: false }, archive: { status: "unavailable" }, reason: "archive-unavailable" });
    expect(d.newestCapture).not.toHaveBeenCalled();
  });

  it("answers ran: false with archive-unavailable at the 60 s deadline for want=then", async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | undefined;
    const d = deps({
      recallThen: vi.fn<RecallThenFn>(
        (_u, _l, _w, signal) =>
          new Promise<ThenRecall>(() => {
            seen = signal;
          }),
      ),
    });
    const pending = createSeanceHandler(d)(seanceRequest(query({ want: "then" })));
    await vi.advanceTimersByTimeAsync(LIMITS.recallDeadlineMs + 1);
    const res = await pending;
    expect(seen?.aborted).toBe(true);
    expect(await res.json()).toEqual({ key: KEY, want: "then", then: { ran: false }, archive: { status: "unavailable" }, reason: "archive-unavailable" });
  });

  it("answers ran: false with archive-unavailable at the 60 s deadline", async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | undefined;
    const d = deps({
      runSeance: vi.fn<RunSeanceFn>(
        (_u, _l, _p, _c, runtime) =>
          new Promise<SeanceResult>(() => {
            seen = runtime?.signal;
          }),
      ),
    });
    const pending = createSeanceHandler(d)(seanceRequest());
    await vi.advanceTimersByTimeAsync(LIMITS.recallDeadlineMs - 1);
    expect(seen?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    const res = await pending;
    expect(seen?.aborted).toBe(true);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      key: KEY,
      want: "both",
      seance: { ran: false },
      archive: { status: "unavailable" },
      reason: "archive-unavailable",
    });
    expect(d.newestCapture).not.toHaveBeenCalled();
  });

  it("keeps a plain ran: false (no usable capture) apart from an archive failure", async () => {
    const d = deps({ runSeance: vi.fn<RunSeanceFn>(async () => ({ ran: false })) });
    const { body } = await recall(d);
    expect(body.seance).toEqual({ ran: false });
    expect(body.reason).toBeUndefined();
    expect(body.archive.status).toBe("ok");
  });

  it("aborts the work signal when the request is aborted", async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const d = deps({
      runSeance: vi.fn<RunSeanceFn>(
        (_u, _l, _p, _c, runtime) =>
          new Promise<SeanceResult>(() => {
            seen = runtime?.signal;
            controller.abort();
          }),
      ),
    });
    const res = await createSeanceHandler(d)(seanceRequest(query(), { signal: controller.signal }));
    expect(seen?.aborted).toBe(true);
    expect(((await res.json()) as RecallResponse).reason).toBe("archive-unavailable");
  });
});

describe("GET /api/seance: trust checks", () => {
  async function codeOf(res: Response): Promise<[number, string]> {
    return [res.status, ((await res.json()) as { code: string }).code];
  }

  it("binds the tag to the key, URL and date", async () => {
    const d = deps();
    const h = createSeanceHandler(d);
    expect(await codeOf(await h(seanceRequest(query({ url: "https://evil.example/x" }))))).toEqual([401, "bad-tag"]);
    expect(await codeOf(await h(seanceRequest(query({ date: "2020-01-01T00:00:00.000Z" }))))).toEqual([401, "bad-tag"]);
    expect(await codeOf(await h(seanceRequest(query({ key: "https://evil.example/x#" }))))).toEqual([401, "bad-tag"]);
    expect(await codeOf(await h(seanceRequest(query({ tag: "AAAAAAAAAAAAAAAAAAAAAA" }))))).toEqual([401, "bad-tag"]);
    expect(d.runSeance).not.toHaveBeenCalled();
    expect(d.newestCapture).not.toHaveBeenCalled();
  });

  it("does not let want change a trust decision", async () => {
    const h = createSeanceHandler(deps());
    expect((await h(seanceRequest(query({ want: "then" })))).status).toBe(200);
    expect(await codeOf(await h(seanceRequest(query({ want: "live" }))))).toEqual([400, "invalid-request"]);
  });

  it("rejects a missing, bad or expired token with 401", async () => {
    const h = createSeanceHandler(deps());
    const { scan: _scan, ...noScan } = query();
    void _scan;
    expect(await codeOf(await h(seanceRequest(noScan)))).toEqual([401, "bad-token"]);
    expect(await codeOf(await h(seanceRequest(query({ scan: "x.y" }))))).toEqual([401, "bad-token"]);
    expect(await codeOf(await h(seanceRequest(query({ scan: token(NOW - 1) }))))).toEqual([401, "expired-token"]);
  });

  it("rejects missing fields, a long or non-http URL and a bad date with 400", async () => {
    const h = createSeanceHandler(deps());
    const { url: _u, ...noUrl } = query();
    void _u;
    expect((await h(seanceRequest(noUrl))).status).toBe(400);
    expect(await codeOf(await h(seanceRequest(query({ url: `https://a.example/${"x".repeat(2050)}` }))))).toEqual([400, "url-too-long"]);
    expect(await codeOf(await h(seanceRequest(query({ url: "file:///etc/passwd" }))))).toEqual([400, "invalid-url"]);
    expect(await codeOf(await h(seanceRequest(query({ date: "last year" }))))).toEqual([400, "invalid-date"]);
  });

  it("accepts 90 requests per IP per 10 minutes, then answers 429", async () => {
    const h = createSeanceHandler(deps({ limiter: createRateLimiter(...LIMITS.rate.seance, { now: () => NOW }) }));
    for (let i = 0; i < 90; i++) expect((await h(seanceRequest())).status).toBe(200);
    const res = await h(seanceRequest());
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("answers 405, 403 and 503 misconfigured through the guard", async () => {
    expect((await createSeanceHandler(deps())(seanceRequest(query(), { method: "POST", headers: { "content-type": "application/json" } }))).status).toBe(405);
    expect((await createSeanceHandler(deps())(seanceRequest(query(), { headers: { origin: "https://evil.example" } }))).status).toBe(403);
    expect((await createSeanceHandler(deps({ config: loadServerConfig({}) }))(seanceRequest())).status).toBe(503);
  });
});

describe("GET /api/seance: with real core functions", () => {
  it("compares the archived capture with the live page through the injected ports", async () => {
    const http: HttpClient = {
      async fetch(url): Promise<HttpResponse> {
        expect(url).toBe(URL_);
        return { status: 200, headers: { "content-type": "text/html" }, bodyText: async () => LIVE, bodyBuffer: async () => Buffer.from(LIVE) };
      },
    };
    const wayback = fakeWayback([{ timestamp: "20190304101010", status: 200, url: URL_ }]);
    const d: SeanceDeps = {
      config: CONFIG,
      limiter: createRateLimiter(10_000, 600_000),
      makePorts: () => fakePorts({ http, wayback }),
      now: () => NOW,
      runSeance: coreRunSeance,
    };
    const { body } = await recall(d);
    expect(body.seance?.ran).toBe(true);
    expect(body.seance?.evidence?.archiveText).toContain("Install the toolkit");
    expect(body.seance?.evidence?.liveText).toContain("This product has been retired");
    expect(body.archive).toEqual({ status: "ok", newest: { timestamp: "20190304101010", status: 200 } });
  });

  it("makes no live request for want=then", async () => {
    const live: string[] = [];
    const http: HttpClient = {
      async fetch(url): Promise<HttpResponse> {
        live.push(url);
        throw new Error("no live fetch expected");
      },
    };
    const wayback = fakeWayback([{ timestamp: "20190304101010", status: 200, url: URL_ }]);
    const d: SeanceDeps = {
      config: CONFIG,
      limiter: createRateLimiter(10_000, 600_000),
      makePorts: () => fakePorts({ http, wayback }),
      now: () => NOW,
    };
    const { body } = await recall(d, seanceRequest(query({ want: "then" })));
    expect(live).toEqual([]);
    expect(body.then?.ran).toBe(true);
    expect(wayback.calls).toEqual(["cdx closest", "capture 20190304101010", "cdx newest"]);
  });
});
