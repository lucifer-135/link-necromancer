/**
 * The resurrection sources must not take the web.archive.org slot around
 * calls to the production Wayback client, which takes the same single slot
 * itself. With the real WaybackSlot such nesting waits forever.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { resurrect } from "../src/resurrect/index.js";
import { createWaybackClient } from "../src/ports/wayback-impl.js";
import { Scheduler, resetWaybackSlotForTesting } from "../src/scheduler/index.js";
import { makeMockBlameProvider, makeMockGitHubClient, makeMockRdapClient } from "../src/ports/mocks/index.js";
import type { HttpClient, HttpResponse, Ports } from "../src/ports/index.js";
import type { Finding } from "../src/types.js";

function response(status: number, body: string): HttpResponse {
  return {
    status,
    headers: { "content-type": "application/json" },
    bodyText: async () => body,
    bodyBuffer: async () => Buffer.from(body, "utf8"),
  };
}

function vampireFinding(): Finding {
  return {
    canonicalUrl: "https://bloodsucker.dev/guide",
    fragment: undefined,
    occurrences: [
      {
        url: "https://bloodsucker.dev/guide",
        rawUrl: "https://bloodsucker.dev/guide",
        canonicalUrl: "https://bloodsucker.dev/guide",
        fragment: undefined,
        file: "README.md",
        line: 1,
        col: 1,
        byteRange: { start: 0, end: 29 },
        nodeRange: { start: 0, end: 29 },
        kind: "inline-link",
        linkText: "guide",
        linkedAt: new Date("2020-06-01T00:00:00Z"),
      },
    ],
    verdict: "vampire",
    reasonCode: "parked",
    confidence: 0.9,
    unverified: false,
    evidence: {},
    fixes: [],
    candidates: [{ verdict: "vampire", reasonCode: "parked", confidence: 0.9 }],
    reRegistrationSignal: false,
  };
}

describe("resurrect with the production Wayback client and the real WaybackSlot", () => {
  beforeEach(() => resetWaybackSlotForTesting());

  it("pins a vampire to its pre-takeover capture without waiting on the slot twice", async () => {
    const requested: string[] = [];
    const http: HttpClient = {
      async fetch(url) {
        requested.push(url);
        if (url.startsWith("https://web.archive.org/cdx/search/cdx?")) {
          return response(
            200,
            JSON.stringify([
              ["timestamp", "statuscode", "original"],
              ["20200101000000", "200", "https://bloodsucker.dev/guide"],
            ]),
          );
        }
        if (url.startsWith("https://web.archive.org/web/20200101000000")) {
          return {
            ...response(200, "<html><head><title>Guide</title></head><body><h1>Guide</h1><p>Install it.</p></body></html>"),
            headers: { "content-type": "text/html" },
          };
        }
        return response(404, "");
      },
    };
    const dns = {
      resolve: async () => ({ status: "ok" as const, addresses: ["93.184.216.34"] }),
      resolveNs: async () => [],
    };
    const ports: Ports = {
      http,
      dns,
      rdap: makeMockRdapClient({ status: "unsupportedTld" }),
      wayback: createWaybackClient({ http, dns }),
      github: makeMockGitHubClient({}),
      blame: makeMockBlameProvider(null),
    };

    const work = resurrect(vampireFinding(), ports, {}, { scheduler: new Scheduler() });
    const hang = new Promise<"hang">((resolve) => setTimeout(() => resolve("hang"), 5_000).unref());
    const result = await Promise.race([work, hang]);

    expect(result).not.toBe("hang");
    expect(result).toEqual([
      {
        url: "https://web.archive.org/web/20200101000000/https://bloodsucker.dev/guide",
        confidence: 0.9,
        source: "snapshot-pin",
        autoApply: true,
      },
    ]);
    // The CDX query, then one read of the capture before it is pinned.
    expect(requested).toHaveLength(2);
  }, 10_000);
});
