/**
 * Tests for src/node/blame.ts: porcelain parsing and the git blame provider.
 */

import { execFileSync } from "node:child_process";
import { promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BLAME_CONCURRENCY,
  createGit,
  createGitBlameProvider,
  nullBlameProvider,
  parseBlamePorcelain,
  type Git,
  type GitResult,
} from "../src/node/index.js";

// Real git runs take seconds each on Windows.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const A = "1111111111111111111111111111111111111111";
const B = "2222222222222222222222222222222222222222";
const ZERO = "0000000000000000000000000000000000000000";

const ok = (stdout: string): GitResult => ({ code: 0, stdout: Buffer.from(stdout), stderr: "" });

function header(sha: string, time: number, extra: string[] = []): string[] {
  return [
    "author Someone",
    "author-mail <s@example.com>",
    `author-time ${time}`,
    "author-tz +0000",
    "committer Someone",
    "committer-mail <s@example.com>",
    `committer-time ${time}`,
    "committer-tz +0000",
    `summary commit ${sha.slice(0, 4)}`,
    ...extra,
    "filename a.md",
  ];
}

const PORCELAIN = [
  `${A} 1 1 2`,
  ...header(A, 1_600_000_000),
  "\tfirst line",
  `${A} 2 2`,
  "\tsecond line with author-time 5 inside",
  `${B} 1 3 1`,
  ...header(B, 1_700_000_000, ["previous 3333333333333333333333333333333333333333 a.md"]),
  "\t\tthird line starts with a tab",
  `${A} 3 4 1`,
  "\tfourth line again from A, no headers repeated",
  `${ZERO} 5 5 1`,
  ...header(ZERO, 1_800_000_000),
  "\tuncommitted",
  "",
].join("\n");

describe("parseBlamePorcelain", () => {
  it("maps lines to author times, reusing headers given only once per commit", () => {
    const map = parseBlamePorcelain(Buffer.from(PORCELAIN));
    expect(map.get(1)).toEqual(new Date(1_600_000_000_000));
    expect(map.get(2)).toEqual(new Date(1_600_000_000_000));
    expect(map.get(3)).toEqual(new Date(1_700_000_000_000));
    expect(map.get(4)).toEqual(new Date(1_600_000_000_000));
    expect(map.get(5)).toBeNull();
    expect(map.size).toBe(5);
  });

  it("returns null for boundary commits", () => {
    const out = [`${A} 1 1 1`, ...header(A, 1_600_000_000, ["boundary"]), "\tline", `${A} 2 2 1`, "\tline", ""].join("\n");
    const map = parseBlamePorcelain(Buffer.from(out));
    expect(map.get(1)).toBeNull();
    expect(map.get(2)).toBeNull();
  });

  it("returns null for the all-zero SHA-256 id too", () => {
    const zero64 = "0".repeat(64);
    const out = [`${zero64} 1 1 1`, ...header(zero64, 1_600_000_000), "\tline", ""].join("\n");
    expect(parseBlamePorcelain(Buffer.from(out)).get(1)).toBeNull();
  });

  it("returns an empty map for garbage", () => {
    expect(parseBlamePorcelain(Buffer.from("not porcelain\n")).size).toBe(0);
  });
});

/** Fake git: answers `rev-parse --is-shallow-repository` with `shallow`, records blame calls only. */
function fakeGit(
  handler: (args: readonly string[]) => Promise<GitResult>,
  shallow = false,
): Git & { calls: Array<readonly string[]> } {
  const calls: Array<readonly string[]> = [];
  return {
    cwd: "/repo",
    calls,
    run(args) {
      if (args[0] === "rev-parse") return Promise.resolve(ok(shallow ? "true\n" : "false\n"));
      calls.push(args);
      return handler(args);
    },
  };
}

describe("createGitBlameProvider", () => {
  it("runs one hardened blame per file and memoises it", async () => {
    const git = fakeGit(async () => ok(PORCELAIN));
    const blame = createGitBlameProvider(git);
    const [l1, l3, again] = await Promise.all([
      blame.getLinkedAt("-n.md", 1),
      blame.getLinkedAt("-n.md", 3),
      blame.getLinkedAt("-n.md", 1),
    ]);
    expect(l1).toEqual(new Date(1_600_000_000_000));
    expect(l3).toEqual(new Date(1_700_000_000_000));
    expect(again).toEqual(l1);
    expect(await blame.getLinkedAt("-n.md", 99)).toBeNull();
    expect(git.calls).toEqual([["blame", "--porcelain", "--no-textconv", "--root", "--end-of-options", "--", "-n.md"]]);
  });

  it("omits --root in a shallow repository so the history cut stays a boundary", async () => {
    const git = fakeGit(async () => ok(PORCELAIN), true);
    await createGitBlameProvider(git).getLinkedAt("a.md", 1);
    expect(git.calls).toEqual([["blame", "--porcelain", "--no-textconv", "--end-of-options", "--", "a.md"]]);
  });

  it("runs at most 4 blame processes at once", async () => {
    let running = 0;
    let peak = 0;
    const git = fakeGit(async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return ok(PORCELAIN);
    });
    const blame = createGitBlameProvider(git);
    await Promise.all(Array.from({ length: 10 }, (_, i) => blame.getLinkedAt(`f${i}.md`, 1)));
    expect(BLAME_CONCURRENCY).toBe(4);
    expect(peak).toBe(4);
    expect(git.calls).toHaveLength(10);
  });

  it("returns null when git fails or the path is unsafe", async () => {
    const failing = fakeGit(async () => ({ code: 128, stdout: Buffer.alloc(0), stderr: "fatal" }));
    expect(await createGitBlameProvider(failing).getLinkedAt("a.md", 1)).toBeNull();
    const throwing = fakeGit(async () => {
      throw new Error("boom");
    });
    expect(await createGitBlameProvider(throwing).getLinkedAt("a.md", 1)).toBeNull();

    const git = fakeGit(async () => ok(PORCELAIN));
    const blame = createGitBlameProvider(git);
    for (const bad of ["../x.md", "/etc/passwd", "C:/x.md", "a/../../x.md", "a\0b.md", ""]) {
      expect(await blame.getLinkedAt(bad, 1)).toBeNull();
    }
    expect(git.calls).toHaveLength(0);
  });

  it("nullBlameProvider always returns null", async () => {
    expect(await nullBlameProvider.getLinkedAt("a.md", 1)).toBeNull();
  });
});

function hasGit(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasGit())("createGitBlameProvider against real repositories", { timeout: 120_000 }, () => {
  let dir: string;
  let env: Record<string, string>;

  beforeEach(async () => {
    dir = await fsp.realpath(await fsp.mkdtemp(join(tmpdir(), "necro-blame-")));
    env = { ...(process.env as Record<string, string>), GIT_CEILING_DIRECTORIES: dir };
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  function sh(cwd: string, args: string[], extraEnv: Record<string, string> = {}): string {
    return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...env, ...extraEnv } }).trim();
  }

  async function makeOrigin(): Promise<string> {
    const origin = join(dir, "origin");
    await fsp.mkdir(origin);
    sh(origin, ["init", "-q"]);
    sh(origin, ["config", "user.name", "Test"]);
    sh(origin, ["config", "user.email", "test@example.com"]);
    sh(origin, ["config", "commit.gpgsign", "false"]);
    sh(origin, ["config", "core.autocrlf", "false"]);
    await fsp.writeFile(join(origin, "-n.md"), "old line\n");
    sh(origin, ["add", "-A"]);
    sh(origin, ["commit", "-q", "-m", "one"], { GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z" });
    await fsp.writeFile(join(origin, "-n.md"), "old line\nnew line\n");
    sh(origin, ["commit", "-q", "-am", "two"], { GIT_AUTHOR_DATE: "2023-06-01T00:00:00Z" });
    return origin;
  }

  it("dates committed lines and returns null for uncommitted and untracked ones", async () => {
    const origin = await makeOrigin();
    await fsp.writeFile(join(origin, "-n.md"), "old line\nnew line\nlocal edit\n");
    await fsp.writeFile(join(origin, "untracked.md"), "x\n");
    const blame = createGitBlameProvider(createGit(origin, { env }));
    expect(await blame.getLinkedAt("-n.md", 1)).toEqual(new Date("2020-01-01T00:00:00Z"));
    expect(await blame.getLinkedAt("-n.md", 2)).toEqual(new Date("2023-06-01T00:00:00Z"));
    expect(await blame.getLinkedAt("-n.md", 3)).toBeNull();
    expect(await blame.getLinkedAt("untracked.md", 1)).toBeNull();
  });

  it("returns null for boundary lines in a shallow clone", async () => {
    const origin = await makeOrigin();
    const clone = join(dir, "clone");
    sh(dir, ["clone", "-q", "--depth", "1", pathToFileURL(origin).href, clone]);
    const blame = createGitBlameProvider(createGit(clone, { env: { ...env, GIT_CEILING_DIRECTORIES: dirname(clone) } }));
    expect(await blame.getLinkedAt("-n.md", 1)).toBeNull();
    expect(await blame.getLinkedAt("-n.md", 2)).toBeNull();
  });
});
