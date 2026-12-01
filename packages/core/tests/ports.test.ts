import { describe, it, expect } from "vitest";
import {
  makeMockHttpClient,
  makeMockDnsResolver,
  makeMockRdapClient,
  makeMockWaybackClient,
  makeMockGitHubClient,
  makeMockBlameProvider,
  RateLimitedError,
} from "../src/ports/mocks/index.js";
import type {
  HttpClient,
  DnsResolver,
  RdapClient,
  WaybackClient,
  GitHubClient,
  BlameProvider,
  Ports,
  HttpRequestOptions,
} from "../src/ports/index.js";

// ── Compile-time interface checks ─────────────────────────────────────────────
// Assign each mock to its interface type to verify structural compatibility.

describe("mock factories satisfy their port interfaces at compile time", () => {
  it("HttpClient mock is assignable to HttpClient", () => {
    const client: HttpClient = makeMockHttpClient([]);
    expect(client).toBeDefined();
  });

  it("DnsResolver mock is assignable to DnsResolver", () => {
    const resolver: DnsResolver = makeMockDnsResolver({ status: "ok", addresses: ["1.2.3.4"] });
    expect(resolver).toBeDefined();
  });

  it("RdapClient mock is assignable to RdapClient", () => {
    const rdap: RdapClient = makeMockRdapClient({ status: "notFound" });
    expect(rdap).toBeDefined();
  });

  it("WaybackClient mock is assignable to WaybackClient", () => {
    const wb: WaybackClient = makeMockWaybackClient({ captures: [], captureBody: "" });
    expect(wb).toBeDefined();
  });

  it("GitHubClient mock is assignable to GitHubClient", () => {
    const gh: GitHubClient = makeMockGitHubClient({});
    expect(gh).toBeDefined();
  });

  it("BlameProvider mock is assignable to BlameProvider", () => {
    const blame: BlameProvider = makeMockBlameProvider(null);
    expect(blame).toBeDefined();
  });

  it("all mocks compose into a Ports bundle", () => {
    const ports: Ports = {
      http: makeMockHttpClient([]),
      dns: makeMockDnsResolver({ status: "ok", addresses: ["1.2.3.4"] }),
      rdap: makeMockRdapClient({ status: "notFound" }),
      wayback: makeMockWaybackClient({ captures: [], captureBody: "" }),
      github: makeMockGitHubClient({}),
      blame: makeMockBlameProvider(null),
    };
    expect(ports).toBeDefined();
  });
});

// ── HttpClient mock behaviour ─────────────────────────────────────────────────

describe("makeMockHttpClient", () => {
  it("rejects calls that omit approvedIps", async () => {
    const client = makeMockHttpClient([{ status: 200, body: "ok" }]);
    // approvedIps is required by the interface, but we simulate an empty array
    // which the mock treats as "not provided"
    const opts: HttpRequestOptions = {
      method: "GET",
      redirect: "manual",
      approvedIps: [],
    };
    await expect(client.fetch("https://example.com/", opts)).rejects.toThrow(
      /approvedIps/i,
    );
  });

  it("returns the canned status and body", async () => {
    const client = makeMockHttpClient([{ status: 200, body: "hello world" }]);
    const opts: HttpRequestOptions = {
      method: "GET",
      redirect: "manual",
      approvedIps: ["1.2.3.4"],
    };
    const res = await client.fetch("https://example.com/", opts);
    expect(res.status).toBe(200);
    expect(await res.bodyText()).toBe("hello world");
  });

  it("cycles through multiple canned responses in order", async () => {
    const client = makeMockHttpClient([
      { status: 301, headers: { location: "https://example.com/new" } },
      { status: 200, body: "new page" },
    ]);
    const opts: HttpRequestOptions = {
      method: "GET",
      redirect: "manual",
      approvedIps: ["1.2.3.4"],
    };
    const r1 = await client.fetch("https://example.com/", opts);
    expect(r1.status).toBe(301);
    expect(r1.headers["location"]).toBe("https://example.com/new");

    const r2 = await client.fetch("https://example.com/new", opts);
    expect(r2.status).toBe(200);
  });

  it("throws when the response queue is exhausted", async () => {
    const client = makeMockHttpClient([{ status: 200, body: "only once" }]);
    const opts: HttpRequestOptions = {
      method: "GET",
      redirect: "manual",
      approvedIps: ["1.2.3.4"],
    };
    await client.fetch("https://example.com/", opts); // consumes the one entry
    await expect(client.fetch("https://example.com/", opts)).rejects.toThrow();
  });

  it("bodyBuffer returns a Buffer", async () => {
    const client = makeMockHttpClient([{ status: 200, body: "data" }]);
    const opts: HttpRequestOptions = {
      method: "GET",
      redirect: "manual",
      approvedIps: ["1.2.3.4"],
    };
    const res = await client.fetch("https://example.com/", opts);
    const buf = await res.bodyBuffer();
    expect(buf).toBeInstanceOf(Buffer);
    expect(buf.toString("utf8")).toBe("data");
  });
});

// ── DnsResolver mock behaviour ────────────────────────────────────────────────

describe("makeMockDnsResolver", () => {
  it("returns the canned result from resolve()", async () => {
    const resolver = makeMockDnsResolver({ status: "nxdomain" });
    const result = await resolver.resolve("example.com");
    expect(result.status).toBe("nxdomain");
  });

  it("returns resolved with addresses", async () => {
    const resolver = makeMockDnsResolver({
      status: "ok",
      addresses: ["93.184.216.34"],
    });
    const result = await resolver.resolve("example.com");
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.addresses).toEqual(["93.184.216.34"]);
    }
  });

  it("resolveNs returns the canned nameservers", async () => {
    const resolver = makeMockDnsResolver(
      { status: "ok", addresses: ["1.2.3.4"] },
      ["ns1.parking.com"],
    );
    const ns = await resolver.resolveNs("example.com");
    expect(ns).toEqual(["ns1.parking.com"]);
  });

  it("resolveNs returns empty array by default", async () => {
    const resolver = makeMockDnsResolver({ status: "ok", addresses: ["1.2.3.4"] });
    const ns = await resolver.resolveNs("example.com");
    expect(ns).toEqual([]);
  });
});

// ── RdapClient mock behaviour ─────────────────────────────────────────────────

describe("makeMockRdapClient", () => {
  it("returns notFound", async () => {
    const rdap = makeMockRdapClient({ status: "notFound" });
    const result = await rdap.lookup("example.com");
    expect(result.status).toBe("notFound");
  });

  it("returns registered with dates", async () => {
    const reg = new Date("2020-01-01");
    const exp = new Date("2025-01-01");
    const rdap = makeMockRdapClient({
      status: "registered",
      registrationDate: reg,
      expirationDate: exp,
      nameservers: ["ns1.example.com"],
    });
    const result = await rdap.lookup("example.com");
    expect(result.status).toBe("registered");
    if (result.status === "registered") {
      expect(result.registrationDate).toEqual(reg);
      expect(result.nameservers).toEqual(["ns1.example.com"]);
    }
  });

  it("returns unsupportedTld", async () => {
    const rdap = makeMockRdapClient({ status: "unsupportedTld" });
    const result = await rdap.lookup("example.invalid");
    expect(result.status).toBe("unsupportedTld");
  });

  it("returns error", async () => {
    const rdap = makeMockRdapClient({ status: "error", message: "timeout" });
    const result = await rdap.lookup("example.com");
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.message).toBe("timeout");
    }
  });
});

// ── WaybackClient mock behaviour ──────────────────────────────────────────────

describe("makeMockWaybackClient", () => {
  it("returns canned captures from cdxQuery()", async () => {
    const wb = makeMockWaybackClient({
      captures: [{ timestamp: "20200101120000", status: 200, url: "https://example.com/" }],
      captureBody: "<html>archive</html>",
    });
    const captures = await wb.cdxQuery("https://example.com/", {});
    expect(captures).toHaveLength(1);
    expect(captures[0]!.timestamp).toBe("20200101120000");
  });

  it("returns empty captures when none configured", async () => {
    const wb = makeMockWaybackClient({ captures: [], captureBody: "" });
    const captures = await wb.cdxQuery("https://example.com/", {});
    expect(captures).toHaveLength(0);
  });

  it("fetchCapture returns canned body and status 200", async () => {
    const wb = makeMockWaybackClient({
      captures: [],
      captureBody: "<html>old</html>",
      captureStatus: 200,
    });
    const resp = await wb.fetchCapture("20200101120000", "https://example.com/");
    expect(resp.status).toBe(200);
    expect(resp.body).toBe("<html>old</html>");
  });
});

// ── GitHubClient mock behaviour ───────────────────────────────────────────────

describe("makeMockGitHubClient", () => {
  it("graphqlBlame returns canned blame ranges", async () => {
    const ranges = [
      { startLine: 1, endLine: 5, commit: { authoredDate: new Date("2021-06-01") } },
    ];
    const gh = makeMockGitHubClient({ blameRanges: ranges });
    const result = await gh.graphqlBlame("owner", "repo", "README.md", "main");
    expect(result).toHaveLength(1);
    expect(result[0]!.startLine).toBe(1);
  });

  it("repoTree returns canned tree entries", async () => {
    const entries = [
      { path: "docs/index.md", type: "blob" as const, url: "https://github.com/..." },
    ];
    const gh = makeMockGitHubClient({ treeEntries: entries });
    const tree = await gh.repoTree("owner", "repo", "main");
    expect(tree).toHaveLength(1);
    expect(tree[0]!.path).toBe("docs/index.md");
  });

  it("resolveRename returns canned owner/repo", async () => {
    const gh = makeMockGitHubClient({ resolvedOwner: "new-owner", resolvedRepo: "new-repo" });
    const result = await gh.resolveRename("old-owner", "old-repo");
    expect(result.owner).toBe("new-owner");
    expect(result.repo).toBe("new-repo");
  });

  it("defaults: graphqlBlame returns [], repoTree returns [], resolveRename echoes input", async () => {
    const gh = makeMockGitHubClient({});
    expect(await gh.graphqlBlame("o", "r", "f", "ref")).toEqual([]);
    expect(await gh.repoTree("o", "r", "ref")).toEqual([]);
    const rr = await gh.resolveRename("my-owner", "my-repo");
    expect(rr).toEqual({ owner: "my-owner", repo: "my-repo" });
  });
});

// ── BlameProvider mock behaviour ──────────────────────────────────────────────

describe("makeMockBlameProvider", () => {
  it("returns the provided date", async () => {
    const d = new Date("2022-03-15");
    const blame = makeMockBlameProvider(d);
    const result = await blame.getLinkedAt("file.md", 10);
    expect(result).toEqual(d);
  });

  it("returns null when configured with null", async () => {
    const blame = makeMockBlameProvider(null);
    const result = await blame.getLinkedAt("file.md", 10);
    expect(result).toBeNull();
  });
});

// ── RateLimitedError ──────────────────────────────────────────────────────────

describe("RateLimitedError", () => {
  it("extends Error", () => {
    const err = new RateLimitedError(5);
    expect(err).toBeInstanceOf(Error);
  });

  it("carries retryAfter", () => {
    const err = new RateLimitedError(30);
    expect(err.retryAfter).toBe(30);
  });

  it("message is 'Rate limited'", () => {
    const err = new RateLimitedError(0);
    expect(err.message).toBe("Rate limited");
  });
});
