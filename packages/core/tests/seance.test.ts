/**
 * Tests for src/seance/index.ts: runSeance (Step 9), fully offline.
 */

import { describe, it, expect } from "vitest";
import { parsePatch } from "diff";
import {
  MAX_SEANCE_TEXT_CHARS,
  MAX_TITLE_CHARS,
  MIN_SEANCE_WORDS,
  recallThen,
  runSeance,
  sanitizeTitle,
} from "../src/seance/index.js";
import { toCdxTimestamp } from "../src/seance/cdx.js";
import {
  makeMockBlameProvider,
  makeMockDnsResolver,
  makeMockGitHubClient,
  makeMockHttpClient,
  makeMockRdapClient,
  RateLimitedError,
} from "../src/ports/mocks/index.js";
import type { MockHttpEntry } from "../src/ports/mocks/index.js";
import type { Ports } from "../src/ports/index.js";
import type { CaptureResponse, CdxCapture, CdxQueryOptions, WaybackClient } from "../src/ports/wayback.js";
import type { SchedulerLike } from "../src/check/ssrf.js";

const DAY = 86_400_000;
const URL_ = "https://docs.acme.dev/guide";
const LINKED_AT = new Date("2019-03-10T00:00:00Z");

const WORDS_A = Array.from({ length: 60 }, (_, n) => `alpha${n}`);
const WORDS_B = Array.from({ length: 60 }, (_, n) => `bravo${n}`);

function page(words: string[], title = "Acme Guide"): string {
  const paragraphs = [];
  for (let i = 0; i < words.length; i += 20) paragraphs.push(`<p>${words.slice(i, i + 20).join(" ")}.</p>`);
  return `<!doctype html><html><head><title>${title}</title></head><body><main>${paragraphs.join("")}</main></body></html>`;
}

function ts(days: number): string {
  return toCdxTimestamp(new Date(LINKED_AT.getTime() + days * DAY));
}

interface StubCapture {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  error?: Error;
}

interface WaybackStub {
  client: WaybackClient;
  queries: Array<{ url: string; options: CdxQueryOptions }>;
  fetched: string[];
}

function wayback(captures: CdxCapture[] | Error, bodies: Record<string, StubCapture> = {}): WaybackStub {
  const queries: WaybackStub["queries"] = [];
  const fetched: string[] = [];
  const client: WaybackClient = {
    async cdxQuery(url, options) {
      queries.push({ url, options });
      if (captures instanceof Error) throw captures;
      return captures;
    },
    async fetchCapture(timestamp): Promise<CaptureResponse> {
      fetched.push(timestamp);
      const entry = bodies[timestamp] ?? {};
      if (entry.error) throw entry.error;
      return {
        status: entry.status ?? 200,
        headers: entry.headers ?? { "content-type": "text/html; charset=utf-8" },
        body: entry.body ?? "",
      };
    },
  };
  return { client, queries, fetched };
}

function cap(timestamp: string, status = 200): CdxCapture {
  return { timestamp, status, url: URL_ };
}

function ports(wb: WaybackClient, live: MockHttpEntry[] = []): Ports {
  return {
    http: makeMockHttpClient(live),
    dns: makeMockDnsResolver({ status: "ok", addresses: ["93.184.216.34"] }),
    rdap: makeMockRdapClient({ status: "notFound" }),
    wayback: wb,
    github: makeMockGitHubClient({}),
    blame: makeMockBlameProvider(null),
  };
}

/** Scheduler that records hosts and refuses the Wayback host, as a nested slot acquire would hang. */
function strictScheduler(): SchedulerLike & { hosts: string[] } {
  const hosts: string[] = [];
  return {
    hosts,
    run<T>(host: string, fn: () => Promise<T>): Promise<T> {
      hosts.push(host);
      if (host === "web.archive.org") return Promise.reject(new Error("deadlock: web.archive.org via scheduler"));
      return fn();
    },
  };
}

describe("runSeance: capture selection", () => {
  it("returns ran: false when CDX has no capture", async () => {
    const wb = wayback([]);
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(res).toEqual({ ran: false, reason: "no-capture" });
    expect(wb.fetched).toEqual([]);
  });

  it("queries CDX for 200 captures near linkedAt within 365 days (R8.2)", async () => {
    const wb = wayback([]);
    await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(wb.queries).toHaveLength(1);
    const o = wb.queries[0]?.options;
    expect(o?.statusFilter).toEqual([200]);
    expect(o?.nearDate?.getTime()).toBe(LINKED_AT.getTime());
    expect(o?.windowDays).toBe(365);
  });

  it("fetches the capture closest to linkedAt and records its id_ URL (R8.3)", async () => {
    const wb = wayback([cap(ts(90)), cap(ts(-2)), cap(ts(10))], { [ts(-2)]: { body: page(WORDS_A) } });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(wb.fetched).toEqual([ts(-2)]);
    expect(res.ran).toBe(true);
    expect(res.evidence?.snapshotTimestamp).toBe(ts(-2));
    expect(res.evidence?.snapshotUrl).toBe(`https://web.archive.org/web/${ts(-2)}id_/${URL_}`);
  });

  it("skips redirect, error, non-HTML and empty captures and tries the next closest", async () => {
    const wb = wayback([cap(ts(1)), cap(ts(2)), cap(ts(3))], {
      [ts(1)]: { status: 302, headers: { location: "https://docs.acme.dev/" } },
      [ts(2)]: { headers: { "content-type": "application/pdf" }, body: page(WORDS_A) },
      [ts(3)]: { body: page(WORDS_B) },
    });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(wb.fetched).toEqual([ts(1), ts(2), ts(3)]);
    expect(res.evidence?.snapshotTimestamp).toBe(ts(3));
  });

  it("tries at most 3 captures", async () => {
    const days = [1, 2, 3, 4, 5];
    const bodies: Record<string, StubCapture> = {};
    for (const d of days) bodies[ts(d)] = { status: 404, body: page(WORDS_A) };
    bodies[ts(5)] = { body: page(WORDS_A) };
    const wb = wayback(days.map((d) => cap(ts(d))), bodies);
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(wb.fetched).toHaveLength(3);
    expect(res).toEqual({ ran: false, reason: "no-capture" });
  });

  it("accepts an HTML capture without a content-type header", async () => {
    const wb = wayback([cap(ts(0))], { [ts(0)]: { headers: {}, body: page(WORDS_A) } });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(res.ran).toBe(true);
  });

  it("ignores captures the archive returned outside the window or with another status", async () => {
    const wb = wayback([cap(ts(400)), cap(ts(1), 404)]);
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(res).toEqual({ ran: false, reason: "no-capture" });
    expect(wb.fetched).toEqual([]);
  });
});

describe("runSeance: drift and evidence", () => {
  it("identical pages have drift 0; disjoint pages have drift 1", async () => {
    const same = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_A) } });
    const r1 = await runSeance(URL_, LINKED_AT, ports(same.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(r1.evidence?.drift).toBe(0);
    expect(r1.evidence?.wordDiff).not.toMatch(/^[+-](?![+-]{2})/m);

    const diff = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_B) } });
    const r2 = await runSeance(URL_, LINKED_AT, ports(diff.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(r2.evidence?.drift).toBe(1);
  });

  it("stores both texts and a unified word diff, archive as old and live as new (R8.8)", async () => {
    const changed = [...WORDS_A.slice(0, 30), "replacement", ...WORDS_A.slice(31)];
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_A) } });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(changed) });
    const ev = res.evidence;
    expect(ev?.archiveText).toContain("alpha30");
    expect(ev?.liveText).toContain("replacement");
    expect(ev?.liveText).not.toContain("<");
    const patches = parsePatch(ev?.wordDiff ?? "");
    expect(patches).toHaveLength(1);
    const lines = patches[0]?.hunks.flatMap((h) => h.lines) ?? [];
    expect(lines).toContain("-alpha30");
    expect(lines).toContain("+replacement");
    expect(ev?.drift).toBeGreaterThan(0);
    expect(ev?.drift).toBeLessThan(1);
  });

  it("fills sanitised titles", async () => {
    const hostile = "Old\u202E  title\u0007\n\tthere";
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_A, hostile) } });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, {
      liveBody: page(WORDS_A, "New title"),
    });
    const ev = res.evidence as { liveTitle?: string | null; archiveTitle?: string | null } | undefined;
    expect(ev?.liveTitle).toBe("New title");
    expect(ev?.archiveTitle).toBe("Old title there");
  });

  it("sets a title to null when the page has none", async () => {
    const noTitle = page(WORDS_A).replace("<title>Acme Guide</title>", "");
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: noTitle } });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    const ev = res.evidence as { archiveTitle?: string | null } | undefined;
    expect(ev?.archiveTitle).toBeNull();
  });

  it("caps stored texts at 20,000 characters but computes drift on the full text", async () => {
    // Shared prefix longer than the cap; the pages differ only after it.
    const shared = Array.from({ length: 4000 }, (_, n) => `word${n}`);
    const liveWords = [...shared, ...WORDS_A];
    const archiveWords = [...shared, ...WORDS_B];
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(archiveWords) } });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(liveWords) });
    const ev = res.evidence;
    expect(MAX_SEANCE_TEXT_CHARS).toBe(20_000);
    expect(ev?.liveText.length).toBeLessThanOrEqual(20_000);
    expect(ev?.archiveText.length).toBeLessThanOrEqual(20_000);
    expect(ev?.liveText).not.toContain("alpha59");
    // Full text differs at the tail, so drift is above zero.
    expect(ev?.drift).toBeGreaterThan(0);
    // The capped texts are identical, so the diff has no changed lines.
    expect(ev?.wordDiff).not.toMatch(/^[+-](?![+-]{2})/m);
  });

  it("returns an empty word diff when the diff times out", async () => {
    // Large, fully different texts take far longer than 0 ms to diff.
    const left = Array.from({ length: 3000 }, (_, n) => `left${n}`);
    const right = Array.from({ length: 3000 }, (_, n) => `right${n}`);
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(right) } });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, {
      liveBody: page(left),
      diffTimeoutMs: 0,
    });
    expect(res.ran).toBe(true);
    expect(res.evidence?.wordDiff).toBe("");
    expect(res.evidence?.drift).toBe(1);
  });
});

describe("runSeance: too little text", () => {
  it(`returns ran: false when the live page has fewer than ${MIN_SEANCE_WORDS} words`, async () => {
    expect(MIN_SEANCE_WORDS).toBe(25);
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_A) } });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, {
      liveBody: page(WORDS_A.slice(0, 24)),
    });
    expect(res).toEqual({ ran: false, reason: "page-too-short" });
    expect(wb.queries).toHaveLength(0);
  });

  it("does not use an archived capture with fewer than 25 words", async () => {
    const wb = wayback([cap(ts(0)), cap(ts(1))], {
      [ts(0)]: { body: page(WORDS_A.slice(0, 24)) },
      [ts(1)]: { body: page(WORDS_A.slice(0, 10)) },
    });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(res).toEqual({ ran: false, reason: "page-too-short" });
    expect(wb.fetched).toEqual([ts(0), ts(1)]);
  });

  it("runs with exactly 25 words on both sides", async () => {
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_A.slice(0, 25)) } });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, {
      liveBody: page(WORDS_A.slice(0, 25)),
    });
    expect(res.ran).toBe(true);
  });
});

describe("runSeance: live page", () => {
  it("uses the buffered body when given and makes no live request", async () => {
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_A) } });
    // Empty HTTP queue: any live request would throw.
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client, []), {}, undefined, {
      liveBody: Buffer.from(page(WORDS_A), "utf8"),
    });
    expect(res.ran).toBe(true);
  });

  it("fetches the live page once through guardedFetch when no body is given", async () => {
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_A) } });
    const scheduler = strictScheduler();
    const res = await runSeance(
      URL_,
      LINKED_AT,
      ports(wb.client, [{ status: 200, headers: { "content-type": "text/html" }, body: page(WORDS_A) }]),
      {},
      { scheduler },
    );
    expect(res.ran).toBe(true);
    expect(res.evidence?.drift).toBe(0);
    // One HTTP request for the live host, keyed by its registrable domain (DNS runs
    // outside the scheduler); never the Wayback host.
    expect(scheduler.hosts).toEqual(["acme.dev"]);
  });

  it("returns ran: false when the live fetch is rejected by the SSRF guard", async () => {
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_A) } });
    const p = { ...ports(wb.client), dns: makeMockDnsResolver({ status: "ok", addresses: ["10.0.0.5"] }) };
    const res = await runSeance(URL_, LINKED_AT, p, {}, { scheduler: strictScheduler() });
    expect(res).toEqual({ ran: false });
    expect(wb.queries).toHaveLength(0);
  });

  it("returns ran: false when the live page does not answer 200", async () => {
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_A) } });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client, [{ status: 503 }]), {}, { scheduler: strictScheduler() });
    expect(res).toEqual({ ran: false });
  });
});

describe("runSeance: archive failures never decide the verdict", () => {
  it("never routes Wayback calls through the scheduler (the client holds the slot itself)", async () => {
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_A) } });
    const scheduler = strictScheduler();
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, { scheduler }, { liveBody: page(WORDS_A) });
    expect(res.ran).toBe(true);
    expect(scheduler.hosts).not.toContain("web.archive.org");
  });

  it("a CDX error gives ran: false, archive unavailable", async () => {
    const wb = wayback(new Error("CDX query failed: HTTP 503"));
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(res).toEqual({ ran: false, reason: "archive-unavailable" });
  });

  it("a CDX 429 after the client's own retries gives ran: false, archive unavailable", async () => {
    const wb = wayback(new RateLimitedError(30));
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(res).toEqual({ ran: false, reason: "archive-unavailable" });
  });

  it("a thrown capture fetch moves on to the next capture", async () => {
    const wb = wayback([cap(ts(0)), cap(ts(1))], {
      [ts(0)]: { error: new Error("socket hang up") },
      [ts(1)]: { body: page(WORDS_A) },
    });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(res.evidence?.snapshotTimestamp).toBe(ts(1));
  });

  it("a capture 429 stops trying further captures", async () => {
    const wb = wayback([cap(ts(0)), cap(ts(1))], {
      [ts(0)]: { error: new RateLimitedError(10) },
      [ts(1)]: { body: page(WORDS_A) },
    });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(res).toEqual({ ran: false, reason: "archive-unavailable" });
    expect(wb.fetched).toEqual([ts(0)]);
  });

  it("does nothing when séance is disabled or the signal is already aborted", async () => {
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_A) } });
    expect(
      await runSeance(URL_, LINKED_AT, ports(wb.client), { enabled: false }, undefined, { liveBody: page(WORDS_A) }),
    ).toEqual({ ran: false, reason: "disabled" });
    const controller = new AbortController();
    controller.abort();
    expect(
      await runSeance(URL_, LINKED_AT, ports(wb.client), {}, { signal: controller.signal }, { liveBody: page(WORDS_A) }),
    ).toEqual({ ran: false });
    expect(wb.queries).toHaveLength(0);
  });

  it("gives archive unavailable when every tried capture fetch fails", async () => {
    const wb = wayback([cap(ts(0)), cap(ts(1))], {
      [ts(0)]: { error: new Error("socket hang up") },
      [ts(1)]: { error: new Error("socket hang up") },
    });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(res).toEqual({ ran: false, reason: "archive-unavailable" });
  });

  it("gives page too short when one capture failed and another had too little text", async () => {
    const wb = wayback([cap(ts(0)), cap(ts(1))], {
      [ts(0)]: { error: new Error("socket hang up") },
      [ts(1)]: { body: page(WORDS_A.slice(0, 5)) },
    });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(res).toEqual({ ran: false, reason: "page-too-short" });
  });

  it("gives no reason when the live page does not answer 200 or the signal aborted", async () => {
    const wb = wayback([cap(ts(0))], { [ts(0)]: { body: page(WORDS_A) } });
    const notOk = await runSeance(URL_, LINKED_AT, ports(wb.client, [{ status: 503 }]), {}, { scheduler: strictScheduler() });
    expect(notOk).toEqual({ ran: false });
    const aborted = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, { signal: AbortSignal.abort() }, {
      liveBody: page(WORDS_A),
    });
    expect(aborted).toEqual({ ran: false });
  });

  it("returns ran: false for an invalid linkedAt", async () => {
    const wb = wayback([cap(ts(0))]);
    const res = await runSeance(URL_, new Date("nope"), ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(res).toEqual({ ran: false });
  });
});

describe("sanitizeTitle", () => {
  it("removes control and bidi characters and collapses whitespace", () => {
    expect(sanitizeTitle("  a\u0000b\u200F c\u2066\u2069\r\n  d ")).toBe("ab c d");
  });

  it(`caps at ${MAX_TITLE_CHARS} characters without splitting a surrogate pair`, () => {
    expect(MAX_TITLE_CHARS).toBe(300);
    expect(sanitizeTitle("x".repeat(400))).toHaveLength(300);
    const emoji = "x".repeat(299) + "\u{1F47B}";
    const out = sanitizeTitle(emoji) as string;
    expect(out.length).toBeLessThanOrEqual(300);
    expect(out).not.toMatch(/[\uD800-\uDBFF]$/);
  });

  it("returns null for empty or missing titles", () => {
    expect(sanitizeTitle(undefined)).toBeNull();
    expect(sanitizeTitle(" \u200E\t")).toBeNull();
  });
});

describe("the séance never presents a parking page as what the link said", () => {
  const parked = page(WORDS_B, "Diese Website steht zum Verkauf!").replace(
    "</head>",
    '<script src="//www.google.com/adsense/domains/caf.js"></script></head>',
  );

  it("runSeance skips a parked capture and uses the next one", async () => {
    const wb = wayback([cap(ts(1)), cap(ts(2))], { [ts(1)]: { body: parked }, [ts(2)]: { body: page(WORDS_A) } });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(wb.fetched).toEqual([ts(1), ts(2)]);
    expect(res.evidence?.snapshotTimestamp).toBe(ts(2));
  });

  it("runSeance does not run when every capture is parked", async () => {
    const wb = wayback([cap(ts(1))], { [ts(1)]: { body: parked } });
    const res = await runSeance(URL_, LINKED_AT, ports(wb.client), {}, undefined, { liveBody: page(WORDS_A) });
    expect(res).toEqual({ ran: false, reason: "no-capture" });
  });

  it("recallThen skips a parked capture and uses the next one", async () => {
    const wb = wayback([cap(ts(1)), cap(ts(2))], { [ts(1)]: { body: parked }, [ts(2)]: { body: page(WORDS_A) } });
    const res = await recallThen(URL_, LINKED_AT, { wayback: wb.client });
    expect(res.ran).toBe(true);
    expect(res.ran && res.snapshotTimestamp).toBe(ts(2));
  });

  it("recallThen returns no capture when every capture is parked", async () => {
    const wb = wayback([cap(ts(1))], { [ts(1)]: { body: parked } });
    expect(await recallThen(URL_, LINKED_AT, { wayback: wb.client })).toEqual({ ran: false, reason: "no-capture" });
  });
});
