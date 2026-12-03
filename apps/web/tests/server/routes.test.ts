import { afterEach, describe, expect, it, vi } from "vitest";
import * as checkRoute from "../../app/api/check/route";
import * as planRoute from "../../app/api/plan/route";
import * as seanceRoute from "../../app/api/seance/route";

const ROUTES = { plan: planRoute, check: checkRoute, seance: seanceRoute };

afterEach(() => {
  vi.unstubAllEnvs();
});

function configured(): void {
  vi.stubEnv("NECRO_SERVER_SECRET", "r".repeat(40));
  vi.stubEnv("GITHUB_TOKEN", "ghp_routeTestToken");
}

describe("route wiring", () => {
  it.each(Object.entries(ROUTES))("%s runs on Node with a 300 s limit", (_name, route) => {
    expect(route.runtime).toBe("nodejs");
    expect(route.maxDuration).toBe(300);
    for (const m of ["GET", "POST", "PUT", "PATCH", "DELETE"] as const) expect(typeof route[m]).toBe("function");
  });

  it.each(Object.entries(ROUTES))("%s answers 503 misconfigured with no secret set", async (name, route) => {
    vi.stubEnv("NECRO_SERVER_SECRET", "");
    vi.stubEnv("GITHUB_TOKEN", "");
    const res = await route.POST(
      new Request(`https://necro.example/api/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(((await res.json()) as { code: string }).code).toBe("misconfigured");
  });

  it("answers 405 for methods a route does not take", async () => {
    configured();
    expect((await planRoute.PUT(new Request("https://necro.example/api/plan", { method: "PUT" }))).status).toBe(405);
    expect((await checkRoute.GET(new Request("https://necro.example/api/check"))).status).toBe(405);
    expect((await seanceRoute.DELETE(new Request("https://necro.example/api/seance", { method: "DELETE" }))).status).toBe(405);
  });

  it("rejects check and séance requests without a scan token", async () => {
    configured();
    const check = await checkRoute.POST(
      new Request("https://necro.example/api/check", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": "192.0.2.10" },
        body: JSON.stringify({ targets: [] }),
      }),
    );
    expect(check.status).toBe(401);
    const seance = await seanceRoute.GET(new Request("https://necro.example/api/seance?url=https%3A%2F%2Fa.example%2F", { headers: { "x-real-ip": "192.0.2.10" } }));
    expect(seance.status).toBe(401);
  });
});
