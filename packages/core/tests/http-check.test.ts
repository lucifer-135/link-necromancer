/**
 * Tests for src/check/http-check.ts: HTTP GET, retry policy, status dispatch,
 * and redirect-chain classification. All offline via in-test port stubs.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  DEFAULT_USER_AGENT,
  classifyNetworkError,
  httpCheck,
  parseRetryAfter,
} from "../src/check/http-check.js";
import type { HttpCheckOptions } from "../src/check/http-check.js";
import { resolveCandidates } from "../src/check/precedence.js";
import { makeMockDnsResolver } from "../src/ports/mocks/dns.js";
import type { HttpClient, HttpRequestOptions, HttpResponse } from "../src/ports/http.js";

// ── Test doubles ──────────────────────────────────────────────────────────────

type Step = { status: number; headers?: Record<string, string>; body?: string } | { error: unknown };

/**
 * Scripted HttpClient: each URL has a queue of steps; the last step repeats
 * once the queue is drained. Records every call.
 */
function scriptedHttp(routes: Record<string, Step[]>) {
  const queues = new Map(Object.entries(routes).map(([u, s]) => [u, [...s]]));
  const calls: Array<{ url: string; options: HttpRequestOptions }> = [];
  const client: HttpClient = {
    async fetch(url, options): Promise<HttpResponse> {
      calls.push({ url, options });
      const queue = queues.get(url);
      if (!queue || queue.length === 0) throw new Error(`unexpected fetch: ${url}`);
      const step = queue.length > 1 ? queue.shift()! : queue[0]!;
      if ("error" in step) throw step.error;
      const body = step.body ?? "";
      return {
        status: step.status,
        headers: step.headers ?? {},
        bodyText: async () => body,
        bodyBuffer: async () => Buffer.from(body, "utf8"),
      };
    },
  };
  return { client, calls };
}

function trackingScheduler() {
  let active = 0;
  return {
    active: () => active,
    async run<T>(_host: string, fn: () => Promise<T>): Promise<T> {
      active++;
      try {
        return await fn();
      } finally {
        active--;
      }
    },
  };
}

const dns = makeMockDnsResolver({ status: "ok", addresses: ["93.184.216.34"] });

function setup(routes: Record<string, Step[]>, extra: Partial<HttpCheckOptions> = {}) {
  const http = scriptedHttp(routes);
  const scheduler = trackingScheduler();
  const sleeps: number[] = [];
  const activeDuringSleep: number[] = [];
  const options: HttpCheckOptions = {
    sleep: async (ms) => {
      sleeps.push(ms);
      activeDuringSleep.push(scheduler.active());
    },
    now: () => Date.parse("2024-01-01T00:00:00Z"),
    ...extra,
  };
  const run = (url: string) => httpCheck(url, { http: http.client, dns }, scheduler, options);
  return { run, calls: http.calls, sleeps, activeDuringSleep };
}

function errWithCode(code: string, message = code): Error {
  return Object.assign(new Error(message), { code });
}

function timeoutError(): Error {
  return new DOMException("The operation was aborted due to timeout", "TimeoutError");
}

const U = "https://docs.acme.dev/guide/start";

// ── Request shape ─────────────────────────────────────────────────────────────

describe("httpCheck: request", () => {
  it("sends GET with User-Agent, redirect manual, a timeout signal and approvedIps", async () => {
    const { run, calls } = setup({ [U]: [{ status: 200, body: "<p>hi</p>" }] });
    await run(U);
    expect(calls).toHaveLength(1);
    const opts = calls[0]!.options;
    expect(opts.method).toBe("GET");
    expect(opts.redirect).toBe("manual");
    expect(opts.headers?.["User-Agent"]).toBe(DEFAULT_USER_AGENT);
    expect(opts.signal).toBeInstanceOf(AbortSignal);
    expect(opts.approvedIps).toEqual(["93.184.216.34"]);
  });

  it("default User-Agent is LinkNecromancer/<version> with no URL", () => {
    expect(DEFAULT_USER_AGENT).toMatch(/^LinkNecromancer\/\d+\.\d+\.\d+$/);
  });

  it("the module no longer exports a project URL", async () => {
    const mod: Record<string, unknown> = await import("../src/check/http-check.js");
    expect("PROJECT_URL" in mod).toBe(false);
  });

  it("a caller-supplied User-Agent replaces the default on every hop", async () => {
    const ua = "LinkNecromancer/0.0.1 (+https://example.org/my-fork)";
    const { run, calls } = setup(
      {
        "https://docs.acme.dev/a": [{ status: 301, headers: { location: "/b" } }],
        "https://docs.acme.dev/b": [{ status: 200 }],
      },
      { userAgent: ua },
    );
    await run("https://docs.acme.dev/a");
    expect(calls.map((c) => c.options.headers?.["User-Agent"])).toEqual([ua, ua]);
  });

  it("gives every hop its own timeout signal", async () => {
    const { run, calls } = setup({
      "https://docs.acme.dev/a": [{ status: 301, headers: { location: "/b" } }],
      "https://docs.acme.dev/b": [{ status: 200 }],
    });
    await run("https://docs.acme.dev/a");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.options.signal).not.toBe(calls[1]!.options.signal);
  });

  it("buffers the final 200 body and caps it at maxBodyBytes", async () => {
    const { run } = setup({ [U]: [{ status: 200, body: "x".repeat(50) }] }, { maxBodyBytes: 10 });
    const r = await run(U);
    expect(r.body?.length).toBe(10);
  });

  it("default body cap is 2 MB", async () => {
    const big = "y".repeat(2 * 1024 * 1024 + 100);
    const { run } = setup({ [U]: [{ status: 200, body: big }] });
    const r = await run(U);
    expect(r.body?.length).toBe(2 * 1024 * 1024);
  });
});

// ── Non-redirect status dispatch ──────────────────────────────────────────────

describe("httpCheck: status dispatch", () => {
  it("200 has no candidates, continues to page checks, and resolves alive/ok", async () => {
    const { run } = setup({ [U]: [{ status: 200, body: "ok" }] });
    const r = await run(U);
    expect(r.candidates).toEqual([]);
    expect(r.continueToPageChecks).toBe(true);
    expect(r.finalUrl).toBe(U);
    expect(r.evidence.httpStatus).toBe(200);
    expect(r.body?.toString()).toBe("ok");
    expect(resolveCandidates(r.candidates)).toMatchObject({ verdict: "alive", reasonCode: "ok" });
  });

  it.each([
    [404, "http-404"],
    [410, "http-410"],
  ] as const)("%i -> ghost/%s confidence 1.0 without retry", async (status, code) => {
    const { run, calls } = setup({ [U]: [{ status }] });
    const r = await run(U);
    expect(r.candidates).toEqual([{ verdict: "ghost", reasonCode: code, confidence: 1 }]);
    expect(r.continueToPageChecks).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it.each([
    [403, "http-403"],
    [429, "http-429"],
    [999, "http-999"],
    [500, "http-5xx"],
    [503, "http-5xx"],
    [599, "http-5xx"],
  ] as const)("%i -> unknown/%s confidence 0 after 3 attempts", async (status, code) => {
    const { run, calls } = setup({ [U]: [{ status }] });
    const r = await run(U);
    expect(r.candidates).toEqual([{ verdict: "unknown", reasonCode: code, confidence: 0 }]);
    expect(r.attempts).toBe(3);
    expect(calls).toHaveLength(3);
    expect(r.evidence.httpStatus).toBe(status);
  });

  it.each([201, 204, 400, 401, 418, 451])("unlisted status %i -> unknown/skipped", async (status) => {
    const { run } = setup({ [U]: [{ status }] });
    const r = await run(U);
    expect(r.candidates).toEqual([{ verdict: "unknown", reasonCode: "skipped", confidence: 0 }]);
    expect(r.continueToPageChecks).toBe(false);
  });

  it("3xx without Location -> unknown/skipped", async () => {
    const { run } = setup({ [U]: [{ status: 304 }] });
    const r = await run(U);
    expect(r.candidates).toEqual([{ verdict: "unknown", reasonCode: "skipped", confidence: 0 }]);
  });
});

// ── Network errors ────────────────────────────────────────────────────────────

describe("httpCheck: network errors", () => {
  it("timeout on every attempt -> unknown/timeout after 3 attempts", async () => {
    const { run, calls } = setup({ [U]: [{ error: timeoutError() }] });
    const r = await run(U);
    expect(r.candidates).toEqual([{ verdict: "unknown", reasonCode: "timeout", confidence: 0 }]);
    expect(calls).toHaveLength(3);
  });

  it("undici connect timeout code counts as timeout", async () => {
    const { run } = setup({ [U]: [{ error: errWithCode("UND_ERR_CONNECT_TIMEOUT") }] });
    const r = await run(U);
    expect(r.candidates[0]?.reasonCode).toBe("timeout");
  });

  it("timeout then 200 -> alive after 2 attempts", async () => {
    const { run } = setup({ [U]: [{ error: timeoutError() }, { status: 200 }] });
    const r = await run(U);
    expect(r.candidates).toEqual([]);
    expect(r.attempts).toBe(2);
  });

  it("ECONNREFUSED (nested in cause) on every attempt -> ghost/connection-refused 0.8 after 3 attempts", async () => {
    const err = new TypeError("fetch failed", { cause: errWithCode("ECONNREFUSED") });
    const { run, calls, sleeps, activeDuringSleep } = setup({ [U]: [{ error: err }] });
    const r = await run(U);
    expect(r.candidates).toEqual([
      { verdict: "ghost", reasonCode: "connection-refused", confidence: 0.8 },
    ]);
    expect(r.attempts).toBe(3);
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([1000, 2000]);
    expect(activeDuringSleep).toEqual([0, 0]);
  });

  it("connection refused then 200 -> alive after 2 attempts", async () => {
    const refused = errWithCode("ECONNREFUSED");
    const { run } = setup({ [U]: [{ error: refused }, { status: 200 }] });
    const r = await run(U);
    expect(r.candidates).toEqual([]);
    expect(r.attempts).toBe(2);
  });

  it("timeout then refused twice -> unknown/timeout, not ghost", async () => {
    const refused = errWithCode("ECONNREFUSED");
    const { run } = setup({ [U]: [{ error: timeoutError() }, { error: refused }, { error: refused }] });
    const r = await run(U);
    expect(r.attempts).toBe(3);
    expect(r.candidates).toEqual([{ verdict: "unknown", reasonCode: "timeout", confidence: 0 }]);
  });

  it("503 then refused twice -> unknown/http-5xx, not ghost", async () => {
    const refused = errWithCode("ECONNREFUSED");
    const { run } = setup({ [U]: [{ status: 503 }, { error: refused }, { error: refused }] });
    const r = await run(U);
    expect(r.attempts).toBe(3);
    expect(r.candidates).toEqual([{ verdict: "unknown", reasonCode: "http-5xx", confidence: 0 }]);
    expect(r.finalStatus).toBe(503);
  });

  it("refused, timeout, refused -> unknown/timeout", async () => {
    const refused = errWithCode("ECONNREFUSED");
    const { run } = setup({ [U]: [{ error: refused }, { error: timeoutError() }, { error: refused }] });
    const r = await run(U);
    expect(r.candidates.map((c) => c.verdict)).toEqual(["unknown"]);
  });

  it.each(["CERT_HAS_EXPIRED", "ERR_TLS_CERT_ALTNAME_INVALID", "DEPTH_ZERO_SELF_SIGNED_CERT"])(
    "TLS error %s -> unknown/tls-error, no retry",
    async (code) => {
      const { run, calls } = setup({ [U]: [{ error: errWithCode(code) }] });
      const r = await run(U);
      expect(r.candidates).toEqual([{ verdict: "unknown", reasonCode: "tls-error", confidence: 0 }]);
      expect(calls).toHaveLength(1);
    },
  );

  it("unrecognised error -> unknown/skipped, never thrown", async () => {
    const { run } = setup({ [U]: [{ error: new Error("boom") }] });
    const r = await run(U);
    expect(r.candidates).toEqual([{ verdict: "unknown", reasonCode: "skipped", confidence: 0 }]);
  });

  it("redirect to the metadata endpoint -> unknown/skipped with ssrfRejected", async () => {
    const { run } = setup({
      [U]: [{ status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }],
    });
    const r = await run(U);
    expect(r.candidates).toEqual([{ verdict: "unknown", reasonCode: "skipped", confidence: 0 }]);
    expect(r.evidence.ssrfRejected).toBe(true);
  });

  it("more than 10 redirect hops -> unknown/skipped", async () => {
    const routes: Record<string, Step[]> = {};
    for (let i = 0; i < 12; i++) {
      routes[`https://docs.acme.dev/r${i}`] = [
        { status: 301, headers: { location: `/r${i + 1}` } },
      ];
    }
    const { run } = setup(routes);
    const r = await run("https://docs.acme.dev/r0");
    expect(r.candidates).toEqual([{ verdict: "unknown", reasonCode: "skipped", confidence: 0 }]);
  });

  it("classifyNetworkError maps caller abort to skipped, not timeout", () => {
    const ac = new AbortController();
    ac.abort();
    expect(classifyNetworkError(new DOMException("aborted", "AbortError"), ac.signal)).toBe("other");
    expect(classifyNetworkError(new DOMException("aborted", "AbortError"), undefined)).toBe("timeout");
  });
});

// ── Retry and backoff ─────────────────────────────────────────────────────────

describe("httpCheck: retry and backoff", () => {
  it("uses exponential backoff (1 s, 2 s) between attempts", async () => {
    const { run, sleeps } = setup({ [U]: [{ status: 429 }] });
    await run(U);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it("sleeps outside any scheduler permit", async () => {
    const { run, activeDuringSleep } = setup({ [U]: [{ status: 503 }] });
    await run(U);
    expect(activeDuringSleep).toEqual([0, 0]);
  });

  it("429 then 200 -> alive after one retry", async () => {
    const { run, sleeps } = setup({ [U]: [{ status: 429 }, { status: 200 }] });
    const r = await run(U);
    expect(r.candidates).toEqual([]);
    expect(r.attempts).toBe(2);
    expect(sleeps).toEqual([1000]);
  });

  it("honours Retry-After in seconds", async () => {
    const { run, sleeps } = setup({
      [U]: [{ status: 429, headers: { "retry-after": "5" } }, { status: 200 }],
    });
    await run(U);
    expect(sleeps).toEqual([5000]);
  });

  it("caps Retry-After at 30 s", async () => {
    const { run, sleeps } = setup({ [U]: [{ status: 503, headers: { "retry-after": "120" } }] });
    await run(U);
    expect(sleeps).toEqual([30000, 30000]);
  });

  it("honours Retry-After as an HTTP date relative to now()", async () => {
    const { run, sleeps } = setup({
      [U]: [
        { status: 429, headers: { "Retry-After": "Mon, 01 Jan 2024 00:00:07 GMT" } },
        { status: 200 },
      ],
    });
    await run(U);
    expect(sleeps).toEqual([7000]);
  });

  it("does not retry 404, 410, or 200", async () => {
    for (const status of [200, 404, 410]) {
      const { run, sleeps } = setup({ [U]: [{ status }] });
      await run(U);
      expect(sleeps).toEqual([]);
    }
  });

  it("stops retrying once the caller signal is aborted", async () => {
    const ac = new AbortController();
    const { run, calls } = setup(
      { [U]: [{ status: 429 }] },
      {
        signal: ac.signal,
        sleep: async () => {
          ac.abort();
        },
      },
    );
    const r = await run(U);
    expect(calls).toHaveLength(1);
    expect(r.candidates[0]?.verdict).toBe("unknown");
  });

  it("parseRetryAfter handles seconds, dates, past dates and garbage", () => {
    const now = Date.parse("2024-01-01T00:00:00Z");
    expect(parseRetryAfter("3", now)).toBe(3000);
    expect(parseRetryAfter("Mon, 01 Jan 2024 00:00:10 GMT", now)).toBe(10000);
    expect(parseRetryAfter("Sun, 31 Dec 2023 23:00:00 GMT", now)).toBe(0);
    expect(parseRetryAfter("soon", now)).toBeUndefined();
    expect(parseRetryAfter(undefined, now)).toBeUndefined();
    expect(parseRetryAfter("-4", now)).toBeUndefined();
  });
});

// ── Redirect chains ───────────────────────────────────────────────────────────

describe("httpCheck: redirect chains", () => {
  it("all-301/308 on the same eTLD+1 ending 200 -> wanderer/permanent-redirect 0.9", async () => {
    const { run } = setup({
      "https://docs.acme.dev/old": [{ status: 301, headers: { location: "https://www.acme.dev/mid" } }],
      "https://www.acme.dev/mid": [{ status: 308, headers: { location: "/new" } }],
      "https://www.acme.dev/new": [{ status: 200 }],
    });
    const r = await run("https://docs.acme.dev/old");
    expect(r.candidates).toEqual([
      { verdict: "wanderer", reasonCode: "permanent-redirect", confidence: 0.9 },
    ]);
    expect(r.finalUrl).toBe("https://www.acme.dev/new");
    expect(r.redirectChain).toEqual([
      { url: "https://docs.acme.dev/old", status: 301 },
      { url: "https://www.acme.dev/mid", status: 308 },
    ]);
    expect(r.evidence.redirectChain).toEqual(r.redirectChain);
    expect(r.continueToPageChecks).toBe(true);
  });

  it("mixed 301 then 302 is judged by final status only (no wanderer)", async () => {
    const { run } = setup({
      "https://docs.acme.dev/old": [{ status: 301, headers: { location: "/mid" } }],
      "https://docs.acme.dev/mid": [{ status: 302, headers: { location: "/new" } }],
      "https://docs.acme.dev/new": [{ status: 200 }],
    });
    const r = await run("https://docs.acme.dev/old");
    expect(r.candidates).toEqual([]);
    expect(r.continueToPageChecks).toBe(true);
  });

  it.each([302, 307])("%i-only chain never produces wanderer", async (code) => {
    const { run } = setup({
      "https://docs.acme.dev/old": [{ status: code, headers: { location: "/new" } }],
      "https://docs.acme.dev/new": [{ status: 200 }],
    });
    const r = await run("https://docs.acme.dev/old");
    expect(r.candidates.some((c) => c.verdict === "wanderer")).toBe(false);
  });

  it.each([301, 302, 307, 308])(
    "http -> https on the same host via %i -> wanderer/https-upgrade 1.0",
    async (code) => {
      const { run } = setup({
        "http://docs.acme.dev/guide": [
          { status: code, headers: { location: "https://docs.acme.dev/guide" } },
        ],
        "https://docs.acme.dev/guide": [{ status: 200 }],
      });
      const r = await run("http://docs.acme.dev/guide");
      expect(r.candidates).toEqual([
        { verdict: "wanderer", reasonCode: "https-upgrade", confidence: 1 },
      ]);
    },
  );

  it("http -> https on a different host is not an https-upgrade", async () => {
    const { run } = setup({
      "http://docs.acme.dev/guide": [
        { status: 302, headers: { location: "https://www.acme.dev/guide" } },
      ],
      "https://www.acme.dev/guide": [{ status: 200 }],
    });
    const r = await run("http://docs.acme.dev/guide");
    expect(r.candidates).toEqual([]);
  });

  it.each([301, 302])("deep path redirected (%i) to / -> zombie/redirect-to-root 0.75", async (code) => {
    const { run } = setup({
      "https://docs.acme.dev/deep/page": [{ status: code, headers: { location: "/" } }],
      "https://docs.acme.dev/": [{ status: 200 }],
    });
    const r = await run("https://docs.acme.dev/deep/page");
    expect(r.candidates).toContainEqual({
      verdict: "zombie",
      reasonCode: "redirect-to-root",
      confidence: 0.75,
    });
    expect(resolveCandidates(r.candidates).reasonCode).toBe("redirect-to-root");
    expect(r.continueToPageChecks).toBe(true);
  });

  it("project site moved to its own new domain root is a move, not redirect-to-root", async () => {
    const { run } = setup(
      {
        "https://user.github.io/project/": [
          { status: 301, headers: { location: "https://project.dev/" } },
        ],
        "https://project.dev/": [{ status: 200 }],
      },
      { isParkedDestination: async () => false },
    );
    const r = await run("https://user.github.io/project/");
    expect(r.candidates).toEqual([
      { verdict: "wanderer", reasonCode: "permanent-redirect", confidence: 0.6 },
    ]);
    expect(r.continueToPageChecks).toBe(true);
  });

  it("deep link redirected cross-domain to a root is not redirect-to-root", async () => {
    const { run } = setup(
      {
        "https://docs.acme.dev/deep/page": [{ status: 302, headers: { location: "https://other.io/" } }],
        "https://other.io/": [{ status: 200 }],
      },
      { isParkedDestination: async () => false },
    );
    const r = await run("https://docs.acme.dev/deep/page");
    expect(r.candidates).toEqual([]);
  });

  it("deep link on one github.io site redirected to another github.io root is not redirect-to-root", async () => {
    const { run } = setup(
      {
        "https://alice.github.io/project/page": [
          { status: 301, headers: { location: "https://bob.github.io/" } },
        ],
        "https://bob.github.io/": [{ status: 200 }],
      },
      { isParkedDestination: async () => false },
    );
    const r = await run("https://alice.github.io/project/page");
    expect(r.candidates.some((c) => c.reasonCode === "redirect-to-root")).toBe(false);
  });

  it("deep link redirected to a sibling subdomain root on the same eTLD+1 is redirect-to-root", async () => {
    const { run } = setup({
      "https://docs.acme.dev/deep/page": [{ status: 301, headers: { location: "https://www.acme.dev/" } }],
      "https://www.acme.dev/": [{ status: 200 }],
    });
    const r = await run("https://docs.acme.dev/deep/page");
    expect(r.candidates).toContainEqual({
      verdict: "zombie",
      reasonCode: "redirect-to-root",
      confidence: 0.75,
    });
  });

  it.each(["/index.html", "/index.php", "/INDEX.HTM", "/en", "/en/", "/en-us/", "/pt-BR", "/zh_CN/"])(
    "%s redirected to / is not redirect-to-root",
    async (path) => {
      const { run } = setup({
        [`https://docs.acme.dev${path}`]: [{ status: 301, headers: { location: "/" } }],
        "https://docs.acme.dev/": [{ status: 200 }],
      });
      const r = await run(`https://docs.acme.dev${path}`);
      expect(r.candidates.some((c) => c.reasonCode === "redirect-to-root")).toBe(false);
      expect(r.candidates).toEqual([
        { verdict: "wanderer", reasonCode: "permanent-redirect", confidence: 0.9 },
      ]);
    },
  );

  it.each(["/docs/index.html", "/en/guide", "/english/", "/blog"])(
    "%s redirected to / is still redirect-to-root",
    async (path) => {
      const { run } = setup({
        [`https://docs.acme.dev${path}`]: [{ status: 301, headers: { location: "/" } }],
        "https://docs.acme.dev/": [{ status: 200 }],
      });
      const r = await run(`https://docs.acme.dev${path}`);
      expect(resolveCandidates(r.candidates).reasonCode).toBe("redirect-to-root");
    },
  );

  it("root URL redirected to / is not redirect-to-root", async () => {
    const { run } = setup({
      "https://acme.dev/": [{ status: 301, headers: { location: "https://www.acme.dev/" } }],
      "https://www.acme.dev/": [{ status: 200 }],
    });
    const r = await run("https://acme.dev/");
    expect(r.candidates.some((c) => c.reasonCode === "redirect-to-root")).toBe(false);
  });

  it.each([
    [404, "http-404"],
    [410, "http-410"],
  ] as const)("chain ending in %i -> ghost/%s", async (status, code) => {
    const { run } = setup({
      "https://docs.acme.dev/old": [{ status: 301, headers: { location: "/new" } }],
      "https://docs.acme.dev/new": [{ status }],
    });
    const r = await run("https://docs.acme.dev/old");
    expect(resolveCandidates(r.candidates)).toEqual({
      verdict: "ghost",
      reasonCode: code,
      confidence: 1,
    });
    expect(r.continueToPageChecks).toBe(false);
  });

  it("cross-domain all-301 to a non-parked site -> wanderer/permanent-redirect 0.6", async () => {
    const probed: string[] = [];
    const { run } = setup(
      {
        "https://docs.acme.dev/guide": [
          { status: 301, headers: { location: "https://newhome.io/guide" } },
        ],
        "https://newhome.io/guide": [{ status: 200, body: "<h1>Guide</h1>" }],
      },
      {
        isParkedDestination: async (url) => {
          probed.push(url);
          return false;
        },
      },
    );
    const r = await run("https://docs.acme.dev/guide");
    expect(probed).toEqual(["https://newhome.io/guide"]);
    expect(r.candidates).toEqual([
      { verdict: "wanderer", reasonCode: "permanent-redirect", confidence: 0.6 },
    ]);
    expect(r.continueToPageChecks).toBe(true);
  });

  it("cross-domain redirect to a parked site -> vampire/hostile-redirect 0.85", async () => {
    let seenBody = "";
    const { run } = setup(
      {
        "https://docs.acme.dev/guide": [
          { status: 302, headers: { location: "https://parkingsite.net/lander" } },
        ],
        "https://parkingsite.net/lander": [{ status: 200, body: "This domain is for sale" }],
      },
      {
        isParkedDestination: async (_url, body) => {
          seenBody = body?.toString() ?? "";
          return true;
        },
      },
    );
    const r = await run("https://docs.acme.dev/guide");
    expect(seenBody).toBe("This domain is for sale");
    expect(resolveCandidates(r.candidates)).toEqual({
      verdict: "vampire",
      reasonCode: "hostile-redirect",
      confidence: 0.85,
    });
    expect(r.continueToPageChecks).toBe(false);
  });

  it("cross-domain 302 to a non-parked site is judged by final status only", async () => {
    const { run } = setup(
      {
        "https://docs.acme.dev/guide": [
          { status: 302, headers: { location: "https://newhome.io/guide" } },
        ],
        "https://newhome.io/guide": [{ status: 200 }],
      },
      { isParkedDestination: async () => false },
    );
    const r = await run("https://docs.acme.dev/guide");
    expect(r.candidates).toEqual([]);
  });

  it("same-domain redirect does not run the parked probe", async () => {
    let called = false;
    const { run } = setup(
      {
        "https://docs.acme.dev/a": [{ status: 301, headers: { location: "/b" } }],
        "https://docs.acme.dev/b": [{ status: 200 }],
      },
      {
        isParkedDestination: async () => {
          called = true;
          return true;
        },
      },
    );
    await run("https://docs.acme.dev/a");
    expect(called).toBe(false);
  });

  it("subdomains of a private suffix (github.io) count as different registrable domains", async () => {
    const { run } = setup(
      {
        "https://alice.github.io/x": [{ status: 301, headers: { location: "https://bob.github.io/x" } }],
        "https://bob.github.io/x": [{ status: 200 }],
      },
      { isParkedDestination: async () => false },
    );
    const r = await run("https://alice.github.io/x");
    expect(r.candidates).toEqual([
      { verdict: "wanderer", reasonCode: "permanent-redirect", confidence: 0.6 },
    ]);
  });
});

// ── Property: bot-wall safety (R14.7, Property 4 / 11) ────────────────────────

describe("property: a live link is never called dead", () => {
  const botWall = fc.oneof(
    fc.constantFrom<number | "timeout">(403, 429, 999, "timeout"),
    fc.integer({ min: 500, max: 599 }),
  );
  const prefix = fc.constantFrom("none", "same-domain-301", "cross-domain-302", "https-upgrade");

  it("403, 429, 999, 5xx and timeout always give unknown, never ghost or vampire", async () => {
    await fc.assert(
      fc.asyncProperty(botWall, prefix, fc.boolean(), async (signal, chain, retryAfter) => {
        const final: Step =
          signal === "timeout"
            ? { error: timeoutError() }
            : { status: signal, headers: retryAfter ? { "retry-after": "2" } : {} };
        const finalUrl =
          chain === "cross-domain-302"
            ? "https://elsewhere.io/page"
            : chain === "https-upgrade"
              ? "https://docs.acme.dev/page"
              : chain === "same-domain-301"
                ? "https://docs.acme.dev/moved"
                : "https://docs.acme.dev/page";
        const start = chain === "https-upgrade" ? "http://docs.acme.dev/page" : "https://docs.acme.dev/page";
        const routes: Record<string, Step[]> = { [finalUrl]: [final] };
        if (chain !== "none") {
          routes[start] = [{ status: chain === "cross-domain-302" ? 302 : 301, headers: { location: finalUrl } }];
        }
        const { run, activeDuringSleep } = setup(routes, { isParkedDestination: async () => false });
        const r = await run(start);
        const winner = resolveCandidates(r.candidates);
        expect(winner.verdict).toBe("unknown");
        for (const c of r.candidates) {
          expect(c.verdict).not.toBe("ghost");
          expect(c.verdict).not.toBe("vampire");
        }
        expect(r.attempts).toBe(3);
        expect(activeDuringSleep.every((n) => n === 0)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
