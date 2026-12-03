import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { checkUrls as coreCheckUrls, type CheckTarget, type Finding } from "@link-necromancer/core";
import { ToolError } from "../../src/errors.js";
import { checkLink } from "../../src/tools/check-link.js";
import { finding, REASONS, seanceEvidence } from "../support/findings.js";
import { NEVER, fakeNet, html, page, testContext } from "../support/fake-net.js";

const DEAD = new Set(["vampire", "ghost", "zombie"]);

function stubbed(f: Finding): { checkUrls: typeof coreCheckUrls; targets: CheckTarget[][] } {
  const targets: CheckTarget[][] = [];
  const checkUrls: typeof coreCheckUrls = async (t) => {
    targets.push(t);
    return [f];
  };
  return { checkUrls, targets };
}

describe("check_link", () => {
  it("passes linked_at to core as linkedAt", async () => {
    const { checkUrls, targets } = stubbed(finding("ok"));
    const ctx = testContext(fakeNet(), { core: { checkUrls } });
    await checkLink({ url: "https://acme.dev/a", linked_at: "2021-03-04" }, ctx, NEVER);
    await checkLink({ url: "https://acme.dev/b" }, ctx, NEVER);
    expect(targets).toEqual([
      [{ url: "https://acme.dev/a", linkedAt: new Date("2021-03-04T00:00:00Z") }],
      [{ url: "https://acme.dev/b" }],
    ]);
  });

  it("maps every verdict and reason code unchanged", async () => {
    for (const reasonCode of REASONS) {
      const f = finding(reasonCode, { confidence: 0.42, unverified: reasonCode === "domain-reregistered" });
      const { checkUrls } = stubbed(f);
      const out = await checkLink({ url: "https://acme.dev/x" }, testContext(fakeNet(), { core: { checkUrls } }), NEVER);
      expect(out.link.verdict).toBe(f.verdict);
      expect(out.link.reasonCode).toBe(reasonCode);
      expect(out.link.confidence).toBe(0.42);
      expect(out.link.unverified).toBe(f.unverified);
      expect(out.link.dead).toBe(DEAD.has(f.verdict));
      expect(out.droppedUrls).toBe(0);
    }
  });

  it("reports a live page as alive through core with the shared runtime", async () => {
    const net = fakeNet({ routes: { "https://acme.dev/ok": html(page("ok")) }, fallback: { status: 404 } });
    const ctx = testContext(net);
    const out = await checkLink({ url: "https://acme.dev/ok" }, ctx, NEVER);
    expect(out.link).toMatchObject({
      url: "https://acme.dev/ok",
      canonicalUrl: "https://acme.dev/ok",
      verdict: "alive",
      reasonCode: "ok",
      dead: false,
    });
    expect(out.link.evidence.summary).toBe("The link works.");
    expect(out.link.evidence.httpStatus).toBe(200);
    // A second call is answered from the shared cache.
    const before = net.requests.length;
    await checkLink({ url: "https://acme.dev/ok" }, ctx, NEVER);
    expect(net.requests.length).toBe(before);
  });

  it("reports bot walls and timeouts as unknown with dead: false", async () => {
    const timeout = (): never => {
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    };
    const net = fakeNet({
      routes: {
        "https://walled.dev/403": { status: 403 },
        "https://walled.dev/429": { status: 429 },
        "https://walled.dev/999": { status: 999 },
        "https://walled.dev/503": { status: 503 },
        "https://walled.dev/timeout": timeout,
      },
    });
    const ctx = testContext(net);
    const cases: Array<[string, string]> = [
      ["https://walled.dev/403", "http-403"],
      ["https://walled.dev/429", "http-429"],
      ["https://walled.dev/999", "http-999"],
      ["https://walled.dev/503", "http-5xx"],
      ["https://walled.dev/timeout", "timeout"],
    ];
    const results = await Promise.all(cases.map(([url]) => checkLink({ url }, ctx, NEVER)));
    results.forEach((out, i) => {
      expect(out.link.verdict).toBe("unknown");
      expect(out.link.reasonCode).toBe(cases[i]![1]);
      expect(out.link.dead).toBe(false);
      expect(out.link.evidence.summary).toContain("unknown, not dead");
    });
  }, 30_000);

  it("includes séance numbers but never the page texts", async () => {
    const f = finding("content-drift", {
      evidence: {
        httpStatus: 200,
        seance: seanceEvidence({ liveText: "LIVE-MARKER", archiveText: "ARCHIVE-MARKER", wordDiff: "+DIFF-MARKER" }),
      },
    });
    const { checkUrls } = stubbed(f);
    const out = await checkLink(
      { url: "https://acme.dev/page", linked_at: "2020-01-01" },
      testContext(fakeNet(), { core: { checkUrls } }),
      NEVER,
    );
    expect(out.link.evidence.seance).toEqual({
      drift: 0.7,
      snapshotTimestamp: "20200102030405",
      snapshotUrl: "https://web.archive.org/web/20200102030405id_/https://acme.dev/page",
    });
    expect(out.link.evidence.summary).toContain("drift 0.70");
    const text = JSON.stringify(out);
    for (const m of ["LIVE-MARKER", "ARCHIVE-MARKER", "DIFF-MARKER", "Live title"]) expect(text).not.toContain(m);
  });

  it("reports never-captured history with the sentence", async () => {
    const net = fakeNet({ routes: { "https://acme.dev/gone": { status: 404 } }, cdx: () => [] });
    const out = await checkLink({ url: "https://acme.dev/gone" }, testContext(net), NEVER);
    expect(out.link.archiveHistory).toBe("never-captured");
    expect(out.link.evidence.summary).toBe(
      "The server answered 404 Not Found. No record that this page ever existed.",
    );
  });
});

describe("Property 9 for check_link: validation before effects", () => {
  it("makes no core or port call for any invalid argument object", async () => {
    const checkUrls = vi.fn(coreCheckUrls);
    const net = fakeNet({ fallback: { status: 200 } });
    const ctx = testContext(net, { core: { checkUrls } });
    const invalid = fc.oneof(
      fc.constant(undefined),
      fc.constant({}),
      fc.record({ url: fc.constantFrom("ftp://a.dev/", "https://u:p@a.dev/", "notaurl", "") }),
      fc.record({ url: fc.constant("https://a.dev/"), linked_at: fc.constantFrom("1989-12-31", "2023-02-30", "yesterday") }),
      fc.record({ url: fc.constant("https://a.dev/"), extra: fc.string() }),
      fc.record({ url: fc.integer() }),
    );
    await fc.assert(
      fc.asyncProperty(invalid, async (args) => {
        await expect(checkLink(args, ctx, NEVER)).rejects.toSatisfy(
          (e: unknown) => e instanceof ToolError && e.code === "INVALID_ARGUMENT",
        );
      }),
      { numRuns: 200 },
    );
    expect(checkUrls).not.toHaveBeenCalled();
    expect(net.calls()).toBe(0);
  });
});
