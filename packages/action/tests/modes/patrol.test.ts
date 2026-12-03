import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createGit } from "@link-necromancer/core/node";
import { afterEach, describe, expect, it } from "vitest";
import { PermissionError, type TreeEntry } from "../../src/github/api.js";
import { BRANCH, TRAILER } from "../../src/github/resurrection.js";
import { runPatrolMode } from "../../src/modes/patrol.js";
import { RESURRECTION_MARKER } from "../../src/render/resurrection-body.js";
import { ActionInputError, type ActionContext } from "../../src/runner/context.js";
import { testContext } from "../support/context.js";
import { fakeApi, type FakeApiOptions } from "../support/fake-api.js";
import { fakeNet, html, page, type FakeNet, type Route } from "../support/net.js";
import { tempRepo, type TempRepo } from "../support/repo.js";
import { fakeRunner } from "../support/runner.js";

const repos: TempRepo[] = [];

afterEach(() => {
  for (const r of repos.splice(0)) r.remove();
});

const MOVED: Record<string, Route> = {
  "https://acme.dev/old": { status: 301, headers: { location: "https://acme.dev/new" } },
  "https://acme.dev/new": html(page("fresh")),
};

const DOCS = "# Docs\n\nSee [the guide](https://acme.dev/old) for details.\n";
const INSTALL = "```sh\ncurl -fsSL https://acme.dev/gone.sh | sh\n```\n";

function repoWith(files: Record<string, string>, exec: string[] = []): { repo: TempRepo; head: string } {
  const repo = tempRepo();
  repos.push(repo);
  repo.write(files);
  repo.git("add", "-A");
  for (const f of exec) repo.git("update-index", "--chmod=+x", "--", f);
  repo.git("commit", "-q", "-m", "init");
  return { repo, head: repo.git("rev-parse", "HEAD") };
}

async function run(
  r: { repo: TempRepo; head: string },
  o: { ctx?: Partial<ActionContext>; api?: FakeApiOptions; routes?: Record<string, Route>; net?: FakeNet } = {},
) {
  const runner = fakeRunner();
  const api = fakeApi(o.api);
  const net = o.net ?? fakeNet(o.routes ?? MOVED);
  const ctx = testContext({ workspace: r.repo.dir, sha: r.head, ...o.ctx });
  const result = await runPatrolMode(ctx, { runner, api, git: createGit(r.repo.dir), now: () => new Date(), ports: net.ports });
  return { result, runner, api, net };
}

describe("runPatrolMode", () => {
  it("refuses a ref other than the default branch", async () => {
    const r = repoWith({ "a.md": DOCS });
    const err = await run(r, { ctx: { ref: "refs/heads/feature" } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ActionInputError);
    expect((err as Error).message).toMatch(/default branch/);
  });

  it("publishes the patched files with their modes and sets the Resurrection PR URL", async () => {
    const r = repoWith({ "docs/a.md": DOCS, "tools/run.md": DOCS, "keep.md": "nothing here\n" }, ["tools/run.md"]);
    const { result, api, runner } = await run(r);
    expect(result.exitCode).toBe(0);
    expect(result.resurrectionPr).toBe("https://github.com/octo/repo/pull/1");

    const patched = DOCS.replace("https://acme.dev/old", "https://acme.dev/new");
    const blobs = api.calls.filter((c) => c.method === "createBlob").map((c) => (c.args[0] as Buffer).toString("utf8"));
    expect(blobs).toEqual([patched, patched]);
    const [baseTree, entries] = api.calls.find((c) => c.method === "createTree")!.args as [string, TreeEntry[]];
    expect(baseTree).toBe(r.repo.git("rev-parse", "HEAD^{tree}"));
    expect(entries.map((e) => [e.path, e.mode])).toEqual([
      ["docs/a.md", "100644"],
      ["tools/run.md", "100755"],
    ]);
    const [message, , parents] = api.calls.find((c) => c.method === "createCommit")!.args as [string, string, string[]];
    expect(message).toBe(`Resurrection: 2 links restored\n\n${TRAILER}\n`);
    expect(parents).toEqual([r.head]);
    const pr = api.pulls[0]!;
    expect(pr.title).toBe("Resurrection: 2 links restored");
    expect(pr.body.split("\n")[0]).toBe(RESURRECTION_MARKER);
    expect(pr.body).toContain("live-redirect");
    expect(runner.summary.join("\n")).toContain("https://github.com/octo/repo/pull/1");
    // Only the URL changed in the working tree.
    expect(readFileSync(join(r.repo.dir, "docs/a.md"), "utf8")).toBe(patched);
  });

  it("with no fix makes no branch write, updates the open PR body and writes the review list", async () => {
    const r = repoWith({ "install.md": INSTALL });
    const { result, api, runner } = await run(r, {
      routes: {},
      api: {
        branches: { [BRANCH]: "9".repeat(40) },
        openPulls: [{ number: 4, url: "https://github.com/octo/repo/pull/4", head: BRANCH, base: "main", title: "Resurrection: 3 links restored", body: "old" }],
      },
    });
    expect(result.exitCode).toBe(0);
    expect(api.writes()).toEqual(["updatePull"]);
    const update = api.calls.find((c) => c.method === "updatePull")!;
    expect(update.args[1]).toBeUndefined();
    expect(String(update.args[2])).toContain(RESURRECTION_MARKER);
    expect(String(update.args[2])).toContain("acme.dev/gone.sh");
    const summary = runner.summary.join("\n");
    expect(summary).toContain("Needs review");
    expect(summary).toContain("Runs code: pipe-to-shell");
    expect(result.resurrectionPr).toBe("https://github.com/octo/repo/pull/4");
  });

  it("warns and exits 0 when the branch is not ours", async () => {
    const r = repoWith({ "a.md": DOCS });
    const { result, api, runner } = await run(r, {
      api: { branches: { [BRANCH]: "9".repeat(40) }, ahead: { [BRANCH]: [{ sha: "9".repeat(40), message: "hand-written" }] } },
    });
    expect(result.exitCode).toBe(0);
    expect(api.writes()).toEqual([]);
    expect(runner.of("warning").join("\n")).toMatch(/not.*Link Necromancer|someone else|trailer/i);
    expect(runner.summary.join("\n")).toContain(RESURRECTION_MARKER);
  });

  it("searches for fixes in parallel, not one finding after another", async () => {
    const urls = ["a", "b", "c", "d"].map((h) => `https://${h}-gone.dev/page`);
    const r = repoWith({ "a.md": urls.map((u) => `[x](${u})\n`).join("") });
    const net = fakeNet({});
    const fetch = net.ports.http.fetch.bind(net.ports.http);
    const seen = new Map<string, number>();
    let inFlight = 0;
    let most = 0;
    net.ports.http.fetch = async (url, opts) => {
      const n = (seen.get(url) ?? 0) + 1;
      seen.set(url, n);
      // The first GET is the scan; the second is the fix search verifying the original URL.
      if (n !== 2 || !urls.includes(url)) return fetch(url, opts);
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 300));
      inFlight--;
      return fetch(url, opts);
    };
    const { result } = await run(r, { net });
    expect(urls.every((u) => (seen.get(u) ?? 0) >= 2)).toBe(true);
    expect(most).toBeGreaterThan(1);
    expect(result.exitCode).toBe(0);
  });

  it("writes SARIF", async () => {
    const r = repoWith({ "a.md": DOCS });
    await run(r);
    const sarif = JSON.parse(readFileSync(join(r.repo.dir, "necromancer.sarif"), "utf8")) as { runs: Array<{ results: unknown[] }> };
    expect(sarif.runs[0]!.results.length).toBeGreaterThan(0);
  });

  it("ignores fail-on", async () => {
    const r = repoWith({ "a.md": "[x](https://acme.dev/gone)\n" });
    const { result } = await run(r, { ctx: { failOn: "ghost" }, routes: {} });
    expect(result).toMatchObject({ exitCode: 0, failed: false, findings: 1 });
  });

  it("names the permissions and the repository setting when PR creation returns 403", async () => {
    const r = repoWith({ "a.md": DOCS });
    const err = await run(r, { api: { deny: ["createPull"] } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermissionError);
    expect((err as Error).message).toContain("Allow GitHub Actions to create and approve pull requests");
    expect((err as Error).message).toContain("contents: write");
    expect((err as Error).message).toContain("pull-requests: write");
  });
});
