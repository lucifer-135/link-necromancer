/**
 * Tests for src/node/ports.ts: createNodePorts.
 */

import { afterEach, describe, expect, it } from "vitest";
import { MockAgent } from "undici";
import { createNodePorts, type Git, type GitResult } from "../src/node/index.js";

interface Seen {
  url: string;
  authorization: string | null;
}

function fakeFetch(seen: Seen[]): typeof globalThis.fetch {
  return async (input, init) => {
    const req = new Request(input, init);
    seen.push({ url: req.url, authorization: req.headers.get("authorization") });
    return new Response(JSON.stringify({ owner: { login: "new-owner" }, name: "new-name" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

const savedToken = process.env.GITHUB_TOKEN;

afterEach(() => {
  if (savedToken === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = savedToken;
});

describe("createNodePorts", () => {
  it("returns a complete Ports bundle", () => {
    const ports = createNodePorts({});
    for (const key of ["http", "dns", "rdap", "wayback", "github", "blame"] as const) {
      expect(ports[key]).toBeDefined();
    }
    expect(typeof ports.http.fetch).toBe("function");
    expect(typeof ports.dns.resolve).toBe("function");
    expect(typeof ports.rdap.lookup).toBe("function");
    expect(typeof ports.wayback.cdxQuery).toBe("function");
    expect(typeof ports.github.resolveRename).toBe("function");
  });

  it("uses a null blame provider without git and the git blame provider with it", async () => {
    expect(await createNodePorts({}).blame.getLinkedAt("a.md", 1)).toBeNull();

    const calls: Array<readonly string[]> = [];
    const porcelain = [
      "1111111111111111111111111111111111111111 1 1 1",
      "author-time 1600000000",
      "filename a.md",
      "\tline",
      "",
    ].join("\n");
    const git: Git = {
      cwd: "/repo",
      async run(args): Promise<GitResult> {
        if (args[0] === "rev-parse") return { code: 0, stdout: Buffer.from("false\n"), stderr: "" };
        calls.push(args);
        return { code: 0, stdout: Buffer.from(porcelain), stderr: "" };
      },
    };
    const ports = createNodePorts({ git });
    expect(await ports.blame.getLinkedAt("a.md", 1)).toEqual(new Date(1_600_000_000_000));
    expect(calls).toHaveLength(1);
  });

  it("takes the GitHub token only from options, never from the environment", async () => {
    process.env.GITHUB_TOKEN = "env-token-must-not-be-used";

    const anonymous: Seen[] = [];
    const a = createNodePorts({ githubFetch: fakeFetch(anonymous) });
    await expect(a.github.resolveRename("o", "r")).resolves.toEqual({ owner: "new-owner", repo: "new-name" });
    expect(anonymous).toHaveLength(1);
    expect(anonymous[0].authorization).toBeNull();

    const authed: Seen[] = [];
    const b = createNodePorts({ githubToken: "option-token", githubFetch: fakeFetch(authed) });
    await b.github.resolveRename("o", "r");
    expect(authed[0].authorization).toContain("option-token");
    expect(authed[0].url.startsWith("https://api.github.com/")).toBe(true);
  });

  it("treats an empty token as no token", async () => {
    const seen: Seen[] = [];
    await createNodePorts({ githubToken: "", githubFetch: fakeFetch(seen) }).github.resolveRename("o", "r");
    expect(seen[0].authorization).toBeNull();
  });

  it("routes HTTP through an injected dispatcher, offline", async () => {
    const agent = new MockAgent();
    agent.disableNetConnect();
    agent.get("https://example.org").intercept({ path: "/x", method: "GET" }).reply(200, "hello");
    const ports = createNodePorts({ http: { dispatcher: agent } });
    const res = await ports.http.fetch("https://example.org/x", {
      method: "GET",
      redirect: "manual",
      approvedIps: ["93.184.215.14"],
    });
    expect(res.status).toBe(200);
    expect(await res.bodyText()).toBe("hello");
    await agent.close();
  });

  it("uses the injected DNS resolver for the dns port", async () => {
    const ports = createNodePorts({
      dns: {
        resolver: {
          resolve4: async () => ["93.184.215.14"],
          resolve6: async () => [],
          resolveNs: async () => ["ns1.example.net"],
        },
      },
    });
    expect(await ports.dns.resolve("example.org")).toEqual({ status: "ok", addresses: ["93.184.215.14"] });
  });
});
