/**
 * Tests for src/ports/http-impl.ts — production HttpClient.
 *
 * Request semantics are tested with an undici MockAgent injected as the
 * dispatcher. MockAgent never opens sockets, so the connection-level
 * guarantees (approved-IP lookup, no DNS fallback, no keep-alive reuse,
 * remote-address check) are tested against a server bound to 127.0.0.1.
 * Nothing here touches the live network.
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { MockAgent } from "undici";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApprovedIpRegistry,
  MAX_BODY_BYTES,
  MAX_TIMEOUT_MS,
  HttpTimeoutError,
  UnapprovedConnectionError,
  createApprovedLookup,
  createHttpClient,
  setApprovedIps,
  getApprovedIps,
} from "../src/ports/http-impl.js";

const PUBLIC_IP = "93.184.216.34";

// ── MockAgent: request semantics ─────────────────────────────────────────────

describe("createHttpClient with MockAgent", () => {
  let agent: MockAgent;

  beforeEach(() => {
    agent = new MockAgent();
    agent.disableNetConnect();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await agent.close();
  });

  it("returns status, lowercase headers and body", async () => {
    agent
      .get("https://docs.a.org")
      .intercept({ path: "/page", method: "GET" })
      .reply(200, "hello", { headers: { "Content-Type": "text/html", "X-Two": ["a", "b"] } });
    const client = createHttpClient({ dispatcher: agent });
    const res = await client.fetch("https://docs.a.org/page", {
      method: "GET",
      redirect: "manual",
      approvedIps: [PUBLIC_IP],
    });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html");
    expect(res.headers["x-two"]).toBe("a, b");
    expect(await res.bodyText()).toBe("hello");
    expect((await res.bodyBuffer()).toString("utf8")).toBe("hello");
  });

  it("sends the method and caller headers", async () => {
    agent
      .get("https://a.org")
      .intercept({ path: "/", method: "HEAD", headers: { "user-agent": "LinkNecromancer/0 (+x)" } })
      .reply(204, "");
    const client = createHttpClient({ dispatcher: agent });
    const res = await client.fetch("https://a.org/", {
      method: "HEAD",
      headers: { "user-agent": "LinkNecromancer/0 (+x)" },
      redirect: "manual",
      approvedIps: [PUBLIC_IP],
    });
    expect(res.status).toBe(204);
    agent.assertNoPendingInterceptors();
  });

  it("makes exactly one request and does not follow redirects", async () => {
    const pool = agent.get("https://a.org");
    pool
      .intercept({ path: "/old", method: "GET" })
      .reply(301, "", { headers: { location: "https://a.org/new" } });
    pool.intercept({ path: "/new", method: "GET" }).reply(200, "new");
    const client = createHttpClient({ dispatcher: agent });
    const res = await client.fetch("https://a.org/old", {
      method: "GET",
      redirect: "manual",
      approvedIps: [PUBLIC_IP],
    });
    expect(res.status).toBe(301);
    expect(res.headers["location"]).toBe("https://a.org/new");
    const pending = agent.pendingInterceptors();
    expect(pending).toHaveLength(1);
    expect(pending[0]?.path).toBe("/new");
  });

  it("caps the body at 2 MB", async () => {
    expect(MAX_BODY_BYTES).toBe(2 * 1024 * 1024);
    const big = Buffer.alloc(MAX_BODY_BYTES + 500_000, 0x61);
    agent.get("https://a.org").intercept({ path: "/big" }).reply(200, big);
    const client = createHttpClient({ dispatcher: agent });
    const res = await client.fetch("https://a.org/big", {
      method: "GET",
      redirect: "manual",
      approvedIps: [PUBLIC_IP],
    });
    const buf = await res.bodyBuffer();
    expect(buf.length).toBe(MAX_BODY_BYTES);
    expect((await res.bodyText()).length).toBe(MAX_BODY_BYTES);
  });

  it("keeps a body smaller than the cap intact", async () => {
    const body = Buffer.alloc(1_000_000, 0x62);
    agent.get("https://a.org").intercept({ path: "/m" }).reply(200, body);
    const client = createHttpClient({ dispatcher: agent });
    const res = await client.fetch("https://a.org/m", {
      method: "GET",
      redirect: "manual",
      approvedIps: [PUBLIC_IP],
    });
    expect((await res.bodyBuffer()).equals(body)).toBe(true);
  });

  it("times out after 10 s by default", async () => {
    expect(MAX_TIMEOUT_MS).toBe(10_000);
    vi.useFakeTimers();
    agent.get("https://slow.org").intercept({ path: "/" }).reply(200, "late").delay(60_000);
    const client = createHttpClient({ dispatcher: agent });
    const p = client.fetch("https://slow.org/", {
      method: "GET",
      redirect: "manual",
      approvedIps: [PUBLIC_IP],
    });
    const settled = vi.fn();
    p.then(settled, settled);
    await vi.advanceTimersByTimeAsync(9_990);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    await expect(p).rejects.toBeInstanceOf(HttpTimeoutError);
  });

  it("never waits longer than 10 s even when configured higher", async () => {
    vi.useFakeTimers();
    agent.get("https://slow.org").intercept({ path: "/" }).reply(200, "late").delay(60_000);
    const client = createHttpClient({ dispatcher: agent, timeoutMs: 60_000 });
    const p = client.fetch("https://slow.org/", {
      method: "GET",
      redirect: "manual",
      approvedIps: [PUBLIC_IP],
    });
    p.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10_010);
    await expect(p).rejects.toMatchObject({ name: "TimeoutError", code: "ETIMEDOUT" });
  });

  it("honours a shorter configured timeout", async () => {
    agent.get("https://slow.org").intercept({ path: "/" }).reply(200, "late").delay(2_000);
    const client = createHttpClient({ dispatcher: agent, timeoutMs: 30 });
    await expect(
      client.fetch("https://slow.org/", { method: "GET", redirect: "manual", approvedIps: [PUBLIC_IP] }),
    ).rejects.toBeInstanceOf(HttpTimeoutError);
  });

  it("honours the caller's abort signal", async () => {
    agent.get("https://slow.org").intercept({ path: "/" }).reply(200, "late").delay(2_000);
    const client = createHttpClient({ dispatcher: agent });
    const ac = new AbortController();
    const p = client.fetch("https://slow.org/", {
      method: "GET",
      redirect: "manual",
      signal: ac.signal,
      approvedIps: [PUBLIC_IP],
    });
    ac.abort();
    await expect(p).rejects.toThrow();
    await expect(p).rejects.not.toBeInstanceOf(HttpTimeoutError);
  });

  it("rejects before dispatch when approvedIps is empty", async () => {
    const client = createHttpClient({ dispatcher: agent });
    await expect(
      client.fetch("https://a.org/", { method: "GET", redirect: "manual", approvedIps: [] }),
    ).rejects.toBeInstanceOf(UnapprovedConnectionError);
  });

  it("rejects non-http(s) URLs", async () => {
    const client = createHttpClient({ dispatcher: agent });
    await expect(
      client.fetch("file:///etc/passwd", { method: "GET", redirect: "manual", approvedIps: [PUBLIC_IP] }),
    ).rejects.toThrow(/http/);
  });

  it("releases the approval for the host once the response arrives", async () => {
    agent.get("https://released.org").intercept({ path: "/" }).reply(200, "x");
    const client = createHttpClient({ dispatcher: agent });
    const res = await client.fetch("https://released.org/", {
      method: "GET",
      redirect: "manual",
      approvedIps: [PUBLIC_IP],
    });
    await res.bodyText();
    expect(getApprovedIps("released.org")).toEqual([]);
  });

  it("releases the approval when the request fails", async () => {
    agent.get("https://fails.org").intercept({ path: "/" }).replyWithError(new Error("boom"));
    const client = createHttpClient({ dispatcher: agent });
    await expect(
      client.fetch("https://fails.org/", { method: "GET", redirect: "manual", approvedIps: [PUBLIC_IP] }),
    ).rejects.toThrow();
    expect(getApprovedIps("fails.org")).toEqual([]);
  });
});

// ── ApprovedIpRegistry and the lookup callback ──────────────────────────────

describe("ApprovedIpRegistry", () => {
  it("returns approved IPs for a host and nothing after release", () => {
    const r = new ApprovedIpRegistry();
    const release = r.grant("a.org", ["1.1.1.1", "2606:4700::1111"]);
    expect(r.lookup("a.org")).toEqual(["1.1.1.1", "2606:4700::1111"]);
    release();
    expect(r.lookup("a.org")).toEqual([]);
  });

  it("is case-insensitive and ignores IPv6 brackets", () => {
    const r = new ApprovedIpRegistry();
    r.grant("A.Org", ["1.1.1.1"]);
    r.grant("[2606:4700::1111]", ["2606:4700::1111"]);
    expect(r.lookup("a.org")).toEqual(["1.1.1.1"]);
    expect(r.lookup("2606:4700::1111")).toEqual(["2606:4700::1111"]);
  });

  it("concurrent grants for one host: each release removes only its own IPs", () => {
    const r = new ApprovedIpRegistry();
    const releaseA = r.grant("a.org", ["1.1.1.1"]);
    const releaseB = r.grant("a.org", ["1.0.0.1"]);
    expect(new Set(r.lookup("a.org"))).toEqual(new Set(["1.1.1.1", "1.0.0.1"]));
    releaseB();
    expect(r.lookup("a.org")).toEqual(["1.1.1.1"]);
    releaseB(); // idempotent: must not remove A's grant
    expect(r.lookup("a.org")).toEqual(["1.1.1.1"]);
    releaseA();
    expect(r.lookup("a.org")).toEqual([]);
  });

  it("grants for one host are never visible to another host", () => {
    const r = new ApprovedIpRegistry();
    r.grant("a.org", ["1.1.1.1"]);
    expect(r.lookup("b.org")).toEqual([]);
    expect(r.isApproved("b.org", "1.1.1.1")).toBe(false);
  });

  it("copies the IP list so later mutation by the caller has no effect", () => {
    const r = new ApprovedIpRegistry();
    const ips = ["1.1.1.1"];
    r.grant("a.org", ips);
    ips.push("10.0.0.1");
    expect(r.lookup("a.org")).toEqual(["1.1.1.1"]);
  });

  it("isApproved matches equivalent IPv6 spellings", () => {
    const r = new ApprovedIpRegistry();
    r.grant("a.org", ["2606:4700:0:0:0:0:0:1111"]);
    expect(r.isApproved("a.org", "2606:4700::1111")).toBe(true);
    expect(r.isApproved("a.org", "2606:4700::1112")).toBe(false);
  });

  it("rejects grants containing something that is not an IP", () => {
    const r = new ApprovedIpRegistry();
    expect(() => r.grant("a.org", ["not-an-ip"])).toThrow();
    expect(r.lookup("a.org")).toEqual([]);
  });
});

describe("createApprovedLookup", () => {
  function call(
    lookup: ReturnType<typeof createApprovedLookup>,
    host: string,
    options: { all?: boolean; family?: number },
  ): Promise<{ err: Error | null; result: unknown; family?: number }> {
    return new Promise((resolve) => {
      lookup(host, options, (err: Error | null, result: unknown, family?: number) =>
        resolve({ err, result, family }),
      );
    });
  }

  it("returns all approved addresses with families when all: true", async () => {
    const r = new ApprovedIpRegistry();
    r.grant("a.org", ["1.1.1.1", "2606:4700::1111"]);
    const out = await call(createApprovedLookup(r), "a.org", { all: true });
    expect(out.err).toBeNull();
    expect(out.result).toEqual([
      { address: "1.1.1.1", family: 4 },
      { address: "2606:4700::1111", family: 6 },
    ]);
  });

  it("returns a single address when all is not set, honouring family", async () => {
    const r = new ApprovedIpRegistry();
    r.grant("a.org", ["1.1.1.1", "2606:4700::1111"]);
    const v6 = await call(createApprovedLookup(r), "a.org", { family: 6 });
    expect(v6.result).toBe("2606:4700::1111");
    expect(v6.family).toBe(6);
    const any = await call(createApprovedLookup(r), "a.org", {});
    expect(any.result).toBe("1.1.1.1");
    expect(any.family).toBe(4);
  });

  it("fails with UnapprovedConnectionError for a host with no approval", async () => {
    const out = await call(createApprovedLookup(new ApprovedIpRegistry()), "a.org", { all: true });
    expect(out.err).toBeInstanceOf(UnapprovedConnectionError);
  });

  it("fails when the family filter leaves no approved address", async () => {
    const r = new ApprovedIpRegistry();
    r.grant("a.org", ["1.1.1.1"]);
    const out = await call(createApprovedLookup(r), "a.org", { family: 6 });
    expect(out.err).toBeInstanceOf(UnapprovedConnectionError);
  });
});

describe("setApprovedIps (process-wide registry)", () => {
  it("registers and releases approvals in the shared registry", () => {
    const release = setApprovedIps("shared.example-host.org", ["1.1.1.1"]);
    expect(getApprovedIps("shared.example-host.org")).toEqual(["1.1.1.1"]);
    release();
    expect(getApprovedIps("shared.example-host.org")).toEqual([]);
  });
});

// ── Real connector against a loopback server ─────────────────────────────────

describe("createHttpClient default Agent against a loopback server", () => {
  let server: Server;
  let port: number;
  const sockets = new Set<Socket>();
  let connections = 0;
  let lastHost: string | undefined;
  let holdNext: ((release: () => void) => void) | undefined;

  beforeAll(async () => {
    server = createServer((req, res) => {
      lastHost = req.headers.host;
      const finish = (): void => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(`path=${req.url}`);
      };
      if (holdNext) {
        const h = holdNext;
        holdNext = undefined;
        h(finish);
      } else {
        finish();
      }
    });
    server.on("connection", (s) => {
      connections++;
      sockets.add(s);
      s.on("close", () => sockets.delete(s));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    for (const s of sockets) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    connections = 0;
    lastHost = undefined;
  });

  const opts = (ips: string[]) => ({ method: "GET" as const, redirect: "manual" as const, approvedIps: ips });

  it("connects only to the approved IP, never resolving the hostname via DNS", async () => {
    // necro-unresolvable.invalid has no DNS record anywhere; reaching the
    // server proves the connection used the approved IP.
    const client = createHttpClient();
    const res = await client.fetch(`http://necro-unresolvable.invalid:${port}/a`, opts(["127.0.0.1"]));
    expect(res.status).toBe(200);
    expect(await res.bodyText()).toBe("path=/a");
  });

  it("keeps the original host and port as the origin (Host header)", async () => {
    const client = createHttpClient();
    const res = await client.fetch(`http://necro-origin.invalid:${port}/`, opts(["127.0.0.1"]));
    await res.bodyText();
    expect(lastHost).toBe(`necro-origin.invalid:${port}`);
  });

  it("fails rather than falling back to DNS when the host has no approval", async () => {
    // `localhost` would resolve through DNS; the lookup must refuse instead.
    const registry = new ApprovedIpRegistry();
    const client = createHttpClient({ registry, registerApprovals: false });
    await expect(client.fetch(`http://localhost:${port}/`, opts(["127.0.0.1"]))).rejects.toSatisfy(
      (e: unknown) => hasCause(e, UnapprovedConnectionError),
    );
    expect(connections).toBe(0);
  });

  it("does not reuse a keep-alive connection: every request opens its own socket", async () => {
    const client = createHttpClient();
    for (let i = 0; i < 3; i++) {
      const res = await client.fetch(`http://necro-keepalive.invalid:${port}/${i}`, opts(["127.0.0.1"]));
      await res.bodyText();
    }
    expect(connections).toBe(3);
  });

  it("a later request with a different approval does not ride an earlier connection", async () => {
    // First request succeeds via 127.0.0.1. Second request for the same host
    // carries an approval that excludes 127.0.0.1, so it must not reach the
    // server over a pooled socket.
    const client = createHttpClient();
    const first = await client.fetch(`http://necro-reuse.invalid:${port}/1`, opts(["127.0.0.1"]));
    await first.bodyText();
    // Give the pool time to park the first socket as idle, as it would for keep-alive.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const before = connections;
    await expect(
      client.fetch(`http://necro-reuse.invalid:${port}/2`, { ...opts(["127.0.0.2"]) }),
    ).rejects.toThrow();
    expect(connections).toBe(before);
  });

  it("rejects a socket whose remote address is not approved (IP-literal host skips lookup)", async () => {
    const client = createHttpClient();
    await expect(client.fetch(`http://127.0.0.1:${port}/`, opts(["192.0.2.7"]))).rejects.toSatisfy(
      (e: unknown) => hasCause(e, UnapprovedConnectionError),
    );
  });

  it("allows an IP-literal host whose address is approved", async () => {
    const client = createHttpClient();
    const res = await client.fetch(`http://127.0.0.1:${port}/lit`, opts(["127.0.0.1"]));
    expect(await res.bodyText()).toBe("path=/lit");
  });

  it("two concurrent requests to one host: finishing one leaves the other working", async () => {
    const client = createHttpClient();
    let releaseHeld: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      holdNext = (finish) => {
        releaseHeld = finish;
        resolve();
      };
    });
    const slow = client.fetch(`http://necro-concurrent.invalid:${port}/slow`, opts(["127.0.0.1"]));
    await held;
    const fast = await client.fetch(`http://necro-concurrent.invalid:${port}/fast`, opts(["127.0.0.1"]));
    expect(await fast.bodyText()).toBe("path=/fast");
    // The fast request's approval is released; the slow one's must survive.
    expect(getApprovedIps("necro-concurrent.invalid")).toEqual(["127.0.0.1"]);
    releaseHeld?.();
    const slowRes = await slow;
    expect(await slowRes.bodyText()).toBe("path=/slow");
    expect(getApprovedIps("necro-concurrent.invalid")).toEqual([]);
  });
});

function hasCause(e: unknown, ctor: new (...args: never[]) => Error): boolean {
  let cur: unknown = e;
  for (let i = 0; i < 5 && cur; i++) {
    if (cur instanceof ctor) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}
