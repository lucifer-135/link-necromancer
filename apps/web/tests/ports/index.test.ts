import { afterEach, describe, expect, it } from "vitest";
import type { DnsResolver, HttpClient, HttpRequestOptions, HttpResponse } from "@link-necromancer/core/pure";
import { resetWaybackSlotForTesting } from "@link-necromancer/core/testing";
import { createApiFetch } from "../../lib/ports/api-fetch";
import { createWebPorts, nullBlame } from "../../lib/ports/index";

const TOKEN = "ghp_secretTokenValue1234567890abcdefABCD";
const SHA = "0123456789abcdef0123456789abcdef01234567";

function recordingApi(reply: (url: string) => Response) {
  const urls: string[] = [];
  const inner = (async (input: Parameters<typeof fetch>[0]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    return reply(url);
  }) as typeof globalThis.fetch;
  return { apiFetch: createApiFetch({ fetch: inner }), urls };
}

const passThrough = { run: <T>(_host: string, fn: () => Promise<T>) => fn() };

afterEach(() => {
  resetWaybackSlotForTesting();
});

describe("createWebPorts", () => {
  it("builds every port from the core factories", () => {
    const { apiFetch } = recordingApi(() => Response.json({}));
    const ports = createWebPorts({ githubToken: TOKEN, apiFetch, scheduler: passThrough });
    expect(typeof ports.http.fetch).toBe("function");
    expect(typeof ports.dns.resolve).toBe("function");
    expect(typeof ports.rdap.lookup).toBe("function");
    expect(typeof ports.wayback.cdxQuery).toBe("function");
    expect(typeof ports.github.repoTree).toBe("function");
    expect(ports.blame).toBe(nullBlame);
  });

  it("uses the given blame provider", () => {
    const { apiFetch } = recordingApi(() => Response.json({}));
    const blame = { getLinkedAt: async () => new Date(0) };
    expect(createWebPorts({ githubToken: TOKEN, apiFetch, scheduler: passThrough, blame }).blame).toBe(blame);
  });

  it("the null blame provider knows no dates", async () => {
    expect(await nullBlame.getLinkedAt("README.md", 1)).toBeNull();
  });

  it("sends GitHub calls through the api.github.com fetch with the token", async () => {
    const { apiFetch, urls } = recordingApi(() =>
      Response.json({ sha: SHA, tree: [{ path: "README.md", type: "blob", url: "https://api.github.com/x" }], truncated: false }),
    );
    const ports = createWebPorts({ githubToken: TOKEN, apiFetch, scheduler: passThrough });
    const tree = await ports.github.repoTree("octocat", "haunted-docs", "HEAD");
    expect(tree).toEqual([{ path: "README.md", type: "blob", url: "https://api.github.com/x" }]);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/^https:\/\/api\.github\.com\/repos\/octocat\/haunted-docs\/git\/trees\/HEAD/);
  });

  it("never puts the token in a thrown error message", async () => {
    const { apiFetch } = recordingApi(() =>
      Response.json({ message: `Bad credentials for ${TOKEN}` }, { status: 401 }),
    );
    const ports = createWebPorts({ githubToken: TOKEN, apiFetch, scheduler: passThrough });
    const err = await ports.github.repoTree("octocat", "haunted-docs", "HEAD").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain(TOKEN);
    expect(JSON.stringify(err)).not.toContain(TOKEN);
    expect(String((err as Error).stack)).not.toContain(TOKEN);
    expect((err as { status?: number }).status).toBe(401);
  });

  it("redacts the token from a network error too", async () => {
    const inner = (async () => {
      throw new Error(`connect failed: authorization=token ${TOKEN}`);
    }) as typeof globalThis.fetch;
    const ports = createWebPorts({ githubToken: TOKEN, apiFetch: createApiFetch({ fetch: inner }), scheduler: passThrough });
    const err = await ports.github.resolveRename("octocat", "haunted-docs").catch((e: unknown) => e);
    expect((err as Error).message).not.toContain(TOKEN);
    expect((err as Error).message).toContain("[redacted]");
  });

  it("refuses GitHub calls to any other base URL", async () => {
    const { apiFetch, urls } = recordingApi(() => Response.json({}));
    const ports = createWebPorts({ githubToken: TOKEN, apiFetch, scheduler: passThrough });
    // ownerStatus never throws; the call still goes only to api.github.com.
    await ports.github.ownerStatus("octocat");
    expect(urls.every((u) => u.startsWith("https://api.github.com/"))).toBe(true);
  });

  it("wires the Wayback client to the given HTTP client and DNS resolver", async () => {
    const seen: { url: string; options: HttpRequestOptions }[] = [];
    const http: HttpClient = {
      async fetch(url, options): Promise<HttpResponse> {
        seen.push({ url, options });
        const body = JSON.stringify([
          ["timestamp", "statuscode", "original"],
          ["20190304101010", "200", "https://old-docs.example.com/guide"],
        ]);
        return { status: 200, headers: {}, bodyText: async () => body, bodyBuffer: async () => Buffer.from(body) };
      },
    };
    const dns: DnsResolver = {
      resolve: async () => ({ status: "ok", addresses: ["207.241.237.3"] }),
      resolveNs: async () => [],
    };
    const { apiFetch } = recordingApi(() => Response.json({}));
    const ports = createWebPorts({ githubToken: TOKEN, apiFetch, scheduler: passThrough, http, dns });
    const rows = await ports.wayback.cdxQuery("https://old-docs.example.com/guide", { sort: "newest", limit: 1 });
    expect(rows).toEqual([{ timestamp: "20190304101010", status: 200, url: "https://old-docs.example.com/guide" }]);
    expect(seen).toHaveLength(1);
    expect(seen[0].url.startsWith("https://web.archive.org/cdx/search/cdx?")).toBe(true);
    expect(seen[0].options.approvedIps).toEqual(["207.241.237.3"]);
    expect(ports.http).toBe(http);
    expect(ports.dns).toBe(dns);
  });
});
