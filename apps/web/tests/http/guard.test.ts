import { describe, expect, it } from "vitest";
import { cutInput, errorResponse, HttpError, toErrorResponse } from "../../lib/http/errors";
import { clientIp, guardRequest, type GuardOptions } from "../../lib/http/guard";
import { createRateLimiter } from "../../lib/rate-limit";
import { loadServerConfig } from "../../lib/server-config";

const ORIGIN = "https://app.example";
const configured = loadServerConfig({ NECRO_SERVER_SECRET: "k".repeat(32), GITHUB_TOKEN: "t" });
const off = loadServerConfig({ GITHUB_TOKEN: "t" });

function post(body: string, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}/api/plan`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

function opts(over: Partial<GuardOptions> = {}): GuardOptions {
  return { methods: ["POST"], maxBodyBytes: 2048, serverConfig: configured, ...over };
}

async function json(res: Response): Promise<unknown> {
  return JSON.parse(await res.text());
}

describe("guardRequest", () => {
  it("passes a valid POST and returns the parsed body and client IP", async () => {
    const r = await guardRequest(post('{"repoUrl":"x"}', { "x-real-ip": "203.0.113.9" }), opts());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.body).toEqual({ repoUrl: "x" });
    expect(r.ip).toBe("203.0.113.9");
    expect(r.config.ok).toBe(true);
  });

  it("returns 503 misconfigured with the server-config message before any other check", async () => {
    const bad = new Request(`${ORIGIN}/api/plan`, {
      method: "PUT",
      headers: { "content-type": "text/plain", origin: "https://evil.example" },
      body: "x".repeat(10_000),
    });
    const r = await guardRequest(bad, opts({ serverConfig: off }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.response.status).toBe(503);
    expect(await json(r.response)).toEqual({
      code: "misconfigured",
      message: "Scans are off: this server has no NECRO_SERVER_SECRET set. See apps/web/README.md.",
    });
  });

  it("returns 405 with Allow for another method", async () => {
    const r = await guardRequest(new Request(`${ORIGIN}/api/plan`, { method: "GET" }), opts());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.response.status).toBe(405);
    expect(r.response.headers.get("allow")).toBe("POST");
    expect(((await json(r.response)) as { code: string }).code).toBe("method-not-allowed");
  });

  it("returns 415 for a non-JSON POST body and accepts a charset parameter", async () => {
    const r = await guardRequest(post("{}", { "content-type": "text/plain" }), opts());
    expect(!r.ok && r.response.status).toBe(415);
    const r2 = await guardRequest(
      post("{}", { "content-type": "Application/JSON; charset=utf-8" }),
      opts(),
    );
    expect(r2.ok).toBe(true);
  });

  it("returns 403 when a present Origin differs from the app origin", async () => {
    const r = await guardRequest(post("{}", { origin: "https://evil.example" }), opts());
    expect(!r.ok && r.response.status).toBe(403);
    const same = await guardRequest(post("{}", { origin: ORIGIN }), opts());
    expect(same.ok).toBe(true);
    const nullOrigin = await guardRequest(post("{}", { origin: "null" }), opts());
    expect(!nullOrigin.ok && nullOrigin.response.status).toBe(403);
    const explicit = await guardRequest(
      post("{}", { origin: "https://pub.example" }),
      opts({ appOrigin: "https://pub.example" }),
    );
    expect(explicit.ok).toBe(true);
  });

  it("returns 400 for an oversize body, by header and by actual bytes", async () => {
    const big = JSON.stringify({ repoUrl: "x".repeat(3000) });
    const r = await guardRequest(post(big), opts());
    expect(!r.ok && r.response.status).toBe(400);
    if (!r.ok) expect(((await json(r.response)) as { code: string }).code).toBe("body-too-large");
    const lying = await guardRequest(post(big, { "content-length": "10" }), opts());
    expect(!lying.ok && lying.response.status).toBe(400);
    const multiByte = await guardRequest(post(JSON.stringify({ s: "é".repeat(1100) })), opts());
    expect(!multiByte.ok && multiByte.response.status).toBe(400);
  });

  it("returns 400 invalid-json for a malformed body", async () => {
    const r = await guardRequest(post("{nope"), opts());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.response.status).toBe(400);
    expect(((await json(r.response)) as { code: string }).code).toBe("invalid-json");
  });

  it("returns 429 with Retry-After from the limiter, keyed by client IP", async () => {
    const limiter = createRateLimiter(1, 600_000, { now: () => 0 });
    const a = await guardRequest(post("{}", { "x-real-ip": "198.51.100.1" }), opts({ limiter }));
    expect(a.ok).toBe(true);
    const b = await guardRequest(post("{}", { "x-real-ip": "198.51.100.1" }), opts({ limiter }));
    expect(b.ok).toBe(false);
    if (b.ok) return;
    expect(b.response.status).toBe(429);
    expect(b.response.headers.get("retry-after")).toBe("600");
    expect(((await json(b.response)) as { code: string }).code).toBe("rate-limited");
    const c = await guardRequest(post("{}", { "x-real-ip": "198.51.100.2" }), opts({ limiter }));
    expect(c.ok).toBe(true);
  });

  it("does not read a body for GET", async () => {
    const r = await guardRequest(
      new Request(`${ORIGIN}/api/seance?url=x`),
      opts({ methods: ["GET"] }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.body).toBeUndefined();
  });

  it("sends Cache-Control: no-store on every error", async () => {
    const cases = [
      guardRequest(post("{}"), opts({ serverConfig: off })),
      guardRequest(new Request(`${ORIGIN}/x`, { method: "DELETE" }), opts()),
      guardRequest(post("{}", { "content-type": "text/plain" }), opts()),
      guardRequest(post("{}", { origin: "https://evil.example" }), opts()),
      guardRequest(post("x".repeat(5000)), opts()),
    ];
    for (const r of await Promise.all(cases)) {
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.response.headers.get("cache-control")).toBe("no-store");
      expect(r.response.headers.get("content-type")).toMatch(/^application\/json/);
      expect(Object.keys((await json(r.response)) as object).sort()).toEqual(["code", "message"]);
    }
  });
});

describe("clientIp", () => {
  it("prefers x-real-ip, then the first x-forwarded-for entry, then 'unknown'", () => {
    expect(clientIp(new Headers({ "x-real-ip": " 1.1.1.1 ", "x-forwarded-for": "2.2.2.2" }))).toBe(
      "1.1.1.1",
    );
    expect(clientIp(new Headers({ "x-forwarded-for": " 2.2.2.2 , 3.3.3.3" }))).toBe("2.2.2.2");
    expect(clientIp(new Headers({ "x-forwarded-for": " , 3.3.3.3" }))).toBe("unknown");
    expect(clientIp(new Headers())).toBe("unknown");
  });

  it("caps an absurdly long header value", () => {
    expect(clientIp(new Headers({ "x-real-ip": "9".repeat(500) })).length).toBeLessThanOrEqual(64);
  });
});

describe("errors", () => {
  it("errorResponse carries only code and message with no-store", async () => {
    const res = errorResponse(404, "repo-not-found", "Repository not found or not public");
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await json(res)).toEqual({
      code: "repo-not-found",
      message: "Repository not found or not public",
    });
  });

  it("cutInput keeps echoed input to 200 characters", () => {
    expect(cutInput("x".repeat(500)).length).toBeLessThanOrEqual(200);
    expect(cutInput("short")).toBe("short");
    expect(cutInput("y".repeat(200))).toBe("y".repeat(200));
  });

  it("toErrorResponse maps HttpError, hides anything else, and adds headers", async () => {
    const res = toErrorResponse(
      new HttpError(503, "github-budget", "Try later", { "retry-after": "30" }),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("30");
    const hidden = toErrorResponse(new Error("secret stack details at /var/task/x.js"));
    expect(hidden.status).toBe(500);
    const body = (await json(hidden)) as { code: string; message: string };
    expect(body.code).toBe("internal");
    expect(body.message).not.toContain("secret");
  });

  it("cuts an over-long HttpError message", async () => {
    const res = toErrorResponse(new HttpError(400, "bad", "z".repeat(1000)));
    const body = (await json(res)) as { message: string };
    expect(body.message.length).toBeLessThanOrEqual(200);
  });
});
