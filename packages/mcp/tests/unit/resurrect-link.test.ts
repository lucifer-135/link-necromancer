import { describe, expect, it, vi } from "vitest";
import {
  checkUrls as coreCheckUrls,
  resurrect as coreResurrect,
  type Finding,
  type FixCandidate,
  type ReasonCode,
} from "@link-necromancer/core";
import { resurrectLink } from "../../src/tools/resurrect-link.js";
import { finding } from "../support/findings.js";
import { NEVER, fakeNet, testContext } from "../support/fake-net.js";

function ctxFor(f: Finding, fixes: FixCandidate[]) {
  const checkUrls: typeof coreCheckUrls = async () => [f];
  const resurrect = vi.fn<typeof coreResurrect>(async () => fixes);
  return { ctx: testContext(fakeNet(), { core: { checkUrls, resurrect } }), resurrect };
}

const fix = (url: string, source: FixCandidate["source"] = "sitemap", confidence = 0.8): FixCandidate => ({
  url,
  confidence,
  source,
  autoApply: confidence >= 0.9,
});

describe("resurrect_link", () => {
  it.each<ReasonCode>(["ok", "http-403", "timeout", "skipped"])(
    "does not call resurrect for %s and returns best: null",
    async (reason) => {
      const { ctx, resurrect } = ctxFor(finding(reason), [fix("https://other.dev/")]);
      const out = await resurrectLink({ url: "https://acme.dev/x" }, ctx, NEVER);
      expect(resurrect).not.toHaveBeenCalled();
      expect(out.best).toBeNull();
      expect(out.alternatives).toEqual([]);
    },
  );

  it.each<ReasonCode>(["http-404", "soft-404", "permanent-redirect", "parked"])(
    "calls resurrect for %s",
    async (reason) => {
      const { ctx, resurrect } = ctxFor(finding(reason), []);
      const out = await resurrectLink({ url: "https://acme.dev/x" }, ctx, NEVER);
      expect(resurrect).toHaveBeenCalledTimes(1);
      expect(out.best).toBeNull();
    },
  );

  it("keeps core's order: best is the first candidate, then at most 5 alternatives", async () => {
    const fixes = [
      fix("https://acme.dev/new", "live-redirect", 0.98),
      ...Array.from({ length: 7 }, (_, i) => fix(`https://acme.dev/alt${i}`)),
    ];
    const { ctx } = ctxFor(finding("http-404"), fixes);
    const out = await resurrectLink({ url: "https://acme.dev/old" }, ctx, NEVER);
    expect(out.best).toEqual({
      action: "replace",
      url: "https://acme.dev/new",
      source: "live-redirect",
      confidence: 0.98,
      autoApply: true,
      archived: false,
    });
    expect(out.alternatives.map((a) => a.url)).toEqual([0, 1, 2, 3, 4].map((i) => `https://acme.dev/alt${i}`));
  });

  it("marks snapshot pins archived with an ISO snapshot date", async () => {
    const { ctx } = ctxFor(finding("http-404"), [
      fix("https://web.archive.org/web/20190304050607/https://acme.dev/old", "snapshot-pin", 0.9),
    ]);
    const out = await resurrectLink({ url: "https://acme.dev/old" }, ctx, NEVER);
    expect(out.best).toMatchObject({ archived: true, snapshotDate: "2019-03-04T05:06:07Z" });
  });

  it("for a vampire, drops fixes on the same registrable domain and keeps web.archive.org", async () => {
    const { ctx } = ctxFor(finding("domain-reregistered"), [
      fix("https://www.acme.dev/elsewhere", "live-redirect", 0.98),
      fix("https://docs.acme.dev/page"),
      fix("https://web.archive.org/web/20190101000000/https://acme.dev/old", "snapshot-pin", 0.6),
      fix("https://other.dev/page"),
      { url: "", confidence: 0.6, source: "unlink", autoApply: false },
    ]);
    const out = await resurrectLink({ url: "https://acme.dev/old" }, ctx, NEVER);
    expect(out.best!.url).toBe("https://web.archive.org/web/20190101000000/https://acme.dev/old");
    expect(out.alternatives).toEqual([
      expect.objectContaining({ url: "https://other.dev/page" }),
      { action: "unlink", source: "unlink", confidence: 0.6, autoApply: false, archived: false },
    ]);
  });

  it("drops fixes with unusable URLs and counts them", async () => {
    const { ctx } = ctxFor(finding("http-404"), [fix("javascript:alert(1)"), fix("https://acme.dev/ok")]);
    const out = await resurrectLink({ url: "https://acme.dev/old" }, ctx, NEVER);
    expect(out.best!.url).toBe("https://acme.dev/ok");
    expect(out.droppedUrls).toBe(1);
  });

  it("passes linked_at to core resurrect as linkedAt", async () => {
    const { ctx, resurrect } = ctxFor(finding("http-404"), []);
    await resurrectLink({ url: "https://acme.dev/old", linked_at: "2021-03-04" }, ctx, NEVER);
    expect(resurrect).toHaveBeenCalledTimes(1);
    expect(resurrect.mock.calls[0]![3]).toMatchObject({ linkedAt: new Date("2021-03-04T00:00:00Z") });
  });

  it("passes no linkedAt when linked_at is absent", async () => {
    const { ctx, resurrect } = ctxFor(finding("http-404"), []);
    await resurrectLink({ url: "https://acme.dev/old" }, ctx, NEVER);
    expect(resurrect.mock.calls[0]![3]).not.toHaveProperty("linkedAt");
  });

  it("pins to the capture closest to linked_at end to end", async () => {
    const seen: Array<{ nearDate?: Date; sort?: string }> = [];
    const net = fakeNet({
      routes: { "https://acme.dev/old": { status: 404 } },
      fallback: { status: 404 },
      cdx: (_url, options) => {
        if (options.statusFilter?.includes(200)) seen.push({ nearDate: options.nearDate, sort: options.sort });
        return [{ timestamp: "20210301000000", status: 200, url: "https://acme.dev/old" }];
      },
    });
    const out = await resurrectLink({ url: "https://acme.dev/old", linked_at: "2021-03-04" }, testContext(net), NEVER);
    expect(out.best).toMatchObject({ source: "snapshot-pin", snapshotDate: "2021-03-01T00:00:00Z" });
    expect(seen.some((q) => q.sort === "closest" && q.nearDate?.toISOString() === "2021-03-04T00:00:00.000Z")).toBe(true);
  }, 30_000);

  it("runs core resurrect end to end with the fake ports", async () => {
    const net = fakeNet({
      routes: { "https://acme.dev/old": { status: 404 } },
      fallback: { status: 404 },
      cdx: (_url, options) =>
        options.limit === 1 && options.statusFilter === undefined
          ? [{ timestamp: "20190101000000", status: 200, url: "https://acme.dev/old" }]
          : [{ timestamp: "20190101000000", status: 200, url: "https://acme.dev/old" }],
    });
    const out = await resurrectLink({ url: "https://acme.dev/old" }, testContext(net), NEVER);
    expect(out.link.verdict).toBe("ghost");
    expect(out.best).toMatchObject({ source: "snapshot-pin", archived: true, snapshotDate: "2019-01-01T00:00:00Z" });
  }, 30_000);
});
