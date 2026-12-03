import { afterEach, describe, expect, it, vi } from "vitest";
import {
  API_TIMEOUT_MS,
  ApiFetchRefusedError,
  createApiBudget,
  createApiFetch,
} from "../../lib/ports/api-fetch";

type FetchArgs = Parameters<typeof globalThis.fetch>;

function okResponse(headers: Record<string, string> = {}): Response {
  return new Response("{}", { status: 200, headers: { "content-type": "application/json", ...headers } });
}

function recordingFetch(response: () => Response = () => okResponse()) {
  const calls: FetchArgs[] = [];
  const fn = vi.fn(async (...args: FetchArgs) => {
    calls.push(args);
    return response();
  });
  return { fn: fn as unknown as typeof globalThis.fetch, calls, spy: fn };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createApiFetch: host check", () => {
  it.each([
    "http://api.github.com/repos/o/r",
    "https://api.github.com.evil.example/repos/o/r",
    "https://evil.example/?https://api.github.com/",
    "https://token@api.github.com/repos/o/r",
    "https://api.github.com:8443/repos/o/r",
    "https://raw.githubusercontent.com/o/r/sha/README.md",
    "https://API.GITHUB.COM/repos/o/r",
    "https://api.github.com",
    "not a url",
  ])("refuses %s without calling fetch", async (url) => {
    const inner = recordingFetch();
    const apiFetch = createApiFetch({ fetch: inner.fn });
    await expect(apiFetch(url)).rejects.toBeInstanceOf(ApiFetchRefusedError);
    expect(inner.calls).toHaveLength(0);
  });

  it("refuses a URL object or Request for another host", async () => {
    const inner = recordingFetch();
    const apiFetch = createApiFetch({ fetch: inner.fn });
    await expect(apiFetch(new URL("https://evil.example/x"))).rejects.toBeInstanceOf(ApiFetchRefusedError);
    await expect(apiFetch(new Request("https://evil.example/x"))).rejects.toBeInstanceOf(ApiFetchRefusedError);
    expect(inner.calls).toHaveLength(0);
  });

  it("passes an api.github.com request through with its init", async () => {
    const inner = recordingFetch();
    const apiFetch = createApiFetch({ fetch: inner.fn });
    const res = await apiFetch("https://api.github.com/repos/o/r", {
      method: "GET",
      headers: { authorization: "token secret-value" },
    });
    expect(res.status).toBe(200);
    expect(inner.calls).toHaveLength(1);
    expect(String(inner.calls[0][0])).toBe("https://api.github.com/repos/o/r");
    expect(new Headers(inner.calls[0][1]?.headers).get("authorization")).toBe("token secret-value");
  });

  it("accepts a URL object and a Request on api.github.com", async () => {
    const inner = recordingFetch();
    const apiFetch = createApiFetch({ fetch: inner.fn });
    await apiFetch(new URL("https://api.github.com/rate_limit"));
    await apiFetch(new Request("https://api.github.com/graphql", { method: "POST", body: "{}" }));
    expect(inner.calls).toHaveLength(2);
  });

  it("never puts a header value or the URL query in the refusal message", async () => {
    const apiFetch = createApiFetch({ fetch: recordingFetch().fn });
    const err = await apiFetch("https://evil.example/?token=abc", { headers: { authorization: "token secret-value" } }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiFetchRefusedError);
    expect(String((err as Error).message)).not.toContain("secret-value");
    expect(String((err as Error).message)).not.toContain("token=abc");
  });
});

describe("createApiFetch: timeout", () => {
  function hangingFetch() {
    const seen: AbortSignal[] = [];
    const fn = ((_input: FetchArgs[0], init?: FetchArgs[1]) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) throw new Error("no signal passed");
        seen.push(signal);
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      })) as typeof globalThis.fetch;
    return { fn, seen };
  }

  it("aborts after 20 s", async () => {
    vi.useFakeTimers();
    expect(API_TIMEOUT_MS).toBe(20_000);
    const inner = hangingFetch();
    const apiFetch = createApiFetch({ fetch: inner.fn });
    const pending = apiFetch("https://api.github.com/repos/o/r");
    const settled = pending.then(
      () => "resolved",
      (e: unknown) => e,
    );
    await vi.advanceTimersByTimeAsync(19_999);
    expect(inner.seen[0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(inner.seen[0].aborted).toBe(true);
    const err = await settled;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("20 s");
  });

  it("follows the caller's signal", async () => {
    const inner = hangingFetch();
    const apiFetch = createApiFetch({ fetch: inner.fn });
    const controller = new AbortController();
    const pending = apiFetch("https://api.github.com/repos/o/r", { signal: controller.signal }).catch((e: unknown) => e);
    controller.abort(new Error("caller stopped"));
    expect(await pending).toBeInstanceOf(Error);
    expect(inner.seen[0].aborted).toBe(true);
  });

  it("clears the timer once the response arrives", async () => {
    vi.useFakeTimers();
    const apiFetch = createApiFetch({ fetch: recordingFetch().fn });
    await apiFetch("https://api.github.com/repos/o/r");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("createApiFetch: budget", () => {
  it("records remaining and reset per resource", async () => {
    let headers: Record<string, string> = {
      "x-ratelimit-resource": "core",
      "x-ratelimit-remaining": "4200",
      "x-ratelimit-reset": "1767225600",
    };
    const inner = recordingFetch(() => okResponse(headers));
    const apiFetch = createApiFetch({ fetch: inner.fn, now: () => 1_000 });
    await apiFetch("https://api.github.com/repos/o/r");
    headers = { "x-ratelimit-resource": "graphql", "x-ratelimit-remaining": "321", "x-ratelimit-reset": "1767229200" };
    await apiFetch("https://api.github.com/graphql", { method: "POST", body: "{}" });

    expect(apiFetch.budget.get("core")).toEqual({ remaining: 4200, reset: 1767225600, updatedAt: 1_000 });
    expect(apiFetch.budget.get("graphql")).toEqual({ remaining: 321, reset: 1767229200, updatedAt: 1_000 });
  });

  it("infers the resource from the path when the header is missing", async () => {
    const inner = recordingFetch(() => okResponse({ "x-ratelimit-remaining": "10", "x-ratelimit-reset": "100" }));
    const apiFetch = createApiFetch({ fetch: inner.fn, now: () => 5 });
    await apiFetch("https://api.github.com/graphql", { method: "POST", body: "{}" });
    expect(apiFetch.budget.get("graphql")?.remaining).toBe(10);
    expect(apiFetch.budget.get("core")).toBeUndefined();
  });

  it("ignores other resources and malformed values", async () => {
    let headers: Record<string, string> = { "x-ratelimit-resource": "search", "x-ratelimit-remaining": "1", "x-ratelimit-reset": "1" };
    const apiFetch = createApiFetch({ fetch: recordingFetch(() => okResponse(headers)).fn });
    await apiFetch("https://api.github.com/search/code?q=x");
    headers = { "x-ratelimit-resource": "core", "x-ratelimit-remaining": "lots", "x-ratelimit-reset": "soon" };
    await apiFetch("https://api.github.com/repos/o/r");
    expect(apiFetch.budget.get("core")).toBeUndefined();
    expect(apiFetch.budget.isBelowReserve()).toBe(false);
  });

  it("records the budget on error responses too", async () => {
    const inner = recordingFetch(
      () =>
        new Response("{}", {
          status: 403,
          headers: { "x-ratelimit-resource": "core", "x-ratelimit-remaining": "0", "x-ratelimit-reset": "200" },
        }),
    );
    const apiFetch = createApiFetch({ fetch: inner.fn });
    const res = await apiFetch("https://api.github.com/repos/o/r");
    expect(res.status).toBe(403);
    expect(apiFetch.budget.get("core")?.remaining).toBe(0);
  });

  it("isBelowReserve() is true under 500 for any resource", () => {
    const budget = createApiBudget({ now: () => 0 });
    expect(budget.isBelowReserve()).toBe(false);
    budget.record("core", 500, 100);
    expect(budget.isBelowReserve()).toBe(false);
    budget.record("graphql", 499, 100);
    expect(budget.isBelowReserve()).toBe(true);
    budget.record("graphql", 5000, 100);
    expect(budget.isBelowReserve()).toBe(false);
  });

  it("retryAfterS() counts to the latest reset of a resource under the reserve", () => {
    const budget = createApiBudget({ now: () => 1_000_000 });
    budget.record("core", 10, 1_060);
    budget.record("graphql", 20, 1_300);
    expect(budget.retryAfterS()).toBe(300);
    budget.record("graphql", 4000, 1_300);
    expect(budget.retryAfterS()).toBe(60);
    budget.record("core", 10, 900);
    expect(budget.retryAfterS()).toBe(1);
  });

  it("isStale() is true for a resource never seen or older than the given age", () => {
    let now = 0;
    const budget = createApiBudget({ now: () => now });
    expect(budget.isStale(60_000)).toBe(true);
    budget.record("core", 4000, 1);
    budget.record("graphql", 4000, 1);
    now = 60_000;
    expect(budget.isStale(60_000)).toBe(false);
    now = 60_001;
    expect(budget.isStale(60_000)).toBe(true);
  });

  it("shares one budget between fetches when given", async () => {
    const budget = createApiBudget();
    const a = createApiFetch({
      budget,
      fetch: recordingFetch(() =>
        okResponse({ "x-ratelimit-resource": "core", "x-ratelimit-remaining": "12", "x-ratelimit-reset": "9" }),
      ).fn,
    });
    const b = createApiFetch({ budget, fetch: recordingFetch().fn });
    await a("https://api.github.com/repos/o/r");
    expect(b.budget.get("core")?.remaining).toBe(12);
  });
});
