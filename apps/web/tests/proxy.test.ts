import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { NextRequest, type NextProxy, type ProxyConfig } from "next/server";
import { getScriptNonceFromHeader } from "next/dist/server/app-render/get-script-nonce-from-header";
import { buildCsp, config, proxy } from "../proxy";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");

function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp
      .split(";")
      .map((d) => d.trim())
      .filter((d) => d !== "")
      .map((d) => {
        const [name, ...values] = d.split(/\s+/);
        return [name, values] as [string, string[]];
      }),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("buildCsp", () => {
  it("allows scripts only from self with the nonce", () => {
    const d = directives(buildCsp("abc123", false));
    expect(d.get("script-src")).toEqual(["'self'", "'nonce-abc123'"]);
    expect(d.get("default-src")).toEqual(["'self'"]);
  });

  it("limits connections to self and raw.githubusercontent.com", () => {
    expect(directives(buildCsp("n", false)).get("connect-src")).toEqual(["'self'", "https://raw.githubusercontent.com"]);
  });

  it("sets font-src, object-src, base-uri and frame-ancestors", () => {
    const d = directives(buildCsp("n", false));
    expect(d.get("font-src")).toEqual(["'self'"]);
    expect(d.get("object-src")).toEqual(["'none'"]);
    expect(d.get("base-uri")).toEqual(["'none'"]);
    expect(d.get("frame-ancestors")).toEqual(["'none'"]);
    expect(d.get("form-action")).toEqual(["'self'"]);
  });

  it("allows eval only in development, for the dev server's reloading", () => {
    expect(buildCsp("n", false)).not.toContain("unsafe-eval");
    expect(directives(buildCsp("n", true)).get("script-src")).toEqual(["'self'", "'nonce-n'", "'unsafe-eval'"]);
  });

  it("never allows inline scripts", () => {
    const script = directives(buildCsp("n", true)).get("script-src") ?? [];
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("*");
  });
});

describe("proxy", () => {
  const run = () => proxy(new NextRequest("https://necro.example/scan/octocat/haunted-docs"));

  it("lives in proxy.ts, the Next 16 file name, and middleware.ts is gone", () => {
    expect(() => readFileSync(join(APP, "proxy.ts"))).not.toThrow();
    expect(() => readFileSync(join(APP, "middleware.ts"))).toThrow();
  });

  it("has the Next 16 proxy and config types", () => {
    expectTypeOf(proxy).toExtend<NextProxy>();
    expectTypeOf(config).toExtend<ProxyConfig>();
  });

  it("sends the CSP and the other security headers", () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = run();
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(directives(csp).get("script-src")?.[0]).toBe("'self'");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("permissions-policy")).toBe("camera=(), microphone=(), geolocation=()");
  });

  it("uses a fresh nonce per request and passes it to the page in the request headers", () => {
    vi.stubEnv("NODE_ENV", "production");
    const nonceOf = (csp: string | null) => /'nonce-([^']+)'/.exec(csp ?? "")?.[1];
    const a = run();
    const b = run();
    const na = nonceOf(a.headers.get("content-security-policy"));
    const nb = nonceOf(b.headers.get("content-security-policy"));
    expect(na).toMatch(/^[A-Za-z0-9+/=]{16,}$/);
    expect(na).not.toBe(nb);
    // NextResponse.next({ request: { headers } }) forwards overridden request headers this way.
    expect(a.headers.get("x-middleware-request-x-nonce")).toBe(na);
    expect(a.headers.get("x-middleware-request-content-security-policy")).toBe(a.headers.get("content-security-policy"));
  });

  it("gives a nonce that Next 16's renderer reads from the forwarded CSP header", () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = run();
    const forwarded = res.headers.get("x-middleware-request-content-security-policy") ?? "";
    expect(getScriptNonceFromHeader(forwarded)).toBe(res.headers.get("x-middleware-request-x-nonce"));
    expect(getScriptNonceFromHeader(buildCsp("n", true))).toBe("n");
  });

  it("matches pages and API routes but not static assets", () => {
    expect(config.matcher).toEqual(["/((?!_next/static|_next/image|favicon.ico).*)"]);
  });
});
