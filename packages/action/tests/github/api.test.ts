import { MockAgent, fetch as undiciFetch, type Dispatcher } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PermissionError, createApi } from "../../src/github/api.js";
import type { ActionContext } from "../../src/runner/context.js";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function context(apiUrl = "https://api.github.com"): ActionContext {
  return {
    mode: "pr",
    token: "ghs_test_token",
    configPath: "necromancer.config.json",
    sarifFile: "necromancer.sarif",
    workspace: "/w",
    eventName: "pull_request",
    repository: { owner: "octo", repo: "repo" },
    ref: "refs/pull/1/merge",
    sha: "a".repeat(40),
    apiUrl,
    runUrl: "https://github.com/octo/repo/actions/runs/1",
  };
}

let agent: MockAgent;

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
});

afterEach(async () => {
  agent.assertNoPendingInterceptors();
  await agent.close();
});

/**
 * Adapts undici's fetch, bound to the MockAgent, to the global fetch type. The
 * two Response types differ between undici versions, so the response is copied.
 */
function fetchVia(dispatcher: Dispatcher): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const r = await undiciFetch(url, {
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: typeof init?.body === "string" ? init.body : undefined,
      dispatcher,
    });
    const empty = r.status === 204 || r.status === 304;
    return new Response(empty ? null : await r.arrayBuffer(), {
      status: r.status,
      statusText: r.statusText,
      headers: Object.fromEntries(r.headers),
    });
  };
}

function api(apiUrl?: string) {
  return createApi(context(apiUrl), { fetch: fetchVia(agent) });
}

interface Seen {
  method: string;
  path: string;
  body: unknown;
  auth: string | undefined;
}

/** Intercepts one request and records what was sent. */
function expectCall(
  origin: string,
  method: string,
  path: string,
  status: number,
  data: unknown,
  seen: Seen[] = [],
  headers: Record<string, string> = {},
): Seen[] {
  agent
    .get(origin)
    // Octokit percent-encodes path parameters such as `heads/x`; compare decoded paths.
    .intercept({ method, path: (p) => decodeURIComponent(p.split("?")[0]!) === path })
    .reply((req) => {
      const raw = typeof req.body === "string" ? req.body : "";
      const h = req.headers as Record<string, string | undefined>;
      seen.push({ method, path: req.path, body: raw === "" ? undefined : JSON.parse(raw), auth: h.authorization });
      return { statusCode: status, data: JSON.stringify(data), responseOptions: { headers: { ...JSON_HEADERS, ...headers } } };
    });
  return seen;
}

const GH = "https://api.github.com";

describe("createApi", () => {
  it("uses GITHUB_API_URL as the base URL and sends the token", async () => {
    const seen = expectCall("https://ghe.example", "GET", "/api/v3/repos/octo/repo", 200, { default_branch: "trunk" });
    expect(await api("https://ghe.example/api/v3").getDefaultBranch()).toBe("trunk");
    expect(seen[0]!.auth).toBe("token ghs_test_token");
  });

  it("identity() returns the login of the token owner", async () => {
    expectCall(GH, "GET", "/user", 200, { login: "necro-bot" });
    const a = api();
    expect(await a.identity()).toBe("necro-bot");
    // Memoised: no second request.
    expect(await a.identity()).toBe("necro-bot");
  });

  it.each([401, 403])("identity() falls back to github-actions[bot] on %i", async (status) => {
    expectCall(GH, "GET", "/user", status, { message: "Resource not accessible by integration" });
    expect(await api().identity()).toBe("github-actions[bot]");
  });

  it("identity() rethrows other errors", async () => {
    expectCall(GH, "GET", "/user", 500, { message: "boom" });
    await expect(api().identity()).rejects.toThrow();
  });

  it("listIssueComments follows pagination", async () => {
    const path = "/repos/octo/repo/issues/7/comments";
    expectCall(GH, "GET", path, 200, [{ id: 1, body: "one", user: { login: "a" } }], [], {
      link: `<${GH}${path}?per_page=100&page=2>; rel="next", <${GH}${path}?per_page=100&page=2>; rel="last"`,
    });
    expectCall(GH, "GET", path, 200, [
      { id: 2, body: null, user: null },
      { id: 3, body: "three", user: { login: "b" } },
    ]);
    const out: Array<{ id: number; body: string; author: string }> = [];
    for await (const c of api().listIssueComments(7)) out.push(c);
    expect(out).toEqual([
      { id: 1, body: "one", author: "a" },
      { id: 2, body: "", author: "" },
      { id: 3, body: "three", author: "b" },
    ]);
  });

  it("creates and updates issue comments", async () => {
    const seen: Seen[] = [];
    expectCall(GH, "POST", "/repos/octo/repo/issues/7/comments", 201, { id: 9 }, seen);
    expectCall(GH, "PATCH", "/repos/octo/repo/issues/comments/9", 200, { id: 9 }, seen);
    const a = api();
    await a.createIssueComment(7, "hello");
    await a.updateIssueComment(9, "bye");
    expect(seen.map((s) => s.body)).toEqual([{ body: "hello" }, { body: "bye" }]);
  });

  it.each([
    [401, "pull-requests: write"],
    [403, "pull-requests: write"],
  ] as const)("a %i on createIssueComment becomes PermissionError(%s)", async (status, permission) => {
    expectCall(GH, "POST", "/repos/octo/repo/issues/7/comments", status, { message: "nope" });
    const err = await api()
      .createIssueComment(7, "x")
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(PermissionError);
    expect(err).toMatchObject({ status, permission });
    expect(err instanceof PermissionError ? err.message : "").not.toContain("ghs_test_token");
  });

  it("maps 403 on branch and pull request writes to the right permission", async () => {
    expectCall(GH, "POST", "/repos/octo/repo/git/blobs", 403, { message: "nope" });
    expectCall(GH, "POST", "/repos/octo/repo/pulls", 403, { message: "nope" });
    expectCall(GH, "PATCH", "/repos/octo/repo/issues/comments/1", 403, { message: "nope" });
    const a = api();
    await expect(a.createBlob(Buffer.from("x"))).rejects.toMatchObject({ permission: "contents: write", status: 403 });
    await expect(a.createPull("h", "main", "t", "b")).rejects.toMatchObject({
      permission: "pull-requests: write",
      status: 403,
    });
    await expect(a.updateIssueComment(1, "b")).rejects.toBeInstanceOf(PermissionError);
  });

  it("other HTTP errors are not PermissionError", async () => {
    expectCall(GH, "POST", "/repos/octo/repo/pulls", 422, { message: "Validation Failed" });
    const err = await api()
      .createPull("h", "main", "t", "b")
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(PermissionError);
  });

  it("createBlob sends base64 content", async () => {
    const seen = expectCall(GH, "POST", "/repos/octo/repo/git/blobs", 201, { sha: "blob1" });
    const content = Buffer.from([0xff, 0x00, 0x41, 0xe2, 0x80, 0xa6]);
    expect(await api().createBlob(content)).toBe("blob1");
    expect(seen[0]!.body).toEqual({ content: content.toString("base64"), encoding: "base64" });
  });

  it("createTree, createCommit send the given data", async () => {
    const seen: Seen[] = [];
    expectCall(GH, "POST", "/repos/octo/repo/git/trees", 201, { sha: "tree1" }, seen);
    expectCall(GH, "POST", "/repos/octo/repo/git/commits", 201, { sha: "commit1" }, seen);
    const a = api();
    expect(await a.createTree("base", [{ path: "docs/a b.md", mode: "100755", sha: "blob1" }])).toBe("tree1");
    expect(await a.createCommit("msg", "tree1", ["parent"])).toBe("commit1");
    expect(seen[0]!.body).toEqual({
      base_tree: "base",
      tree: [{ path: "docs/a b.md", mode: "100755", type: "blob", sha: "blob1" }],
    });
    expect(seen[1]!.body).toEqual({ message: "msg", tree: "tree1", parents: ["parent"] });
  });

  it("setBranch creates a missing branch", async () => {
    const seen = expectCall(GH, "POST", "/repos/octo/repo/git/refs", 201, { ref: "refs/heads/x" });
    await api().setBranch("necromancer/resurrection", "c1", false);
    expect(seen[0]!.body).toEqual({ ref: "refs/heads/necromancer/resurrection", sha: "c1" });
  });

  it("setBranch force-updates an existing branch", async () => {
    const seen = expectCall(GH, "PATCH", "/repos/octo/repo/git/refs/heads/necromancer/resurrection", 200, {});
    await api().setBranch("necromancer/resurrection", "c2", true);
    expect(seen[0]!.body).toEqual({ sha: "c2", force: true });
  });

  it("getBranchSha returns the SHA, or null for a missing branch", async () => {
    expectCall(GH, "GET", "/repos/octo/repo/git/ref/heads/necromancer/resurrection", 200, { object: { sha: "s1" } });
    expectCall(GH, "GET", "/repos/octo/repo/git/ref/heads/necromancer/resurrection", 404, { message: "Not Found" });
    const a = api();
    expect(await a.getBranchSha("necromancer/resurrection")).toBe("s1");
    expect(await a.getBranchSha("necromancer/resurrection")).toBeNull();
  });

  it("commitsAhead lists commits with their messages across pages", async () => {
    const page = (n: number, start: number) =>
      Array.from({ length: n }, (_, i) => ({ sha: `s${start + i}`, commit: { message: `m${start + i}` } }));
    const path = "/repos/octo/repo/compare/main...necromancer/resurrection";
    expectCall(GH, "GET", path, 200, { commits: page(100, 0) });
    expectCall(GH, "GET", path, 200, { commits: page(3, 100) });
    const out = await api().commitsAhead("main", "necromancer/resurrection");
    expect(out).toHaveLength(103);
    expect(out[102]).toEqual({ sha: "s102", message: "m102" });
  });

  it("findOpenPull returns the first open pull request from the branch, or null", async () => {
    const seen: Seen[] = [];
    expectCall(GH, "GET", "/repos/octo/repo/pulls", 200, [{ number: 5, html_url: "https://github.com/octo/repo/pull/5" }], seen);
    expectCall(GH, "GET", "/repos/octo/repo/pulls", 200, [], seen);
    const a = api();
    expect(await a.findOpenPull("necromancer/resurrection", "main")).toEqual({
      number: 5,
      url: "https://github.com/octo/repo/pull/5",
    });
    expect(await a.findOpenPull("necromancer/resurrection", "main")).toBeNull();
    const query = new URLSearchParams(seen[0]!.path.split("?")[1]);
    expect(query.get("head")).toBe("octo:necromancer/resurrection");
    expect(query.get("base")).toBe("main");
    expect(query.get("state")).toBe("open");
  });

  it("createPull returns the URL and updatePull sends title and body", async () => {
    const seen: Seen[] = [];
    expectCall(GH, "POST", "/repos/octo/repo/pulls", 201, { number: 6, html_url: "https://github.com/octo/repo/pull/6" }, seen);
    expectCall(GH, "PATCH", "/repos/octo/repo/pulls/6", 200, {}, seen);
    const a = api();
    expect(await a.createPull("necromancer/resurrection", "main", "T", "B")).toBe("https://github.com/octo/repo/pull/6");
    await a.updatePull(6, "T2", "B2");
    expect(seen[0]!.body).toEqual({ head: "necromancer/resurrection", base: "main", title: "T", body: "B" });
    expect(seen[1]!.body).toEqual({ title: "T2", body: "B2" });
  });

  it("updatePull without a title sends only the body", async () => {
    const seen: Seen[] = [];
    expectCall(GH, "PATCH", "/repos/octo/repo/pulls/6", 200, {}, seen);
    await api().updatePull(6, undefined, "B3");
    expect(seen[0]!.body).toEqual({ body: "B3" });
  });

  it("makes no request outside the API origin", async () => {
    // disableNetConnect makes any unmocked request fail; a call with no interceptor must reject.
    await expect(api().getDefaultBranch()).rejects.toThrow();
  });
});
