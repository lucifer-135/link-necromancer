import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HttpError } from "../../lib/http/errors";
import { createApiFetch } from "../../lib/ports/api-fetch";
import { createGitHubPlan } from "../../lib/ports/github-plan";

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../fixtures/web/github");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const TOKEN = "ghp_fixtureTokenValue000000000000000000";

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf8");
}

interface Call {
  url: string;
  headers: Headers;
}

type Route = (url: string) => Response;

function json(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { "content-type": "application/json", ...headers } });
}

function setup(route: Route) {
  const calls: Call[] = [];
  const inner = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, headers: new Headers(init?.headers) });
    return route(url);
  }) as typeof globalThis.fetch;
  const apiFetch = createApiFetch({ fetch: inner, now: () => 1_764_760_000_000 });
  const github = createGitHubPlan({ fetch: apiFetch, token: TOKEN, now: () => 1_764_760_000_000 });
  return { github, calls, apiFetch };
}

const happy: Route = (url) => {
  if (url === "https://api.github.com/repos/octocat/haunted-docs") return json(fixture("repo.json"));
  if (url === "https://api.github.com/repos/octocat/haunted-docs/branches/main") return json(fixture("branch.json"));
  if (url === `https://api.github.com/repos/octocat/haunted-docs/git/trees/${SHA}?recursive=1`) {
    return json(fixture("tree.json"));
  }
  if (url === "https://api.github.com/rate_limit") return json(fixture("rate-limit.json"));
  return json('{"message":"Not Found"}', 404);
};

async function httpErrorOf(p: Promise<unknown>): Promise<HttpError> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(HttpError);
  return err as HttpError;
}

describe("getRepo", () => {
  it("returns the default branch and sends the token only as a header", async () => {
    const { github, calls } = setup(happy);
    expect(await github.getRepo("octocat", "haunted-docs")).toEqual({ defaultBranch: "main" });
    expect(calls).toHaveLength(1);
    expect(calls[0].headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(calls[0].headers.get("accept")).toBe("application/vnd.github+json");
    expect(calls[0].url).not.toContain(TOKEN);
  });

  it("maps a 404 to repo-not-found", async () => {
    const { github } = setup(happy);
    const err = await httpErrorOf(github.getRepo("octocat", "missing"));
    expect(err.status).toBe(404);
    expect(err.code).toBe("repo-not-found");
    expect(err.message).toBe("Repository not found or not public");
  });

  it("maps private: true to repo-not-found", async () => {
    const { github } = setup(() => json(fixture("repo-private.json")));
    const err = await httpErrorOf(github.getRepo("octocat", "secret-docs"));
    expect(err.status).toBe(404);
    expect(err.code).toBe("repo-not-found");
  });

  it("percent-encodes the owner and repo", async () => {
    const { github, calls } = setup(() => json(fixture("repo.json")));
    await github.getRepo("octocat", "a.b_c-d");
    expect(calls[0].url).toBe("https://api.github.com/repos/octocat/a.b_c-d");
  });

  it("maps a 5xx to github-unavailable without the upstream body", async () => {
    const { github } = setup(() => json('{"message":"upstream secret detail"}', 502));
    const err = await httpErrorOf(github.getRepo("octocat", "haunted-docs"));
    expect(err.status).toBe(502);
    expect(err.code).toBe("github-unavailable");
    expect(err.message).not.toContain("upstream secret detail");
  });

  it("maps a network failure to github-unavailable without the token", async () => {
    const { github } = setup(() => {
      throw new Error(`socket hang up for ${TOKEN}`);
    });
    const err = await httpErrorOf(github.getRepo("octocat", "haunted-docs"));
    expect(err.code).toBe("github-unavailable");
    expect(err.message).not.toContain(TOKEN);
  });

  it("maps an exhausted rate limit to github-budget with Retry-After from the reset time", async () => {
    const { github } = setup(() =>
      json('{"message":"API rate limit exceeded"}', 403, {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(1_764_760_000 + 90),
        "x-ratelimit-resource": "core",
      }),
    );
    const err = await httpErrorOf(github.getRepo("octocat", "haunted-docs"));
    expect(err.status).toBe(503);
    expect(err.code).toBe("github-budget");
    expect(err.headers["retry-after"]).toBe("90");
  });

  it("treats a 403 that is not a rate limit as github-unavailable", async () => {
    const { github } = setup(() => json('{"message":"Forbidden"}', 403));
    expect((await httpErrorOf(github.getRepo("octocat", "haunted-docs"))).code).toBe("github-unavailable");
  });

  it("rejects a body that is not the expected shape", async () => {
    const { github } = setup(() => json('{"private":false}'));
    expect((await httpErrorOf(github.getRepo("octocat", "haunted-docs"))).code).toBe("github-unavailable");
  });
});

describe("getBranchSha", () => {
  it("returns the commit SHA of the default branch", async () => {
    const { github, calls } = setup(happy);
    expect(await github.getBranchSha("octocat", "haunted-docs", "main")).toBe(SHA);
    expect(calls[0].url).toBe("https://api.github.com/repos/octocat/haunted-docs/branches/main");
  });

  it("encodes a branch name with a slash", async () => {
    const { github, calls } = setup(() => json(fixture("branch.json")));
    await github.getBranchSha("octocat", "haunted-docs", "release/v1");
    expect(calls[0].url).toBe("https://api.github.com/repos/octocat/haunted-docs/branches/release%2Fv1");
  });

  it("refuses a commit id that is not a full SHA", async () => {
    const { github } = setup(() => json('{"commit":{"sha":"main"}}'));
    expect((await httpErrorOf(github.getBranchSha("octocat", "haunted-docs", "main"))).code).toBe("github-unavailable");
  });

  it("maps a 404 to repo-not-found", async () => {
    const { github } = setup(happy);
    expect((await httpErrorOf(github.getBranchSha("octocat", "haunted-docs", "gone"))).code).toBe("repo-not-found");
  });
});

describe("getTree", () => {
  it("keeps size, mode and type of every entry", async () => {
    const { github, calls } = setup(happy);
    const tree = await github.getTree("octocat", "haunted-docs", SHA);
    expect(calls[0].url).toBe(`https://api.github.com/repos/octocat/haunted-docs/git/trees/${SHA}?recursive=1`);
    expect(tree.truncated).toBe(false);
    expect(tree.entries).toEqual([
      { path: "README.md", type: "blob", mode: "100644", size: 412 },
      { path: "docs", type: "tree", mode: "040000" },
      { path: "docs/setup guide.md", type: "blob", mode: "100644", size: 88 },
      { path: "docs/link.md", type: "blob", mode: "120000", size: 9 },
      { path: "vendor/theme", type: "commit", mode: "160000" },
      { path: "package.json", type: "blob", mode: "100755", size: 120 },
    ]);
  });

  it("passes truncated through", async () => {
    const body = JSON.parse(fixture("tree.json")) as { truncated: boolean };
    body.truncated = true;
    const { github } = setup(() => json(JSON.stringify(body)));
    expect((await github.getTree("octocat", "haunted-docs", SHA)).truncated).toBe(true);
  });

  it("drops malformed entries", async () => {
    const body = {
      tree: [
        { path: "ok.md", type: "blob", mode: "100644", size: 3 },
        { path: 7, type: "blob", mode: "100644" },
        { path: "x.md", type: "weird", mode: "100644" },
        { path: "y.md", type: "blob", mode: "100644", size: -1 },
      ],
      truncated: false,
    };
    const { github } = setup(() => json(JSON.stringify(body)));
    expect((await github.getTree("octocat", "haunted-docs", SHA)).entries).toEqual([
      { path: "ok.md", type: "blob", mode: "100644", size: 3 },
      { path: "y.md", type: "blob", mode: "100644" },
    ]);
  });

  it("refuses a ref that is not a full SHA", async () => {
    const { github, calls } = setup(happy);
    await expect(github.getTree("octocat", "haunted-docs", "main")).rejects.toBeInstanceOf(HttpError);
    expect(calls).toHaveLength(0);
  });
});

describe("refreshRateLimit", () => {
  it("records the core and graphql budgets from GET /rate_limit", async () => {
    const { github, apiFetch } = setup(happy);
    await github.refreshRateLimit();
    expect(apiFetch.budget.get("core")).toMatchObject({ remaining: 4988, reset: 1764763200 });
    expect(apiFetch.budget.get("graphql")).toMatchObject({ remaining: 4700, reset: 1764763500 });
    expect(apiFetch.budget.isBelowReserve()).toBe(false);
  });

  it("marks the budget low when graphql points are under the reserve", async () => {
    const body = JSON.parse(fixture("rate-limit.json")) as { resources: { graphql: { remaining: number } } };
    body.resources.graphql.remaining = 499;
    const { github, apiFetch } = setup(() => json(JSON.stringify(body)));
    await github.refreshRateLimit();
    expect(apiFetch.budget.isBelowReserve()).toBe(true);
    expect(apiFetch.budget.retryAfterS()).toBe(3500);
  });

  it("maps a failure to github-unavailable", async () => {
    const { github } = setup(() => json("{}", 500));
    expect((await httpErrorOf(github.refreshRateLimit())).code).toBe("github-unavailable");
  });
});

describe("signal", () => {
  it("passes the caller's signal to fetch", async () => {
    let seen: AbortSignal | undefined | null;
    const inner = (async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      seen = init?.signal;
      return json(fixture("repo.json"));
    }) as typeof globalThis.fetch;
    const github = createGitHubPlan({ fetch: createApiFetch({ fetch: inner }), token: TOKEN });
    const controller = new AbortController();
    await github.getRepo("octocat", "haunted-docs", controller.signal);
    expect(seen).toBeDefined();
    controller.abort();
    expect(seen?.aborted).toBe(true);
  });
});
