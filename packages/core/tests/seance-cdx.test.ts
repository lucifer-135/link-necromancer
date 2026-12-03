/**
 * Tests for src/seance/cdx.ts: séance CDX query options, capture ranking,
 * the id_ capture URL, timestamps, confidence, and the `before` query (R8.13).
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  SEANCE_WINDOW_DAYS,
  beforeCdxOptions,
  capturesBefore,
  closeness,
  findCaptureBefore,
  parseCdxTimestamp,
  rankCapturesNear,
  rawCaptureUrl,
  seanceCdxOptions,
  seanceConfidence,
  toCdxTimestamp,
} from "../src/seance/cdx.js";
import type { CdxCapture, CdxQueryOptions, WaybackClient } from "../src/ports/wayback.js";

const DAY = 86_400_000;
const LINKED_AT = new Date("2019-03-10T12:00:00Z");

function at(daysFromLinkedAt: number): string {
  return toCdxTimestamp(new Date(LINKED_AT.getTime() + daysFromLinkedAt * DAY));
}

function cap(timestamp: string, status = 200, url = "https://docs.acme.dev/guide"): CdxCapture {
  return { timestamp, status, url };
}

describe("timestamps", () => {
  it("formats a Date as YYYYMMDDHHmmss in UTC", () => {
    expect(toCdxTimestamp(new Date("2019-03-10T12:34:56.789Z"))).toBe("20190310123456");
  });

  it("parses a valid timestamp and rejects malformed or impossible ones", () => {
    expect(parseCdxTimestamp("20190310123456")?.toISOString()).toBe("2019-03-10T12:34:56.000Z");
    expect(parseCdxTimestamp("2019031012345")).toBeUndefined();
    expect(parseCdxTimestamp("20190230000000")).toBeUndefined();
    expect(parseCdxTimestamp("2019031012345x")).toBeUndefined();
  });

  it("round-trips any second-precision date", () => {
    fc.assert(
      fc.property(
        fc.date({ min: new Date("1996-01-01T00:00:00Z"), max: new Date("2099-12-31T23:59:59Z"), noInvalidDate: true }),
        (d) => {
          const whole = new Date(Math.floor(d.getTime() / 1000) * 1000);
          expect(parseCdxTimestamp(toCdxTimestamp(whole))?.getTime()).toBe(whole.getTime());
        },
      ),
    );
  });
});

describe("rawCaptureUrl", () => {
  it("builds the id_ raw-capture URL (R8.3)", () => {
    expect(rawCaptureUrl("20190310123456", "https://docs.acme.dev/guide?x=1")).toBe(
      "https://web.archive.org/web/20190310123456id_/https://docs.acme.dev/guide?x=1",
    );
  });
});

describe("seanceCdxOptions", () => {
  it("asks for 200 captures closest to linkedAt within 365 days (R8.2)", () => {
    const o = seanceCdxOptions(LINKED_AT);
    expect(o.statusFilter).toEqual([200]);
    expect(o.nearDate?.getTime()).toBe(LINKED_AT.getTime());
    expect(o.windowDays).toBe(365);
    expect(o.sort).toBe("closest");
    expect(o.limit).toBeGreaterThanOrEqual(3);
    expect(SEANCE_WINDOW_DAYS).toBe(365);
  });
});

describe("rankCapturesNear", () => {
  it("orders captures by distance from linkedAt, earlier first on ties", () => {
    const ranked = rankCapturesNear([cap(at(40)), cap(at(-3)), cap(at(3)), cap(at(1))], LINKED_AT);
    expect(ranked.map((c) => c.timestamp)).toEqual([at(1), at(-3), at(3), at(40)]);
  });

  it("drops non-200 captures, invalid timestamps, duplicates and captures outside the window", () => {
    const ranked = rankCapturesNear(
      [cap(at(2), 302), cap("bogus"), cap(at(366)), cap(at(-366)), cap(at(365)), cap(at(5)), cap(at(5))],
      LINKED_AT,
    );
    expect(ranked.map((c) => c.timestamp)).toEqual([at(5), at(365)]);
  });

  it("returns an empty list when nothing qualifies", () => {
    expect(rankCapturesNear([], LINKED_AT)).toEqual([]);
    expect(rankCapturesNear([cap(at(1), 404)], LINKED_AT)).toEqual([]);
  });

  it("never returns a capture farther than the window, in non-decreasing distance", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: -800, max: 800 }), { maxLength: 30 }), (days) => {
        const ranked = rankCapturesNear(days.map((d) => cap(at(d))), LINKED_AT);
        let previous = -1;
        for (const c of ranked) {
          const ts = parseCdxTimestamp(c.timestamp);
          expect(ts).toBeDefined();
          const distance = Math.abs((ts as Date).getTime() - LINKED_AT.getTime());
          expect(distance).toBeLessThanOrEqual(365 * DAY);
          expect(distance).toBeGreaterThanOrEqual(previous);
          previous = distance;
        }
      }),
    );
  });
});

describe("closeness and seanceConfidence (R8.7)", () => {
  it("closeness is 1 on linkedAt, 0.5 at half a year, 0 at and beyond 365 days", () => {
    expect(closeness(LINKED_AT, at(0))).toBe(1);
    expect(closeness(LINKED_AT, at(182.5))).toBeCloseTo(0.5, 10);
    expect(closeness(LINKED_AT, at(-365))).toBe(0);
    expect(closeness(LINKED_AT, at(500))).toBe(0);
  });

  it("closeness is 0 when either date is unknown", () => {
    expect(closeness(undefined, at(0))).toBe(0);
    expect(closeness(LINKED_AT, "garbage")).toBe(0);
  });

  it("matches the boundary values in the confidence table", () => {
    expect(seanceConfidence(0.6, LINKED_AT, at(0))).toBeCloseTo(0.8, 10);
    expect(seanceConfidence(1, LINKED_AT, at(0))).toBe(1);
    expect(seanceConfidence(0, LINKED_AT, at(0))).toBe(0.5);
    expect(seanceConfidence(1, LINKED_AT, at(365))).toBe(0.5);
    expect(seanceConfidence(0.8, LINKED_AT, at(182.5))).toBeCloseTo(0.7, 10);
  });

  it("stays in [0.5, 1] for any drift, including out-of-range input", () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true }), fc.integer({ min: -400, max: 400 }), (drift, days) => {
        const c = seanceConfidence(drift, LINKED_AT, at(days));
        expect(c).toBeGreaterThanOrEqual(0.5);
        expect(c).toBeLessThanOrEqual(1);
      }),
    );
    expect(seanceConfidence(Number.NaN, LINKED_AT, at(0))).toBe(0.5);
  });
});

describe("before query (R8.13)", () => {
  const BEFORE = new Date("2021-02-01T00:00:00Z");

  it("builds CDX options with the before date, 200 only, newest first", () => {
    const o = beforeCdxOptions(BEFORE);
    expect(o.before?.getTime()).toBe(BEFORE.getTime());
    expect(o.statusFilter).toEqual([200]);
    expect(o.sort).toBe("newest");
    expect(o.nearDate).toBeUndefined();
  });

  it("keeps only 200 captures strictly before the date, newest first", () => {
    const list = [
      cap("20200101000000"),
      cap("20210131235959"),
      cap("20210201000000"),
      cap("20220101000000"),
      cap("20201201000000", 301),
    ];
    expect(capturesBefore(list, BEFORE).map((c) => c.timestamp)).toEqual(["20210131235959", "20200101000000"]);
  });

  it("findCaptureBefore passes the before option and filters what the archive returns", async () => {
    const seen: CdxQueryOptions[] = [];
    const wayback: WaybackClient = {
      async cdxQuery(_url, options) {
        seen.push(options);
        return [cap("20220101000000"), cap("20190101000000"), cap("20200601000000")];
      },
      async fetchCapture() {
        throw new Error("not used");
      },
    };
    const found = await findCaptureBefore(wayback, "https://docs.acme.dev/guide", BEFORE);
    expect(found?.timestamp).toBe("20200601000000");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.before?.getTime()).toBe(BEFORE.getTime());
  });

  it("findCaptureBefore returns null when the archive fails or has nothing", async () => {
    const failing: WaybackClient = {
      async cdxQuery() {
        throw new Error("CDX query failed: HTTP 503");
      },
      async fetchCapture() {
        throw new Error("not used");
      },
    };
    expect(await findCaptureBefore(failing, "https://docs.acme.dev/guide", BEFORE)).toBeNull();
    const empty: WaybackClient = { ...failing, cdxQuery: async () => [] };
    expect(await findCaptureBefore(empty, "https://docs.acme.dev/guide", BEFORE)).toBeNull();
  });
});
