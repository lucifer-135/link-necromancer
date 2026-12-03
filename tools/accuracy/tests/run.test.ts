import type { DnsResolver, DnsResult, HttpClient, HttpResponse, Ports } from "@link-necromancer/core";
import {
  makeMockBlameProvider,
  makeMockGitHubClient,
  makeMockRdapClient,
  makeMockWaybackClient,
} from "@link-necromancer/core/testing";
import { describe, expect, it } from "vitest";
import type { LabelledLink } from "../src/labels.js";
import { gate, runAccuracy } from "../src/run.js";

const ALIVE = "https://www.w3.org/standards/";
const GONE = "https://www.w3.org/standards/removed-page";
const NO_HOST = "https://nx.w3.org/page";
const RESERVED = "https://example.invalid/";

const PAGE = `<!doctype html><html><head><title>Standards</title></head><body><main>
<h1>Standards</h1><p>${"The consortium develops open standards for the web so that it keeps working for everyone. ".repeat(20)}</p>
</main></body></html>`;

function response(status: number, body = "", headers: Record<string, string> = {}): HttpResponse {
  return {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
    bodyText: async () => body,
    bodyBuffer: async () => Buffer.from(body, "utf8"),
  };
}

/** Answers by URL: the live page is 200, everything else (including soft-404 probes) is 404. */
const http: HttpClient = {
  async fetch(url, options) {
    if (options.approvedIps.length === 0) throw new Error("fetch without approved IPs");
    if (url === ALIVE) return response(200, options.method === "HEAD" ? "" : PAGE);
    return response(404, options.method === "HEAD" ? "" : "<html><title>Not found</title><body>Not found</body></html>");
  },
};

const dns: DnsResolver = {
  async resolve(hostname): Promise<DnsResult> {
    if (hostname === "nx.w3.org") return { status: "nxdomain" };
    return { status: "ok", addresses: ["151.101.1.1"] };
  },
  async resolveNs() {
    return [];
  },
};

function ports(): Ports {
  return {
    http,
    dns,
    rdap: makeMockRdapClient({
      status: "registered",
      registrationDate: new Date("1994-10-01T00:00:00Z"),
      expirationDate: null,
      nameservers: [],
    }),
    wayback: makeMockWaybackClient({ captures: [], captureBody: "" }),
    github: makeMockGitHubClient({}),
    blame: makeMockBlameProvider(null),
  };
}

function label(url: string, expected: LabelledLink["expected"], confirmed = true): LabelledLink {
  return { url, expected, note: "test", confirmed };
}

describe("gate", () => {
  const confirmed = [label(ALIVE, "alive"), label(GONE, "ghost")];
  const unconfirmed = [label(ALIVE, "alive"), label(GONE, "ghost", false)];

  it("runs a fully confirmed list as a real run", () => {
    expect(gate(confirmed, { draft: false })).toEqual({ ok: true, draft: false });
  });

  it("refuses to give a rate from entries that are not confirmed", () => {
    const result = gate(unconfirmed, { draft: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/1 of 2 entries.*not confirmed.*--draft/);
  });

  it("allows an unconfirmed list with --draft, as a draft", () => {
    expect(gate(unconfirmed, { draft: true })).toEqual({ ok: true, draft: true });
  });

  it("marks a confirmed list run with --draft as a draft", () => {
    expect(gate(confirmed, { draft: true })).toEqual({ ok: true, draft: true });
  });

  it("refuses an empty list", () => {
    expect(gate([], { draft: true }).ok).toBe(false);
  });
});

describe("runAccuracy", () => {
  it("checks the list once with checkUrls and computes the rates from the results", async () => {
    const entries = [label(ALIVE, "alive"), label(GONE, "ghost"), label(NO_HOST, "alive"), label(RESERVED, "unknown")];
    const ticks = [1_000, 4_500];
    const report = await runAccuracy(entries, {
      draft: false,
      ports: ports(),
      commit: "0123456789abcdef0123456789abcdef01234567",
      now: () => new Date("2026-01-02T03:04:05.000Z"),
      clock: () => ticks.shift() ?? 0,
    });

    expect(report.results.map((r) => `${r.verdict}/${r.reasonCode}`)).toEqual([
      "alive/ok",
      "ghost/http-404",
      "ghost/dns-nxdomain",
      "unknown/skipped",
    ]);
    expect(report.measures.aliveLabelled).toBe(2);
    expect(report.measures.falseDead).toBe(1);
    expect(report.measures.falseDeadRate).toBe(0.5);
    const ghost = report.measures.perVerdict.find((v) => v.verdict === "ghost");
    expect(ghost).toEqual({ verdict: "ghost", results: 2, matched: 1, share: 0.5 });
    expect(report.runTimeMs).toBe(3_500);
    expect(report.linkCount).toBe(4);
    expect(report.date).toBe("2026-01-02T03:04:05.000Z");
    expect(report.commit).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(report.draft).toBe(false);
  });

  it("passes linkedAt to the check as a Date", async () => {
    const seen: Array<Date | undefined> = [];
    const report = await runAccuracy([{ ...label(RESERVED, "unknown"), linkedAt: "2019-03-04" }], {
      draft: true,
      ports: ports(),
      commit: "abc1234",
      check: async (targets) => {
        seen.push(...targets.map((t) => t.linkedAt));
        return targets.map((t) => ({ canonicalUrl: t.url, verdict: "unknown" as const, reasonCode: "skipped" as const }));
      },
    });
    expect(seen).toEqual([new Date("2019-03-04T00:00:00.000Z")]);
    expect(report.draft).toBe(true);
  });
});
