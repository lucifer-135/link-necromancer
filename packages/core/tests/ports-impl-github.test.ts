/**
 * Tests for src/ports/github-impl.ts — GitHubClient over Octokit.
 * Octokit's fetch is pointed at undici's fetch with a MockAgent dispatcher,
 * so no request leaves the process.
 */

import { MockAgent, fetch as undiciFetch } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGitHubClient } from "../src/ports/github-impl.js";

const API = "https://api.github.com";
let agent: MockAgent;

function mockFetch(): typeof globalThis.fetch {
  return ((input: string | URL | Request, init?: RequestInit) =>
    undiciFetch(input as Parameters<typeof undiciFetch>[0], {
      ...(init as Parameters<typeof undiciFetch>[1]),
      dispatcher: agent,
    })) as unknown as typeof globalThis.fetch;
}

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
});

afterEach(async () => {
  await agent.close();
});

const json = { headers: { "content-type": "application/json" } };

describe("graphqlBlame", () => {
  it("returns BlameRange[] with authoredDate as Date and sends the token", async () => {
    let sentBody: unknown;
    let sentAuth: string | undefined;
    agent
      .get(API)
      .intercept({
        path: "/graphql",
        method: "POST",
        body: (b) => {
          sentBody = JSON.parse(b);
          return true;
        },
        headers: (h) => {
          sentAuth = (h as Record<string, string>)["authorization"];
          return true;
        },
      })
      .reply(
        200,
        {
          data: {
            repository: {
              object: {
                blame: {
                  ranges: [
                    { startingLine: 1, endingLine: 4, commit: { authoredDate: "2019-01-02T03:04:05Z" } },
                    { startingLine: 5, endingLine: 5, commit: { authoredDate: "2021-06-07T00:00:00Z" } },
                  ],
                },
              },
            },
          },
        },
        json,
      );

    const gh = createGitHubClient({ token: "t0ken", fetch: mockFetch() });
    const ranges = await gh.graphqlBlame("o", "r", "docs/a.md", "main");
    expect(ranges).toEqual([
      { startLine: 1, endLine: 4, commit: { authoredDate: new Date("2019-01-02T03:04:05Z") } },
      { startLine: 5, endLine: 5, commit: { authoredDate: new Date("2021-06-07T00:00:00Z") } },
    ]);
    expect(sentAuth).toBe("token t0ken");
    expect(sentBody).toMatchObject({
      variables: { owner: "o", repo: "r", path: "docs/a.md", ref: "main" },
    });
    expect(String((sentBody as { query: string }).query)).toContain("blame(path: $path)");
  });

  it("returns [] when the ref does not resolve to a commit", async () => {
    agent
      .get(API)
      .intercept({ path: "/graphql", method: "POST" })
      .reply(200, { data: { repository: { object: null } } }, json);
    const gh = createGitHubClient({ token: "t", fetch: mockFetch() });
    expect(await gh.graphqlBlame("o", "r", "a.md", "nope")).toEqual([]);
  });
});

describe("repoTree", () => {
  it("calls GET /repos/{owner}/{repo}/git/trees/{ref}?recursive=1 and maps entries", async () => {
    agent
      .get(API)
      .intercept({ path: "/repos/o/r/git/trees/main?recursive=1", method: "GET" })
      .reply(
        200,
        {
          sha: "abc",
          truncated: false,
          tree: [
            { path: "README.md", type: "blob", url: `${API}/repos/o/r/git/blobs/1` },
            { path: "docs", type: "tree", url: `${API}/repos/o/r/git/trees/2` },
            { path: "vendor/sub", type: "commit", url: `${API}/x` },
          ],
        },
        json,
      );
    const gh = createGitHubClient({ fetch: mockFetch() });
    expect(await gh.repoTree("o", "r", "main")).toEqual([
      { path: "README.md", type: "blob", url: `${API}/repos/o/r/git/blobs/1` },
      { path: "docs", type: "tree", url: `${API}/repos/o/r/git/trees/2` },
    ]);
  });

  it("works without a token and sends no authorization header", async () => {
    let auth: string | undefined = "unset";
    agent
      .get(API)
      .intercept({
        path: "/repos/o/r/git/trees/main?recursive=1",
        headers: (h) => {
          auth = (h as Record<string, string>)["authorization"];
          return true;
        },
      })
      .reply(200, { tree: [] }, json);
    await createGitHubClient({ fetch: mockFetch() }).repoTree("o", "r", "main");
    expect(auth).toBeUndefined();
  });
});

describe("resolveRename", () => {
  it("follows the REST redirect and returns the new owner and repo", async () => {
    const pool = agent.get(API);
    pool
      .intercept({ path: "/repos/old-owner/old-name", method: "GET" })
      .reply(301, { message: "Moved Permanently", url: `${API}/repositories/42` }, {
        headers: { location: `${API}/repositories/42`, "content-type": "application/json" },
      });
    pool
      .intercept({ path: "/repositories/42", method: "GET" })
      .reply(200, { id: 42, name: "new-name", full_name: "new-owner/new-name", owner: { login: "new-owner" } }, json);
    const gh = createGitHubClient({ token: "t", fetch: mockFetch() });
    expect(await gh.resolveRename("old-owner", "old-name")).toEqual({ owner: "new-owner", repo: "new-name" });
  });

  it("returns the same names when the repo was not renamed", async () => {
    agent
      .get(API)
      .intercept({ path: "/repos/o/r", method: "GET" })
      .reply(200, { name: "r", full_name: "o/r", owner: { login: "o" } }, json);
    expect(await createGitHubClient({ fetch: mockFetch() }).resolveRename("o", "r")).toEqual({
      owner: "o",
      repo: "r",
    });
  });

  it("rejects on 404", async () => {
    agent
      .get(API)
      .intercept({ path: "/repos/o/gone", method: "GET" })
      .reply(404, { message: "Not Found" }, json);
    await expect(createGitHubClient({ fetch: mockFetch() }).resolveRename("o", "gone")).rejects.toMatchObject({
      status: 404,
    });
  });
});
