import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createWaybackClient, RateLimitedError } from "@link-necromancer/core";
import type {
  CaptureResponse,
  CdxCapture,
  CdxQueryOptions,
  DnsResolver,
  HttpClient,
  HttpResponse,
  WaybackClient,
} from "@link-necromancer/core/pure";
import { resetWaybackSlotForTesting } from "@link-necromancer/core/testing";
import { newestCapture, recallThen } from "../../lib/server/then-recall";

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../fixtures/web/wayback");
const URL_ = "https://old-docs.example.com/guide";
const LINKED = new Date("2019-03-12T09:30:00Z");
const CAPTURE = readFileSync(join(FIXTURES, "capture-guide-2019.html"), "utf8");

interface Recorded {
  cdx: { url: string; options: CdxQueryOptions }[];
  captures: { timestamp: string; url: string }[];
}

function fakeWayback(
  rows: CdxCapture[] | (() => Promise<CdxCapture[]>),
  capture: CaptureResponse | (() => Promise<CaptureResponse>) = { status: 200, headers: {}, body: CAPTURE },
) {
  const rec: Recorded = { cdx: [], captures: [] };
  const wayback: WaybackClient = {
    async cdxQuery(url, options) {
      rec.cdx.push({ url, options });
      return typeof rows === "function" ? rows() : rows;
    },
    async fetchCapture(timestamp, url) {
      rec.captures.push({ timestamp, url });
      return typeof capture === "function" ? capture() : capture;
    },
  };
  return { wayback, rec };
}

const ROW: CdxCapture = { timestamp: "20190304101010", status: 200, url: URL_ };

afterEach(() => {
  resetWaybackSlotForTesting();
});

describe("recallThen", () => {
  it("asks for the closest 200 capture within 365 days of the link date", async () => {
    const { wayback, rec } = fakeWayback([ROW]);
    await recallThen(URL_, LINKED, wayback);
    expect(rec.cdx).toEqual([
      { url: URL_, options: { statusFilter: [200], nearDate: LINKED, windowDays: 365, sort: "closest", limit: 1 } },
    ]);
  });

  it("returns the archived main text, the timestamp and the snapshot URL", async () => {
    const { wayback, rec } = fakeWayback([ROW]);
    const then = await recallThen(URL_, LINKED, wayback);
    expect(rec.captures).toEqual([{ timestamp: "20190304101010", url: URL_ }]);
    expect(then.ran).toBe(true);
    if (!then.ran) return;
    expect(then.snapshotTimestamp).toBe("20190304101010");
    expect(then.snapshotUrl).toBe(`https://web.archive.org/web/20190304101010id_/${URL_}`);
    expect(then.archiveText).toContain("Install the toolkit with the package manager of your platform.");
    expect(then.archiveText).not.toContain("should never reach the text");
    expect(then.archiveText).not.toContain("font-family");
    expect(then.archiveText).not.toContain("<");
  });

  it("uses the capture's original URL when CDX gives one", async () => {
    const { wayback, rec } = fakeWayback([{ ...ROW, url: "http://old-docs.example.com:80/guide" }]);
    const then = await recallThen(URL_, LINKED, wayback);
    expect(rec.captures[0].url).toBe("http://old-docs.example.com:80/guide");
    expect(then.ran && then.snapshotUrl).toBe("https://web.archive.org/web/20190304101010id_/http://old-docs.example.com:80/guide");
  });

  it("gives ran: false when there is no capture", async () => {
    const { wayback, rec } = fakeWayback([]);
    expect(await recallThen(URL_, LINKED, wayback)).toEqual({ ran: false });
    expect(rec.captures).toHaveLength(0);
  });

  it("gives ran: false when the capture is not a 200 or has no readable text", async () => {
    expect(await recallThen(URL_, LINKED, fakeWayback([ROW], { status: 302, headers: {}, body: "" }).wayback)).toEqual({ ran: false });
    expect(
      await recallThen(URL_, LINKED, fakeWayback([ROW], { status: 200, headers: {}, body: "<html><body></body></html>" }).wayback),
    ).toEqual({ ran: false });
  });

  it("caps the text at 20,000 characters and removes control and bidi characters", async () => {
    const long = `<html><body><main><p>${"word\u202E ".repeat(6000)}</p></main></body></html>`;
    const then = await recallThen(URL_, LINKED, fakeWayback([ROW], { status: 200, headers: {}, body: long }).wayback);
    expect(then.ran).toBe(true);
    if (!then.ran) return;
    expect(then.archiveText.length).toBeLessThanOrEqual(20_000);
    expect(then.archiveText).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/);
  });

  it("rejects when the archive fails or is rate limited", async () => {
    await expect(recallThen(URL_, LINKED, fakeWayback(() => Promise.reject(new RateLimitedError(30))).wayback)).rejects.toBeInstanceOf(
      RateLimitedError,
    );
    await expect(
      recallThen(URL_, LINKED, fakeWayback([ROW], () => Promise.reject(new Error("socket hang up"))).wayback),
    ).rejects.toThrow();
  });

  it("rejects at once when the signal is already aborted, before any request", async () => {
    const { wayback, rec } = fakeWayback([ROW]);
    const controller = new AbortController();
    controller.abort();
    await expect(recallThen(URL_, LINKED, wayback, controller.signal)).rejects.toThrow();
    expect(rec.cdx).toHaveLength(0);
  });

  it("stops between the CDX query and the capture when the signal aborts", async () => {
    const controller = new AbortController();
    const { wayback, rec } = fakeWayback(async () => {
      controller.abort();
      return [ROW];
    });
    await expect(recallThen(URL_, LINKED, wayback, controller.signal)).rejects.toThrow();
    expect(rec.captures).toHaveLength(0);
  });

  it("makes no live request: with the core client every request goes to web.archive.org", async () => {
    const urls: string[] = [];
    const http: HttpClient = {
      async fetch(url): Promise<HttpResponse> {
        urls.push(url);
        const body = url.includes("/cdx/") ? readFileSync(join(FIXTURES, "cdx-closest-2019.json"), "utf8") : CAPTURE;
        return { status: 200, headers: {}, bodyText: async () => body, bodyBuffer: async () => Buffer.from(body) };
      },
    };
    const dns: DnsResolver = {
      resolve: async () => ({ status: "ok", addresses: ["207.241.237.3"] }),
      resolveNs: async () => [],
    };
    const then = await recallThen(URL_, LINKED, createWaybackClient({ http, dns }));
    expect(then.ran).toBe(true);
    expect(urls).toHaveLength(2);
    expect(urls.every((u) => u.startsWith("https://web.archive.org/"))).toBe(true);
    expect(urls[1]).toBe(`https://web.archive.org/web/20190304101010id_/${URL_}`);
  }, 10_000);
});

describe("newestCapture", () => {
  it("asks for the newest capture with no status filter and no date window", async () => {
    const { wayback, rec } = fakeWayback([{ timestamp: "20230510120000", status: 404, url: URL_ }]);
    expect(await newestCapture(URL_, wayback)).toEqual({
      status: "ok",
      newest: { timestamp: "20230510120000", status: 404 },
    });
    expect(rec.cdx).toEqual([{ url: URL_, options: { sort: "newest", limit: 1 } }]);
  });

  it("gives status ok with no newest when the archive has no capture", async () => {
    expect(await newestCapture(URL_, fakeWayback([]).wayback)).toEqual({ status: "ok" });
  });

  it("gives unavailable on an error or a rate limit", async () => {
    expect(await newestCapture(URL_, fakeWayback(() => Promise.reject(new Error("502"))).wayback)).toEqual({ status: "unavailable" });
    expect(await newestCapture(URL_, fakeWayback(() => Promise.reject(new RateLimitedError(5))).wayback)).toEqual({
      status: "unavailable",
    });
  });

  it("gives unavailable when the signal aborts before the answer", async () => {
    const controller = new AbortController();
    const slow = fakeWayback(
      () =>
        new Promise<CdxCapture[]>((r) => {
          setTimeout(() => r([ROW]), 50);
        }),
    );
    const pending = newestCapture(URL_, slow.wayback, controller.signal);
    controller.abort();
    expect(await pending).toEqual({ status: "unavailable" });
  });
});
