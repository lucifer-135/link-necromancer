import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RepoError, type Git } from "@link-necromancer/core/node";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/main.js";
import { actionEnv, type ActionEnv } from "./support/action-env.js";
import { fakeNet } from "./support/net.js";
import { tempRepo, type TempRepo } from "./support/repo.js";

const cleanup: Array<{ remove(): void }> = [];

afterEach(() => {
  for (const c of cleanup.splice(0)) c.remove();
});

function track<T extends { remove(): void }>(x: T): T {
  cleanup.push(x);
  return x;
}

/** A merge-commit checkout of a fork pull request (no API calls), adding `added` to a.md. */
function forkPr(added: string, baseFiles: Record<string, string> = {}): { repo: TempRepo; a: ActionEnv } {
  const repo = track(tempRepo());
  const base = repo.commit({ "a.md": "intro\n", ...baseFiles }, "base");
  repo.git("checkout", "-q", "-b", "feature");
  repo.commit({ "a.md": `intro\n${added}` }, "feature");
  repo.git("checkout", "-q", "main");
  repo.git("merge", "-q", "--no-ff", "-m", "merge", "feature");
  const head = repo.git("rev-parse", "HEAD");
  const a = track(
    actionEnv(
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
          base: { sha: base, repo: { full_name: "octo/repo" } },
          head: { repo: { full_name: "fork/repo" } },
        },
      },
    ),
  );
  return { repo, a };
}

describe("main", () => {
  it("masks the token on the first stdout line, even when the inputs are invalid", async () => {
    const a = track(actionEnv({ INPUT_MODE: "nope" }));
    expect(await main({ env: a.env, stdout: a.stdout })).toBe(2);
    expect(a.stdout.lines()[0]).toBe("::add-mask::ghs_test_token_123");
    expect(a.stdout.lines().some((l) => l.startsWith("::error::") && l.includes("mode"))).toBe(true);
  });

  it("exits 2 for a pr run on a push event", async () => {
    const a = track(actionEnv({ INPUT_MODE: "pr", GITHUB_EVENT_NAME: "push", GITHUB_WORKSPACE: process.cwd(), GITHUB_SHA: "a".repeat(40) }));
    expect(await main({ env: a.env, stdout: a.stdout })).toBe(2);
    expect(a.stdout.lines().filter((l) => l.startsWith("::error::"))).toHaveLength(1);
  });

  it("exits 0 and sets every output for a clean pull request", async () => {
    const { a, repo } = forkPr("no links here\n");
    expect(await main({ env: a.env, stdout: a.stdout, ports: fakeNet().ports })).toBe(0);
    expect(a.outputs()).toEqual({
      "sarif-file": "necromancer.sarif",
      findings: "0",
      failed: "false",
      "resurrection-pr": "",
    });
    expect(statSync(join(repo.dir, "necromancer.sarif")).isFile()).toBe(true);
  });

  it("exits 1 when the failure threshold is met", async () => {
    const { a } = forkPr("[x](https://acme.dev/gone)\n");
    a.env["INPUT_FAIL-ON"] = "ghost";
    expect(await main({ env: a.env, stdout: a.stdout, ports: fakeNet().ports })).toBe(1);
    expect(a.outputs()).toMatchObject({ findings: "1", failed: "true" });
    expect(a.summary()).toContain("link-necromancer:summary");
    expect(a.stdout.lines().some((l) => l.startsWith("::warning file=a.md,line=2,"))).toBe(true);
  });

  it("exits 2 with ::error:: naming the rule for an invalid base links.lock", async () => {
    const { a } = forkPr("[x](https://acme.dev/gone)\n", { "links.lock": '{"lockfileVersion":2,"links":{}}' });
    expect(await main({ env: a.env, stdout: a.stdout, ports: fakeNet().ports })).toBe(2);
    const err = a.stdout.lines().find((l) => l.startsWith("::error::"));
    expect(err).toMatch(/links\.lock/);
  });

  it("turns an unexpected throw into ::error:: and exit 2, with the stack only in ::debug::", async () => {
    const { a } = forkPr("no links\n");
    const appendFile = (path: string, data: string): void => {
      if (path === a.env.GITHUB_OUTPUT) throw new TypeError("disk on fire");
      void data;
    };
    expect(await main({ env: a.env, stdout: a.stdout, ports: fakeNet().ports, appendFile })).toBe(2);
    const lines = a.stdout.lines();
    const errors = lines.filter((l) => l.startsWith("::error::"));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("disk on fire");
    expect(errors[0]).not.toMatch(/ at .*main\.ts/);
    expect(lines.some((l) => l.startsWith("::debug::") && /main\.ts/.test(l))).toBe(true);
  });

  it("reports a git failure as itself, not as a missing checkout", async () => {
    const { a } = forkPr("no links\n");
    const slowGit = (cwd: string): Git => ({
      cwd,
      run: async () => {
        throw new RepoError("git was stopped after 30000 ms", "GIT_FAILED");
      },
    });
    expect(await main({ env: a.env, stdout: a.stdout, ports: fakeNet().ports, createGit: slowGit })).toBe(2);
    const errors = a.stdout.lines().filter((l) => l.startsWith("::error::"));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("git was stopped after 30000 ms");
    expect(errors[0]).not.toContain("not a git checkout");
  });

  it("says not a git checkout when git answers that the workspace is not a work tree", async () => {
    const { a } = forkPr("no links\n");
    const notRepo = (cwd: string): Git => ({
      cwd,
      run: async (args) =>
        args[0] === "version"
          ? { code: 0, stdout: Buffer.from("git version 2.47.0\n"), stderr: "" }
          : { code: 128, stdout: Buffer.alloc(0), stderr: "fatal: not a git repository" },
    });
    expect(await main({ env: a.env, stdout: a.stdout, ports: fakeNet().ports, createGit: notRepo })).toBe(2);
    expect(a.stdout.lines().find((l) => l.startsWith("::error::"))).toContain("not a git checkout");
  });

  it("reports a refused repository (safe.directory) as a git failure, not as a missing checkout", async () => {
    const { a } = forkPr("no links\n");
    const refused = (cwd: string): Git => ({
      cwd,
      run: async (args) =>
        args[0] === "version"
          ? { code: 0, stdout: Buffer.from("git version 2.47.0\n"), stderr: "" }
          : {
              code: 128,
              stdout: Buffer.alloc(0),
              stderr: "fatal: detected dubious ownership in repository\nhint: git config --global --add safe.directory /w",
            },
    });
    expect(await main({ env: a.env, stdout: a.stdout, ports: fakeNet().ports, createGit: refused })).toBe(2);
    const errors = a.stdout.lines().filter((l) => l.startsWith("::error::"));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("git failed: fatal: detected dubious ownership in repository");
    expect(errors[0]).not.toContain("not a git checkout");
  });

  it("reports a git that does not answer git version as a git failure", async () => {
    const { a } = forkPr("no links\n");
    const broken = (cwd: string): Git => ({
      cwd,
      run: async () => ({ code: 1, stdout: Buffer.alloc(0), stderr: "error: cannot run git-core" }),
    });
    expect(await main({ env: a.env, stdout: a.stdout, ports: fakeNet().ports, createGit: broken })).toBe(2);
    const errors = a.stdout.lines().filter((l) => l.startsWith("::error::"));
    expect(errors[0]).toContain("git failed: error: cannot run git-core");
    expect(errors[0]).not.toContain("not a git checkout");
  });

  it("never logs the token outside the mask command", async () => {
    const { a } = forkPr("[x](https://acme.dev/gone)\n");
    await main({ env: a.env, stdout: a.stdout, ports: fakeNet().ports });
    expect(a.stdout.lines().slice(1).some((l) => l.includes("ghs_test_token_123"))).toBe(false);
  });

  it("has no @actions/* import in src", () => {
    const src = fileURLToPath(new URL("../src", import.meta.url));
    const files: string[] = [];
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else if (e.name.endsWith(".ts")) files.push(join(d, e.name));
      }
    };
    walk(src);
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) expect(readFileSync(f, "utf8")).not.toMatch(/["']@actions\//);
  });
});
