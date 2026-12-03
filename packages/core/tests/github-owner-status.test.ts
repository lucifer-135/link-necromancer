/**
 * Tests for GitHubClient.ownerStatus: the Octokit implementation in
 * src/ports/github-impl.ts (MockAgent, no live network) and the mock in
 * src/ports/mocks/github.ts.
 */

import { MockAgent, fetch as undiciFetch } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGitHubClient } from "../src/ports/github-impl.js";
import { makeMockGitHubClient } from "../src/ports/mocks/github.js";

const API = "https://api.github.com";
let agent: MockAgent;

function mockFetch(): typeof globalThis.fetch {
  return ((input: string | URL | Request, init?: RequestInit) =>
    undiciFetch(input as Parameters<typeof undiciFetch>[0], {
      ...(init as Parameters<typeof undiciFetch>[1]),
      dispatcher: agent,
    })) as unknown as typeof globalThis.fetch;
}

const json = { headers: { "content-type": "application/json" } };

describe("createGitHubClient().ownerStatus", () => {
  beforeEach(() => {
    agent = new MockAgent();
    agent.disableNetConnect();
  });

  afterEach(async () => {
    await agent.close();
  });

  it("returns 'exists' for 200 on GET /users/{owner}", async () => {
    agent.get(API).intercept({ path: "/users/octocat", method: "GET" }).reply(200, { login: "octocat" }, json);
    const gh = createGitHubClient({ fetch: mockFetch() });
    expect(await gh.ownerStatus("octocat")).toBe("exists");
    agent.assertNoPendingInterceptors();
  });

  it("returns 'missing' for 404", async () => {
    agent.get(API).intercept({ path: "/users/gone-owner", method: "GET" }).reply(404, { message: "Not Found" }, json);
    const gh = createGitHubClient({ fetch: mockFetch() });
    expect(await gh.ownerStatus("gone-owner")).toBe("missing");
  });

  it("returns 'unknown' for 403, 429 and 5xx", async () => {
    for (const status of [403, 429, 500, 503]) {
      agent.get(API).intercept({ path: "/users/someone", method: "GET" }).reply(status, { message: "x" }, json);
      const gh = createGitHubClient({ fetch: mockFetch() });
      expect(await gh.ownerStatus("someone")).toBe("unknown");
    }
  });

  it("returns 'unknown' when the request fails", async () => {
    agent.get(API).intercept({ path: "/users/someone", method: "GET" }).replyWithError(new Error("socket hang up"));
    const gh = createGitHubClient({ fetch: mockFetch() });
    expect(await gh.ownerStatus("someone")).toBe("unknown");
  });

  it("returns 'unknown' without a request for a name GitHub cannot have", async () => {
    const gh = createGitHubClient({ fetch: mockFetch() });
    for (const bad of ["", "-lead", "trail-", "two--dashes", "a/b", "../x", "x".repeat(40), "naïve", "a b"]) {
      expect(await gh.ownerStatus(bad)).toBe("unknown");
    }
  });

  it("sends the token when one is configured", async () => {
    let auth: string | undefined;
    agent
      .get(API)
      .intercept({
        path: "/users/octocat",
        method: "GET",
        headers: (h) => {
          auth = (h as Record<string, string>)["authorization"];
          return true;
        },
      })
      .reply(200, { login: "octocat" }, json);
    const gh = createGitHubClient({ token: "t0k", fetch: mockFetch() });
    await gh.ownerStatus("octocat");
    expect(auth).toBe("token t0k");
  });
});

describe("makeMockGitHubClient().ownerStatus", () => {
  it("defaults to 'exists'", async () => {
    expect(await makeMockGitHubClient({}).ownerStatus("anyone")).toBe("exists");
  });

  it("answers from a map, with 'exists' for owners not listed", async () => {
    const gh = makeMockGitHubClient({ ownerStatuses: { gone: "missing", flaky: "unknown" } });
    expect(await gh.ownerStatus("gone")).toBe("missing");
    expect(await gh.ownerStatus("flaky")).toBe("unknown");
    expect(await gh.ownerStatus("other")).toBe("exists");
  });

  it("does not treat prototype names as listed owners", async () => {
    const gh = makeMockGitHubClient({ ownerStatuses: { gone: "missing" } });
    expect(await gh.ownerStatus("constructor")).toBe("exists");
    expect(await gh.ownerStatus("__proto__")).toBe("exists");
  });

  it("records the owners it was asked about", async () => {
    const asked: string[] = [];
    const gh = makeMockGitHubClient({ ownerCalls: asked });
    await gh.ownerStatus("a");
    await gh.ownerStatus("b");
    expect(asked).toEqual(["a", "b"]);
  });
});
