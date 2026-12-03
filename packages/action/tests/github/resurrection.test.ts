import { afterEach, describe, expect, it } from "vitest";
import { PermissionError, createApi } from "../../src/github/api.js";
import { BRANCH, TRAILER, publishResurrection } from "../../src/github/resurrection.js";
import { testContext } from "../support/context.js";
import { mockGitHub, type MockGitHub } from "../support/mock-github.js";

const R = "/repos/octo/repo";
const HEAD_SHA = "1".repeat(40);
const HEAD_TREE = "2".repeat(40);

let gh: MockGitHub;

afterEach(async () => {
  gh.agent.assertNoPendingInterceptors();
  await gh.agent.close();
});

function setup(): ReturnType<typeof createApi> {
  gh = mockGitHub();
  return createApi(testContext(), { fetch: gh.fetch });
}

const input = {
  headSha: HEAD_SHA,
  headTree: HEAD_TREE,
  defaultBranch: "main",
  files: [
    { path: "docs/a b.md", content: Buffer.from("new a\n"), mode: "100644" as const },
    { path: "scripts/run.md", content: Buffer.from("new b\n"), mode: "100755" as const },
  ],
  title: "Resurrection: 2 links restored",
  body: "<!-- link-necromancer:resurrection -->\nbody",
};

function writePath(): void {
  gh.on("POST", `${R}/git/blobs`, 201, { sha: "b1".padEnd(40, "0") });
  gh.on("POST", `${R}/git/blobs`, 201, { sha: "b2".padEnd(40, "0") });
  gh.on("POST", `${R}/git/trees`, 201, { sha: "t".padEnd(40, "0").replace("t", "3") });
  gh.on("POST", `${R}/git/commits`, 201, { sha: "4".repeat(40) });
}

describe("publishResurrection", () => {
  it("creates blob → tree → commit → ref → PR for a new branch", async () => {
    const api = setup();
    gh.on("GET", `${R}/git/ref/heads/${BRANCH}`, 404, { message: "Not Found" });
    writePath();
    gh.on("POST", `${R}/git/refs`, 201, { ref: `refs/heads/${BRANCH}` });
    gh.on("GET", `${R}/pulls`, 200, []);
    gh.on("POST", `${R}/pulls`, 201, { number: 9, html_url: "https://github.com/octo/repo/pull/9" });

    const r = await publishResurrection(api, input);
    expect(r).toEqual({ status: "published", url: "https://github.com/octo/repo/pull/9" });
    expect(gh.seen.map((s) => `${s.method} ${s.path.split("?")[0]}`)).toEqual([
      `GET ${R}/git/ref/heads/${BRANCH}`,
      `POST ${R}/git/blobs`,
      `POST ${R}/git/blobs`,
      `POST ${R}/git/trees`,
      `POST ${R}/git/commits`,
      `POST ${R}/git/refs`,
      `GET ${R}/pulls`,
      `POST ${R}/pulls`,
    ]);

    const blobs = gh.seen.filter((s) => s.path.endsWith("/git/blobs")).map((s) => s.body);
    expect(blobs).toEqual([
      { content: Buffer.from("new a\n").toString("base64"), encoding: "base64" },
      { content: Buffer.from("new b\n").toString("base64"), encoding: "base64" },
    ]);
    const tree = gh.seen.find((s) => s.path.endsWith("/git/trees"))!.body as { base_tree: string; tree: unknown[] };
    expect(tree.base_tree).toBe(HEAD_TREE);
    expect(tree.tree).toEqual([
      { path: "docs/a b.md", mode: "100644", type: "blob", sha: "b1".padEnd(40, "0") },
      { path: "scripts/run.md", mode: "100755", type: "blob", sha: "b2".padEnd(40, "0") },
    ]);
    const commit = gh.seen.find((s) => s.path.endsWith("/git/commits"))!.body as { message: string; parents: string[] };
    expect(commit.parents).toEqual([HEAD_SHA]);
    expect(commit.message).toBe(`${input.title}\n\n${TRAILER}\n`);
    const ref = gh.seen.find((s) => s.path.endsWith("/git/refs"))!.body;
    expect(ref).toEqual({ ref: `refs/heads/${BRANCH}`, sha: "4".repeat(40) });
    const pr = gh.seen.find((s) => s.method === "POST" && s.path.endsWith("/pulls"))!.body;
    expect(pr).toEqual({ head: BRANCH, base: "main", title: input.title, body: input.body });
  });

  it("force-updates our existing branch and updates the open PR instead of opening another", async () => {
    const api = setup();
    gh.on("GET", `${R}/git/ref/heads/${BRANCH}`, 200, { object: { sha: "5".repeat(40) } });
    gh.on("GET", `${R}/compare/main...${BRANCH}`, 200, {
      commits: [{ sha: "5".repeat(40), commit: { message: `Resurrection: 1 links restored\n\n${TRAILER}\n` } }],
    });
    writePath();
    gh.on("PATCH", `${R}/git/refs/heads/${BRANCH}`, 200, {});
    gh.on("GET", `${R}/pulls`, 200, [{ number: 3, html_url: "https://github.com/octo/repo/pull/3" }]);
    gh.on("PATCH", `${R}/pulls/3`, 200, {});

    expect(await publishResurrection(api, input)).toEqual({ status: "published", url: "https://github.com/octo/repo/pull/3" });
    const patch = gh.seen.find((s) => s.path.endsWith(`/git/refs/heads/${BRANCH}`))!.body;
    expect(patch).toEqual({ sha: "4".repeat(40), force: true });
    expect(gh.seen.some((s) => s.method === "POST" && s.path.endsWith("/pulls"))).toBe(false);
  });

  it("returns branch-not-ours and writes nothing when a commit lacks the trailer", async () => {
    const api = setup();
    gh.on("GET", `${R}/git/ref/heads/${BRANCH}`, 200, { object: { sha: "5".repeat(40) } });
    gh.on("GET", `${R}/compare/main...${BRANCH}`, 200, {
      commits: [
        { sha: "5".repeat(40), commit: { message: `Resurrection: 1 links restored\n\n${TRAILER}\n` } },
        { sha: "6".repeat(40), commit: { message: `my own work\n\nmentions ${TRAILER} in passing` } },
      ],
    });
    expect(await publishResurrection(api, input)).toEqual({ status: "branch-not-ours" });
    expect(gh.seen.every((s) => s.method === "GET")).toBe(true);
  });

  it("turns a 403 on PR creation into PermissionError", async () => {
    const api = setup();
    gh.on("GET", `${R}/git/ref/heads/${BRANCH}`, 404, { message: "Not Found" });
    writePath();
    gh.on("POST", `${R}/git/refs`, 201, {});
    gh.on("GET", `${R}/pulls`, 200, []);
    gh.on("POST", `${R}/pulls`, 403, { message: "GitHub Actions is not permitted to create or approve pull requests." });
    const err = await publishResurrection(api, input).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermissionError);
    expect((err as PermissionError).permission).toBe("pull-requests: write");
  });
});
