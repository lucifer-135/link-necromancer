import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import * as core from "@link-necromancer/core";
import { LIMITS, WEB_CONFIG } from "../lib/config";

vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: () => ({ push: () => undefined }) }));

describe("web scaffold", () => {
  it("loads core from source", () => {
    expect(core).toBeTypeOf("object");
  });

  it("uses the web séance budget and the hosted-app limits", () => {
    expect(WEB_CONFIG.seance?.maxLinks).toBe(25);
    expect(LIMITS.maxFiles).toBe(300);
    expect(LIMITS.maxTargets).toBe(1000);
    expect(LIMITS.rate.plan).toEqual([3, 600_000]);
  });

  it("renders the landing page", async () => {
    const { default: Home } = await import("../app/page");
    const html = renderToStaticMarkup(await Home({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("<main");
    expect(html).toContain("Link Necromancer");
  }, 60_000);
});
