import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkUrls as coreCheckUrls, type SchedulerLike } from "@link-necromancer/core";
import type {
  CheckOptions,
  CheckTarget,
  FixCandidate,
  Finding,
  HttpClient,
  HttpRequestOptions,
  HttpResponse,
  NecroConfig,
  Ports,
  Runtime,
  Verdict,
  ReasonCode,
} from "@link-necromancer/core/pure";
import type { CheckEvent, CheckRequestTarget } from "../../lib/api-types";
import { LIMITS, WEB_CONFIG } from "../../lib/config";
import { nullBlame } from "../../lib/ports/index";
import { createRateLimiter } from "../../lib/rate-limit";
import { signToken, tagTarget } from "../../lib/scan-token";
import { loadServerConfig } from "../../lib/server-config";
import { createCheckHandler, type CheckDeps } from "../../lib/server/check";
import { findingKey } from "../../lib/wire";

const PAGE = readFileSync(
  join(resolve(dirname(fileURLToPath(import.meta.url)), "../../../../fixtures/web/check"), "alive-page.html"),
  "utf8",
);
const SHA = "0123456789abcdef0123456789abcdef01234567";
const NOW = Date.parse("2025-12-01T12:00:00Z");
const CONFIG = loadServerConfig({ NECRO_SERVER_SECRET: "c".repeat(40), GITHUB_TOKEN: "ghp_checkToken" });
if (!CONFIG.ok) throw new Error("test config must be ok");
const KEYS = CONFIG.keys;
const SID = "sid-check-1";

function token(exp = NOW + LIMITS.tokenTtlMs, keys = KEYS): string {
  return signToken({ v: 1, sid: SID, o: "octocat", r: "haunted-docs", sha: SHA, exp }, keys.token);
}

function target(url: string, linkedAt?: string): CheckRequestTarget {
  const u = new URL(url);
  const fragment = u.hash === "" ? undefined : u.hash.slice(1);
  u.hash = "";
  const key = findingKey(u.href, fragment);
  const t: CheckRequestTarget = { key, url, tag: tagTarget(SID, key, url, linkedAt, KEYS.tag) };
  if (linkedAt !== undefined) t.linkedAt = linkedAt;
  return t;
}

function finding(url: string, verdict: Verdict, reasonCode: ReasonCode, extra: Partial<Finding> = {}): Finding {
  const u = new URL(url);
  const fragment = u.hash === "" ? undefined : u.hash.slice(1);
  u.hash = "";
  return {
    canonicalUrl: u.href,
    fragment,
    occurrences: [],
    verdict,
    reasonCode,
    confidence: 0.9,
    unverified: false,
    evidence: { httpStatus: verdict === "ghost" ? 404 : 200 },
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
    ...extra,
  };
}

function fakePorts(http?: HttpClient, dnsAddress = "93.184.216.34"): Ports {
  return {
    http: http ?? {
      fetch: async () => {
        throw new Error("no network in tests");
      },
    },
    dns: {
      resolve: async () => ({ status: "ok", addresses: [dnsAddress] }),
      resolveNs: async () => [],
    },
    rdap: { lookup: async () => ({ status: "error", message: "offline" }) },
    wayback: { cdxQuery: async () => [], fetchCapture: async () => ({ status: 404, headers: {}, body: "" }) },
    github: {
      graphqlBlame: async () => [],
      repoTree: async () => [],
      resolveRename: async () => {
        throw new Error("offline");
      },
      ownerStatus: async () => "unknown",
    },
    blame: nullBlame,
  };
}

type CheckFn = (targets: CheckTarget[], options: CheckOptions, ports: Ports, runtime?: Runtime) => Promise<Finding[]>;
type ResurrectFn = (f: Finding, ports: Ports, config: NecroConfig, options?: { scheduler?: SchedulerLike; signal?: AbortSignal }) => Promise<FixCandidate[]>;

function deps(overrides: Partial<CheckDeps> = {}): CheckDeps {
  return {
    config: CONFIG,
    limiter: createRateLimiter(10_000, 600_000),
    makePorts: () => fakePorts(),
    now: () => NOW,
    ...overrides,
  };
}

function checkRequest(body: unknown, init: { signal?: AbortSignal; headers?: Record<string, string> } = {}): Request {
  return new Request("https://necro.example/api/check", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": "203.0.113.7", ...init.headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...(init.signal ? { signal: init.signal } : {}),
  });
}

async function events(res: Response): Promise<CheckEvent[]> {
  const text = await res.text();
  return text
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as CheckEvent);
}

const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  vi.useRealTimers();
});

describe("POST /api/check: streaming", () => {
  it("streams one finding per target as it settles, with checkedAt, then done", async () => {
    const slow = "https://slow.example/a";
    const fast = "https://fast.example/b";
    const checkUrls = vi.fn<CheckFn>(async ([t]) => {
      await later(t.url === slow ? 30 : 1);
      return [finding(t.url, "alive", "ok")];
    });
    const res = await createCheckHandler(deps({ checkUrls }))(checkRequest({ scanToken: token(), targets: [target(slow), target(fast)] }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-ndjson");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const ev = await events(res);
    expect(ev.map((e) => e.type)).toEqual(["finding", "finding", "done"]);
    expect(ev[0].type === "finding" && ev[0].key).toBe("https://fast.example/b#");
    expect(ev[1].type === "finding" && ev[1].key).toBe("https://slow.example/a#");
    for (const e of ev) if (e.type === "finding") expect(e.checkedAt).toBe(new Date(NOW).toISOString());
  });

  it("calls checkUrls once per target with one shared Runtime and the séance off", async () => {
    const checkUrls = vi.fn<CheckFn>(async ([t]) => [finding(t.url, "alive", "ok")]);
    await events(
      await createCheckHandler(deps({ checkUrls }))(
        checkRequest({
          scanToken: token(),
          targets: [target("https://a.example/x", "2019-03-12T09:30:00.000Z"), target("https://b.example/y#sec")],
        }),
      ),
    );
    expect(checkUrls).toHaveBeenCalledTimes(2);
    const [first, second] = checkUrls.mock.calls;
    expect(first[0]).toEqual([{ url: "https://a.example/x", linkedAt: new Date("2019-03-12T09:30:00.000Z") }]);
    expect(second[0]).toEqual([{ url: "https://b.example/y#sec" }]);
    expect(first[1]).toEqual({ seance: { enabled: false } });
    const runtime = first[3];
    expect(runtime).toBe(second[3]);
    expect(runtime?.scheduler).toBeDefined();
    expect(runtime?.cache).toBeDefined();
    expect(runtime?.signal).toBeInstanceOf(AbortSignal);
    expect(first[2]).toBe(second[2]);
  });

  it("empties occurrences before streaming a finding", async () => {
    const checkUrls = vi.fn<CheckFn>(async ([t]) => [
      finding(t.url, "alive", "ok", {
        occurrences: [
          {
            url: t.url,
            rawUrl: t.url,
            canonicalUrl: t.url,
            fragment: undefined,
            file: "secret/path.md",
            line: 1,
            col: 1,
            byteRange: { start: 0, end: 1 },
            nodeRange: { start: 0, end: 1 },
            kind: "bare-url",
            linkText: "",
            linkedAt: undefined,
          },
        ],
      }),
    ]);
    const ev = await events(await createCheckHandler(deps({ checkUrls }))(checkRequest({ scanToken: token(), targets: [target("https://a.example/")] })));
    const f = ev.find((e) => e.type === "finding");
    expect(f?.type === "finding" && f.finding.occurrences).toEqual([]);
  });

  it("runs resurrect only for vampire, ghost, zombie and wanderer findings and streams the fixes", async () => {
    const verdicts: [string, Verdict, ReasonCode][] = [
      ["https://v.example/", "vampire", "domain-available"],
      ["https://g.example/", "ghost", "http-404"],
      ["https://z.example/", "zombie", "soft-404"],
      ["https://w.example/", "wanderer", "permanent-redirect"],
      ["https://a.example/", "alive", "ok"],
      ["https://u.example/", "unknown", "http-403"],
    ];
    const byUrl = new Map(verdicts.map(([u, v, r]) => [u, finding(u, v, r)]));
    const checkUrls = vi.fn<CheckFn>(async ([t]) => [byUrl.get(t.url) as Finding]);
    const fix: FixCandidate = { url: "https://web.archive.org/web/2019/https://g.example/", confidence: 0.9, source: "snapshot-pin", autoApply: true };
    const resurrect = vi.fn<ResurrectFn>(async () => [fix]);
    const ev = await events(
      await createCheckHandler(deps({ checkUrls, resurrect }))(
        checkRequest({ scanToken: token(), targets: verdicts.map(([u]) => target(u)) }),
      ),
    );
    expect(resurrect.mock.calls.map((c) => c[0].verdict).sort()).toEqual(["ghost", "vampire", "wanderer", "zombie"]);
    const call = resurrect.mock.calls[0];
    expect(call[2]).toBe(WEB_CONFIG);
    expect(call[3]?.scheduler).toBe(checkUrls.mock.calls[0][3]?.scheduler);
    expect(call[3]?.signal).toBeInstanceOf(AbortSignal);
    const fixes = ev.filter((e) => e.type === "fixes");
    expect(fixes).toHaveLength(4);
    for (const e of fixes) if (e.type === "fixes") expect(e.fixes).toEqual([fix]);
    // Each fixes event follows its finding.
    for (const e of fixes) {
      const fi = ev.findIndex((x) => x.type === "finding" && x.key === e.key);
      expect(fi).toBeGreaterThanOrEqual(0);
      expect(fi).toBeLessThan(ev.indexOf(e));
    }
    expect(ev[ev.length - 1]).toEqual({ type: "done" });
  });

  it("does not run resurrect when the finding already has fixes", async () => {
    const fix: FixCandidate = { url: "https://g.example/new", confidence: 0.98, source: "live-redirect", autoApply: true };
    const checkUrls = vi.fn<CheckFn>(async ([t]) => [finding(t.url, "ghost", "http-404", { fixes: [fix] })]);
    const resurrect = vi.fn<ResurrectFn>(async () => []);
    await events(await createCheckHandler(deps({ checkUrls, resurrect }))(checkRequest({ scanToken: token(), targets: [target("https://g.example/")] })));
    expect(resurrect).not.toHaveBeenCalled();
  });

  it("streams fixes: [] when the fix search fails", async () => {
    const checkUrls = vi.fn<CheckFn>(async ([t]) => [finding(t.url, "ghost", "http-404")]);
    const resurrect = vi.fn<ResurrectFn>(async () => {
      throw new Error("boom");
    });
    const ev = await events(await createCheckHandler(deps({ checkUrls, resurrect }))(checkRequest({ scanToken: token(), targets: [target("https://g.example/")] })));
    expect(ev.find((e) => e.type === "fixes")).toEqual({ type: "fixes", key: "https://g.example/#", fixes: [] });
  });

  it("turns a rejected checkUrls call into unchecked, never a verdict", async () => {
    const checkUrls = vi.fn<CheckFn>(async () => {
      throw new Error("core failed");
    });
    const ev = await events(await createCheckHandler(deps({ checkUrls }))(checkRequest({ scanToken: token(), targets: [target("https://a.example/")] })));
    expect(ev).toEqual([
      { type: "unchecked", key: "https://a.example/#", reason: "time-limit" },
      { type: "done" },
    ]);
  });
});

describe("POST /api/check: deadlines", () => {
  it("streams unchecked for undecided targets at 120 s and fix-timeout for pending fix searches at 200 s", async () => {
    vi.useFakeTimers();
    const hang = <T>(signal: AbortSignal | undefined) =>
      new Promise<T>((_r, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    const checkUrls = vi.fn<CheckFn>(async ([t], _o, _p, runtime) => {
      if (t.url === "https://never.example/") return hang<Finding[]>(runtime?.signal);
      return [finding(t.url, "ghost", "http-404")];
    });
    let fixSignal: AbortSignal | undefined;
    const resurrect = vi.fn<ResurrectFn>(async (_f, _p, _c, options) => {
      fixSignal = options?.signal;
      return hang<FixCandidate[]>(options?.signal);
    });
    const res = await createCheckHandler(deps({ checkUrls, resurrect }))(
      checkRequest({ scanToken: token(), targets: [target("https://never.example/"), target("https://g.example/")] }),
    );
    const body = events(res);
    await vi.advanceTimersByTimeAsync(LIMITS.checkDeadlineMs - 1);
    expect(checkUrls.mock.calls[0][3]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(checkUrls.mock.calls[0][3]?.signal?.aborted).toBe(true);
    expect(fixSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(LIMITS.fixDeadlineMs - LIMITS.checkDeadlineMs);
    expect(fixSignal?.aborted).toBe(true);
    const ev = await body;
    expect(ev.map((e) => e.type)).toEqual(["finding", "unchecked", "fix-timeout", "done"]);
    expect(ev[1]).toEqual({ type: "unchecked", key: "https://never.example/#", reason: "time-limit" });
    expect(ev[2]).toEqual({ type: "fix-timeout", key: "https://g.example/#" });
  });

  it("ignores a finding core resolves as timeout after the decide deadline", async () => {
    vi.useFakeTimers();
    const checkUrls = vi.fn<CheckFn>(
      ([t], _o, _p, runtime) =>
        new Promise((r) => runtime?.signal?.addEventListener("abort", () => r([finding(t.url, "unknown", "timeout")]))),
    );
    const res = await createCheckHandler(deps({ checkUrls }))(checkRequest({ scanToken: token(), targets: [target("https://a.example/")] }));
    const body = events(res);
    await vi.advanceTimersByTimeAsync(LIMITS.checkDeadlineMs + 1);
    expect((await body).map((e) => e.type)).toEqual(["unchecked", "done"]);
  });
});

describe("POST /api/check: validation", () => {
  const handler = (overrides: Partial<CheckDeps> = {}) =>
    createCheckHandler(deps({ checkUrls: vi.fn<CheckFn>(async ([t]) => [finding(t.url, "alive", "ok")]), ...overrides }));

  async function codeOf(res: Response): Promise<[number, string]> {
    return [res.status, ((await res.json()) as { code: string }).code];
  }

  it("rejects a missing, malformed, wrongly signed or expired token with 401", async () => {
    const t = [target("https://a.example/")];
    expect(await codeOf(await handler()(checkRequest({ targets: t })))).toEqual([401, "bad-token"]);
    expect(await codeOf(await handler()(checkRequest({ scanToken: "nope", targets: t })))).toEqual([401, "bad-token"]);
    const other = loadServerConfig({ NECRO_SERVER_SECRET: "d".repeat(40), GITHUB_TOKEN: "x" });
    if (!other.ok) throw new Error("unreachable");
    expect(await codeOf(await handler()(checkRequest({ scanToken: token(undefined, other.keys), targets: t })))).toEqual([401, "bad-token"]);
    expect(await codeOf(await handler()(checkRequest({ scanToken: token(NOW - 1), targets: t })))).toEqual([401, "expired-token"]);
  });

  it("rejects a target whose tag does not verify with 401", async () => {
    const good = target("https://a.example/", "2019-01-01T00:00:00.000Z");
    const cases: CheckRequestTarget[] = [
      { ...good, url: "https://169.254.169.254/latest/meta-data" },
      { ...good, linkedAt: "2020-01-01T00:00:00.000Z" },
      { ...good, key: "https://other.example/#" },
      { ...good, tag: "AAAAAAAAAAAAAAAAAAAAAA" },
    ];
    const checkUrls = vi.fn<CheckFn>(async () => []);
    for (const bad of cases) {
      expect(await codeOf(await handler({ checkUrls })(checkRequest({ scanToken: token(), targets: [good, bad] })))).toEqual([401, "bad-tag"]);
    }
    expect(checkUrls).not.toHaveBeenCalled();
  });

  it("rejects more than 20 targets, a URL over 2,048 characters and a linkedAt that is not ISO 8601 with 400", async () => {
    const many = Array.from({ length: 21 }, (_, i) => target(`https://h${i}.example/`));
    expect(await codeOf(await handler()(checkRequest({ scanToken: token(), targets: many })))).toEqual([400, "too-many-targets"]);
    const long = target(`https://a.example/${"x".repeat(2040)}`);
    expect(await codeOf(await handler()(checkRequest({ scanToken: token(), targets: [long] })))).toEqual([400, "url-too-long"]);
    for (const linkedAt of ["yesterday", "2019-13-01", "1552383000000", "2019-03-12 09:30"]) {
      const t = { ...target("https://a.example/"), linkedAt };
      expect(await codeOf(await handler()(checkRequest({ scanToken: token(), targets: [t] })))).toEqual([400, "invalid-date"]);
    }
  });

  it("accepts the ISO 8601 date forms the plan sends", async () => {
    for (const linkedAt of ["2019-03-12T09:30:00.000Z", "2019-03-12T09:30:00Z", "2019-03-12"]) {
      const res = await handler()(checkRequest({ scanToken: token(), targets: [target("https://a.example/", linkedAt)] }));
      expect(res.status).toBe(200);
      await res.text();
    }
  });

  it("rejects a body over 32 KB with 400", async () => {
    const res = await handler()(checkRequest({ scanToken: token(), targets: [target("https://a.example/")], pad: "x".repeat(33 * 1024) }));
    expect(res.status).toBe(400);
  });

  it("rejects malformed targets with 400", async () => {
    for (const targets of ["x", [{ url: "https://a.example/" }], [{ key: 1, url: "u", tag: "t" }], []]) {
      expect((await handler()(checkRequest({ scanToken: token(), targets }))).status).toBe(400);
    }
  });

  it("accepts 160 requests per IP per 10 minutes, then answers 429", async () => {
    const h = handler({ limiter: createRateLimiter(...LIMITS.rate.check, { now: () => NOW }) });
    for (let i = 0; i < 160; i++) {
      const res = await h(checkRequest({ scanToken: "x", targets: [] }));
      expect(res.status).not.toBe(429);
    }
    const res = await h(checkRequest({ scanToken: "x", targets: [] }));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("answers 503 misconfigured, 405 and 403 before anything else", async () => {
    const off = loadServerConfig({});
    expect((await handler({ config: off })(checkRequest({}))).status).toBe(503);
    expect((await handler()(new Request("https://necro.example/api/check", { method: "GET" }))).status).toBe(405);
    expect((await handler()(checkRequest({}, { headers: { origin: "https://evil.example" } }))).status).toBe(403);
  });
});

describe("POST /api/check: with real core checks", () => {
  interface Seen {
    url: string;
    options: HttpRequestOptions;
  }

  function routedHttp(route: (url: string) => { status: number; headers?: Record<string, string>; body?: string } | "hang") {
    const seen: Seen[] = [];
    const http: HttpClient = {
      async fetch(url, options): Promise<HttpResponse> {
        seen.push({ url, options });
        const r = route(url);
        if (r === "hang") {
          return new Promise((_resolve, reject) => {
            options.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          });
        }
        const body = r.body ?? "";
        return {
          status: r.status,
          headers: { "content-type": "text/html; charset=utf-8", ...r.headers },
          bodyText: async () => body,
          bodyBuffer: async () => Buffer.from(body),
        };
      },
    };
    return { http, seen };
  }

  it("decides a live page as alive through the injected ports", async () => {
    // Core never fetches reserved names (example.*, .test), so this test uses a page with a lasting owner.
    const { http } = routedHttp((url) => (url === "https://www.rfc-editor.org/rfc/rfc2606.html" ? { status: 200, body: PAGE } : { status: 404, body: "Not found" }));
    const ev = await events(
      await createCheckHandler(deps({ checkUrls: coreCheckUrls, makePorts: () => fakePorts(http) }))(
        checkRequest({ scanToken: token(), targets: [target("https://www.rfc-editor.org/rfc/rfc2606.html")] }),
      ),
    );
    const f = ev.find((e) => e.type === "finding");
    expect(f?.type === "finding" && [f.finding.verdict, f.finding.reasonCode]).toEqual(["alive", "ok"]);
  });

  it("gives unknown/skipped for a link to an internal address, with no connection", async () => {
    const { http, seen } = routedHttp(() => ({ status: 200, body: PAGE }));
    const ev = await events(
      await createCheckHandler(deps({ checkUrls: coreCheckUrls, makePorts: () => fakePorts(http, "10.0.0.7") }))(
        checkRequest({ scanToken: token(), targets: [target("https://intranet.example/admin")] }),
      ),
    );
    const f = ev.find((e) => e.type === "finding");
    expect(f?.type === "finding" && [f.finding.verdict, f.finding.reasonCode]).toEqual(["unknown", "skipped"]);
    expect(seen).toHaveLength(0);
  });

  it("refuses a redirect to 169.254.169.254 without connecting to it", async () => {
    const { http, seen } = routedHttp((url) =>
      url.startsWith("https://hop.example/") ? { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } } : { status: 200, body: "metadata" },
    );
    const ev = await events(
      await createCheckHandler(deps({ checkUrls: coreCheckUrls, makePorts: () => fakePorts(http) }))(
        checkRequest({ scanToken: token(), targets: [target("https://hop.example/start")] }),
      ),
    );
    expect(seen.some((s) => s.url.includes("169.254.169.254"))).toBe(false);
    const f = ev.find((e) => e.type === "finding");
    expect(f?.type === "finding" && f.finding.verdict).toBe("unknown");
  });

  it("aborts core's signal and stops outbound calls when the request is aborted", async () => {
    const { http, seen } = routedHttp(() => "hang");
    const controller = new AbortController();
    const res = await createCheckHandler(deps({ checkUrls: coreCheckUrls, makePorts: () => fakePorts(http) }))(
      checkRequest({ scanToken: token(), targets: [target("https://slow.example/a")] }, { signal: controller.signal }),
    );
    const reader = res.body?.getReader();
    for (let i = 0; i < 50 && seen.length === 0; i++) await later(5);
    expect(seen.length).toBeGreaterThan(0);
    controller.abort();
    await later(20);
    expect(seen.every((s) => s.options.signal?.aborted === true)).toBe(true);
    const count = seen.length;
    await later(50);
    expect(seen.length).toBe(count);
    await reader?.cancel().catch(() => undefined);
  });
});
