/**
 * End-to-end runs of `main()` in-process against temporary repositories with
 * hostile file and branch names. The GitHub API is a MockAgent with
 * disableNetConnect, and the link checks use offline fake ports.
 */

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../../src/main.js";
import { actionEnv, type ActionEnv } from "../support/action-env.js";
import { mockGitHub, type MockGitHub } from "../support/mock-github.js";
import { fakeNet, html, page } from "../support/net.js";
import { tempRepo, type TempRepo } from "../support/repo.js";

const POSIX = process.platform !== "win32";
const HOSTILE = [
  "a b.md",
  "$(touch pwned).md",
  "`x`.md",
  ";x;.md",
  "-n.md",
  "ü.md",
  ...(POSIX ? ['"q".md', "*.md"] : []),
];
const BRANCH_NAME = "$(touch${IFS}pwned)";
const R = "/repos/octo/repo";

const cleanup: Array<{ remove(): void }> = [];
let gh: MockGitHub | undefined;

afterEach(async () => {
  if (gh) {
    gh.agent.assertNoPendingInterceptors();
    await gh.agent.close();
    gh = undefined;
  }
  for (const c of cleanup.splice(0)) c.remove();
});

function noPwned(dir: string): void {
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      expect(e.name).not.toBe("pwned");
      if (e.isDirectory()) walk(join(d, e.name));
    }
  };
  walk(dir);
}

function hostileFiles(line: (i: number) => string): Record<string, string> {
  return Object.fromEntries(HOSTILE.map((name, i) => [`docs/${name}`, `intro\n${line(i)}`]));
}

function prSetup(fork: boolean): { repo: TempRepo; a: ActionEnv } {
  const repo = tempRepo();
  cleanup.push(repo);
  const base = repo.commit(
    { ...Object.fromEntries(HOSTILE.map((n) => [`docs/${n}`, "intro\n"])), "necromancer.config.json": '{"failOn":"ghost"}' },
    "base",
  );
  repo.git("checkout", "-q", "-b", BRANCH_NAME);
  repo.commit(hostileFiles((i) => `[gone](https://acme.dev/gone/${i})\n`), "feature");
  repo.git("checkout", "-q", "main");
  repo.git("merge", "-q", "--no-ff", "-m", "merge", "--", BRANCH_NAME);
  const head = repo.git("rev-parse", "HEAD");
  const a = actionEnv(
    {
      INPUT_MODE: "pr",
      GITHUB_EVENT_NAME: "pull_request",
      GITHUB_WORKSPACE: repo.dir,
      GITHUB_SHA: head,
      GITHUB_REF: "refs/pull/1/merge",
    },
    {
      pull_request: {
        number: 1,
        title: "$(touch pwned)",
        base: { sha: base, ref: "main", repo: { full_name: "octo/repo" } },
        head: { ref: BRANCH_NAME, repo: { full_name: fork ? "evil/repo" : "octo/repo" } },
      },
    },
  );
  cleanup.push(a);
  return { repo, a };
}

describe("Action end to end", () => {
  it("pr, same repository: creates the summary comment, then updates it on the next run", async () => {
    const { repo, a } = prSetup(false);
    gh = mockGitHub();
    gh.on("GET", "/user", 200, { login: "necro-bot" });
    gh.on("GET", `${R}/issues/1/comments`, 200, []);
    gh.on("POST", `${R}/issues/1/comments`, 201, { id: 55 });

    const code = await main({ env: a.env, stdout: a.stdout, ports: fakeNet().ports, fetch: gh.fetch });
    expect(code).toBe(1);
    const outputs = a.outputs();
    expect(outputs).toEqual({
      "sarif-file": "necromancer.sarif",
      findings: String(HOSTILE.length),
      failed: "true",
      "resurrection-pr": "",
    });
    const created = gh.seen.find((s) => s.method === "POST")!.body as { body: string };
    expect(created.body.startsWith("<!-- link-necromancer:summary -->")).toBe(true);
    for (const name of HOSTILE) expect(created.body).toContain(name.replace("|", "\\|"));
    expect(gh.seen.every((s) => s.auth === "token ghs_test_token_123")).toBe(true);

    // Second run: the comment exists and is ours, so it is updated in place.
    gh.on("GET", "/user", 200, { login: "necro-bot" });
    gh.on("GET", `${R}/issues/1/comments`, 200, [{ id: 55, body: "<!-- link-necromancer:summary -->\nold", user: { login: "necro-bot" } }]);
    gh.on("PATCH", `${R}/issues/comments/55`, 200, {});
    const again = actionEnv(a.env);
    cleanup.push(again);
    expect(await main({ env: again.env, stdout: again.stdout, ports: fakeNet().ports, fetch: gh.fetch })).toBe(1);
    expect(gh.seen.filter((s) => s.method === "POST")).toHaveLength(1);
    expect(gh.seen.filter((s) => s.method === "PATCH")).toHaveLength(1);
    noPwned(repo.dir);
  }, 180_000);

  it("pr, fork: makes no API call and writes the summary to the step summary", async () => {
    const { repo, a } = prSetup(true);
    gh = mockGitHub();
    const code = await main({ env: a.env, stdout: a.stdout, ports: fakeNet().ports, fetch: gh.fetch });
    expect(code).toBe(1);
    expect(gh.seen).toEqual([]);
    expect(a.summary()).toContain("<!-- link-necromancer:summary -->");
    expect(a.outputs().failed).toBe("true");
    const lines = a.stdout.lines();
    expect(lines[0]).toBe("::add-mask::ghs_test_token_123");
    expect(lines.some((l) => l.startsWith("::warning::") && l.includes("fork"))).toBe(true);
    noPwned(repo.dir);
  }, 180_000);

  it("patrol: publishes one Resurrection PR through blob, tree, commit, ref and pull calls", async () => {
    const repo = tempRepo();
    cleanup.push(repo);
    const head = repo.commit(hostileFiles((i) => `[moved](https://acme.dev/old/${i})\n`), "init");
    const routes = Object.fromEntries(
      HOSTILE.flatMap((_, i) => [
        [`https://acme.dev/old/${i}`, { status: 301, headers: { location: `https://acme.dev/new/${i}` } }],
        [`https://acme.dev/new/${i}`, html(page(`p${i}`))],
      ]),
    );
    const a = actionEnv({
      INPUT_MODE: "patrol",
      GITHUB_EVENT_NAME: "schedule",
      GITHUB_WORKSPACE: repo.dir,
      GITHUB_SHA: head,
      GITHUB_REF: "refs/heads/main",
    });
    cleanup.push(a);
    gh = mockGitHub();
    gh.on("GET", R, 200, { default_branch: "main" });
    gh.on("GET", `${R}/git/ref/heads/necromancer/resurrection`, 404, { message: "Not Found" });
    for (let i = 0; i < HOSTILE.length; i++) gh.on("POST", `${R}/git/blobs`, 201, { sha: String(i).padStart(40, "b") });
    gh.on("POST", `${R}/git/trees`, 201, { sha: "c".repeat(40) });
    gh.on("POST", `${R}/git/commits`, 201, { sha: "d".repeat(40) });
    gh.on("POST", `${R}/git/refs`, 201, {});
    gh.on("GET", `${R}/pulls`, 200, []);
    gh.on("POST", `${R}/pulls`, 201, { number: 8, html_url: "https://github.com/octo/repo/pull/8" });

    const code = await main({ env: a.env, stdout: a.stdout, ports: fakeNet(routes).ports, fetch: gh.fetch });
    expect(a.stdout.lines().filter((l) => l.startsWith("::error"))).toEqual([]);
    expect(code).toBe(0);
    expect(a.outputs()["resurrection-pr"]).toBe("https://github.com/octo/repo/pull/8");
    const tree = gh.seen.find((s) => s.path.endsWith("/git/trees"))!.body as { tree: Array<{ path: string }> };
    expect(tree.tree.map((e) => e.path).sort()).toEqual(HOSTILE.map((n) => `docs/${n}`).sort());
    const pr = gh.seen.find((s) => s.method === "POST" && s.path.endsWith("/pulls"))!.body as { title: string };
    expect(pr.title).toBe(`Resurrection: ${HOSTILE.length} links restored`);
    noPwned(repo.dir);
  }, 180_000);
});
