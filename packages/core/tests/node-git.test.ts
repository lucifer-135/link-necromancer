/**
 * Tests for src/node/git.ts: the hardened git runner shared by the CLI,
 * the Action and the MCP server.
 */

import { execFileSync } from "node:child_process";
import { promises as fsp } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { delimiter, dirname, join, parse, posix, resolve, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findGitOnPath, isSkippedPathEntry } from "../src/node/git.js";
import {
  GIT_MAX_BUFFER,
  GIT_PREFIX,
  GIT_TIMEOUT_MS,
  RepoError,
  createGit,
  isSafeRef,
  isWorkTree,
  resolveCommit,
  workTreeStatus,
  type ExecFileLike,
} from "../src/node/index.js";

// Real git runs take seconds each on Windows.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

/** An absolute git path outside every cwd used with the spy. */
const FAKE_GIT = resolve("/opt/fake-git/bin/git");

interface Call {
  file: string;
  args: readonly string[];
  options: Parameters<ExecFileLike>[2];
}

function spyExec(
  reply: (args: readonly string[]) => { error?: Error; stdout?: string; stderr?: string } = () => ({ stdout: "" }),
): { calls: Call[]; exec: ExecFileLike } {
  const calls: Call[] = [];
  const exec: ExecFileLike = (file, args, options, callback) => {
    calls.push({ file, args, options });
    const r = reply(args);
    setImmediate(() =>
      callback(r.error ?? null, Buffer.from(r.stdout ?? ""), Buffer.from(r.stderr ?? "")),
    );
  };
  return { calls, exec };
}

function exitError(code: number): Error {
  return Object.assign(new Error(`exit ${code}`), { code });
}

function hasGit(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("createGit: process hardening", () => {
  it("runs git with shell false, the fixed prefix and the hardened environment", async () => {
    const { calls, exec } = spyExec(() => ({ stdout: "ok" }));
    const git = createGit("/repo", {
      execFile: exec,
      gitPath: FAKE_GIT,
      env: {
        PATH: "/usr/bin",
        GIT_EXTERNAL_DIFF: "evil",
        GIT_PAGER: "evil",
        PAGER: "evil",
        GIT_ASKPASS: "evil",
        SSH_ASKPASS: "evil",
        GITHUB_TOKEN: "secret",
        GIT_DIR: "/elsewhere/.git",
      },
    });

    const result = await git.run(["status"]);
    expect(result.code).toBe(0);
    expect(result.stdout.toString()).toBe("ok");

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.file).toBe(FAKE_GIT);
    expect(call.options.shell).toBe(false);
    expect(call.options.cwd).toBe("/repo");
    expect(call.options.windowsHide).toBe(true);
    expect(call.options.timeout).toBe(GIT_TIMEOUT_MS);
    expect(call.options.maxBuffer).toBe(GIT_MAX_BUFFER);
    expect(GIT_TIMEOUT_MS).toBe(30_000);
    expect(GIT_MAX_BUFFER).toBe(16 * 1024 * 1024);

    expect(call.args.slice(0, GIT_PREFIX.length)).toEqual(GIT_PREFIX);
    expect(call.args.slice(GIT_PREFIX.length)).toEqual(["status"]);
    for (const required of [
      "--no-pager",
      "--literal-pathspecs",
      "core.quotePath=false",
      "core.fsmonitor=false",
      `core.hooksPath=${devNull}`,
      "protocol.allow=never",
    ]) {
      expect(GIT_PREFIX).toContain(required);
    }

    const env = call.options.env ?? {};
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(env.GIT_OPTIONAL_LOCKS).toBe("0");
    expect(env.GIT_NO_LAZY_FETCH).toBe("1");
    expect(env.PATH).toBe("/usr/bin");
    for (const removed of [
      "GIT_EXTERNAL_DIFF",
      "GIT_PAGER",
      "PAGER",
      "GIT_ASKPASS",
      "SSH_ASKPASS",
      "GITHUB_TOKEN",
      "GIT_DIR",
    ]) {
      expect(env).not.toHaveProperty(removed);
    }
  });

  it("removes variables whatever their case (Windows env names are case-insensitive)", async () => {
    const { calls, exec } = spyExec();
    const git = createGit("/repo", { execFile: exec, env: { git_pager: "x", Github_Token: "y" }, gitPath: FAKE_GIT });
    await git.run(["status"]);
    const keys = Object.keys(calls[0].options.env ?? {}).map((k) => k.toUpperCase());
    expect(keys).not.toContain("GIT_PAGER");
    expect(keys).not.toContain("GITHUB_TOKEN");
  });

  it("never lets an argument replace the prefix or reach a shell", async () => {
    const { calls, exec } = spyExec();
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
    await git.run(["ls-files", "-z", "--", "$(touch pwned).md", "`x`.md", ";x;.md"]);
    expect(calls[0].options.shell).toBe(false);
    expect(calls[0].args.slice(-3)).toEqual(["$(touch pwned).md", "`x`.md", ";x;.md"]);
  });

  it("returns a non-zero exit code instead of throwing", async () => {
    const { exec } = spyExec(() => ({ error: exitError(128), stderr: "fatal: nope" }));
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
    const r = await git.run(["rev-parse"]);
    expect(r.code).toBe(128);
    expect(r.stderr).toBe("fatal: nope");
  });

  it("throws GIT_FAILED when git cannot start, times out or overflows", async () => {
    const enoent = Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
    const killed = Object.assign(new Error("killed"), { killed: true, signal: "SIGTERM" });
    const overflow = Object.assign(new Error("maxBuffer"), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" });
    for (const error of [enoent, killed, overflow]) {
      const { exec } = spyExec(() => ({ error }));
      const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
      await expect(git.run(["status"])).rejects.toMatchObject({ name: "RepoError", code: "GIT_FAILED" });
    }
  });

  it("runs at most 4 git processes at once", async () => {
    let running = 0;
    let peak = 0;
    const exec: ExecFileLike = (_file, _args, _options, callback) => {
      running++;
      peak = Math.max(peak, running);
      setTimeout(() => {
        running--;
        callback(null, Buffer.alloc(0), Buffer.alloc(0));
      }, 5);
    };
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
    await Promise.all(Array.from({ length: 12 }, () => git.run(["status"])));
    expect(peak).toBe(4);
  });
});

describe("workTreeStatus: a failing git is not reported as 'not a work tree'", () => {
  const notRepo = { error: exitError(128), stderr: "fatal: not a git repository (or any of the parent directories): .git\n" };

  it("is inside when rev-parse prints true", async () => {
    const { exec } = spyExec(() => ({ stdout: "true\n" }));
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
    expect(await workTreeStatus(git)).toEqual({ kind: "inside" });
    expect(await isWorkTree(git)).toBe(true);
  });

  it("is outside when rev-parse prints false (inside .git)", async () => {
    const { exec } = spyExec(() => ({ stdout: "false\n" }));
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
    expect(await workTreeStatus(git)).toEqual({ kind: "outside" });
  });

  it("is outside when rev-parse fails and git itself still answers", async () => {
    const { calls, exec } = spyExec((args) => (args.includes("version") ? { stdout: "git version 2.45.0\n" } : notRepo));
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
    expect(await workTreeStatus(git)).toEqual({ kind: "outside" });
    expect(await isWorkTree(git)).toBe(false);
    expect(calls.some((c) => c.args.slice(GIT_PREFIX.length)[0] === "version")).toBe(true);
  });

  it("is git-failed when git cannot start, and isWorkTree keeps answering false", async () => {
    const enoent = Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
    const { exec } = spyExec(() => ({ error: enoent }));
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
    expect(await workTreeStatus(git)).toEqual({ kind: "git-failed", message: "git was not found on PATH" });
    expect(await isWorkTree(git)).toBe(false);
  });

  it("is git-failed when git is not on PATH", async () => {
    const git = createGit("/repo", { env: {}, gitPath: null });
    expect(await workTreeStatus(git)).toMatchObject({ kind: "git-failed" });
  });

  it("is git-failed when git refuses the repository (safe.directory)", async () => {
    const stderr =
      "fatal: detected dubious ownership in repository at '/repo'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory /repo\n";
    const { exec } = spyExec((args) => (args.includes("version") ? { stdout: "git version 2.45.0\n" } : { error: exitError(128), stderr }));
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
    expect(await workTreeStatus(git)).toEqual({
      kind: "git-failed",
      message: "git failed: fatal: detected dubious ownership in repository at '/repo'",
    });
  });

  it("is git-failed when rev-parse fails and git version fails too", async () => {
    const { exec } = spyExec(() => ({ error: exitError(1), stderr: "error: broken install\n" }));
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
    expect(await workTreeStatus(git)).toEqual({ kind: "git-failed", message: "git failed: error: broken install" });
  });

  it("resolveCommit throws GIT_FAILED, not NOT_A_REPO, when git itself fails", async () => {
    const enoent = Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
    const { exec } = spyExec(() => ({ error: enoent }));
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
    await expect(resolveCommit(git, "main")).rejects.toMatchObject({ code: "GIT_FAILED" });
  });

  it("resolveCommit still throws NOT_A_REPO outside a work tree", async () => {
    const { exec } = spyExec((args) => (args.includes("version") ? { stdout: "git version 2.45.0\n" } : notRepo));
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
    await expect(resolveCommit(git, "main")).rejects.toMatchObject({ code: "NOT_A_REPO" });
  });
});

describe("isSafeRef and resolveCommit argument checks", () => {
  it.each(["-x", "--output=x", "", "a b", "HEAD:file", "x\0y", "a".repeat(201), "--end-of-options"])(
    "rejects %j without spawning git",
    async (ref) => {
      const { calls, exec } = spyExec();
      const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
      expect(isSafeRef(ref)).toBe(false);
      await expect(resolveCommit(git, ref)).rejects.toMatchObject({ code: "BAD_REF" });
      expect(calls).toHaveLength(0);
    },
  );

  it.each(["HEAD", "HEAD~1", "main", "origin/main", "v1.0.0", "HEAD@{1}", "abc^2", "feature/x-y_z"])(
    "accepts %j",
    (ref) => {
      expect(isSafeRef(ref)).toBe(true);
    },
  );

  it("puts --end-of-options directly before the ref", async () => {
    const sha = "a".repeat(40);
    const { calls, exec } = spyExec((args) =>
      args.includes("--is-inside-work-tree") ? { stdout: "true\n" } : { stdout: `${sha}\n` },
    );
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: FAKE_GIT });
    await expect(resolveCommit(git, "main")).resolves.toBe(sha);
    const revParse = calls[calls.length - 1].args.slice(GIT_PREFIX.length);
    expect(revParse).toEqual(["rev-parse", "--verify", "--quiet", "--end-of-options", "main^{commit}"]);
  });
});

describe.skipIf(!hasGit())("resolveCommit and isWorkTree against real repositories", { timeout: 120_000 }, () => {
  let dir: string;
  let ceiling: Record<string, string>;

  beforeEach(async () => {
    dir = await fsp.realpath(await fsp.mkdtemp(join(tmpdir(), "necro-git-")));
    // Stop git from finding a repository above the temp directory.
    ceiling = { ...(process.env as Record<string, string>), GIT_CEILING_DIRECTORIES: dirname(dir) };
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  function sh(cwd: string, args: string[]): string {
    return execFileSync("git", args, { cwd, encoding: "utf8", env: ceiling }).trim();
  }

  async function initRepo(path: string): Promise<string> {
    await fsp.mkdir(path, { recursive: true });
    sh(path, ["init", "-q"]);
    sh(path, ["config", "user.name", "Test"]);
    sh(path, ["config", "user.email", "test@example.com"]);
    sh(path, ["config", "commit.gpgsign", "false"]);
    await fsp.writeFile(join(path, "a.md"), "hello\n");
    sh(path, ["add", "a.md"]);
    sh(path, ["commit", "-q", "-m", "first"]);
    return sh(path, ["rev-parse", "HEAD"]);
  }

  it("resolves a real ref to its commit SHA", async () => {
    const repo = join(dir, "repo");
    const head = await initRepo(repo);
    const git = createGit(repo, { env: ceiling });
    expect(await isWorkTree(git)).toBe(true);
    await expect(resolveCommit(git, "HEAD")).resolves.toBe(head);
  });

  it("throws BAD_REF for an unknown ref and MISSING_COMMIT for an absent SHA", async () => {
    const repo = join(dir, "repo");
    await initRepo(repo);
    const git = createGit(repo, { env: ceiling });
    await expect(resolveCommit(git, "no-such-branch")).rejects.toMatchObject({ code: "BAD_REF" });
    await expect(resolveCommit(git, "0123456789abcdef0123456789abcdef01234567")).rejects.toMatchObject({
      code: "MISSING_COMMIT",
    });
  });

  it("throws NOT_A_REPO outside a work tree, and isWorkTree is false there", async () => {
    const plain = join(dir, "plain");
    await fsp.mkdir(plain);
    const git = createGit(plain, { env: ceiling });
    expect(await isWorkTree(git)).toBe(false);
    expect(await workTreeStatus(git)).toEqual({ kind: "outside" });
    const err = await resolveCommit(git, "HEAD").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepoError);
    expect(err).toMatchObject({ code: "NOT_A_REPO" });
  });

  it("does not run a hostile fsmonitor or pager from the repository config", async () => {
    const repo = join(dir, "repo");
    await initRepo(repo);
    const marker = join(dir, "pwned");
    const script = process.platform === "win32" ? `cmd /c echo x > "${marker}"` : `touch '${marker}'`;
    sh(repo, ["config", "core.fsmonitor", script]);
    sh(repo, ["config", "core.pager", script]);
    sh(repo, ["config", "pager.status", script]);
    const git = createGit(repo, { env: ceiling });
    const r = await git.run(["status", "--porcelain"]);
    expect(r.code).toBe(0);
    await expect(fsp.access(marker)).rejects.toThrow();
  });
});

describe("createGit: which git starts", () => {
  it("throws GIT_FAILED without starting anything when git was not found on PATH", async () => {
    const { calls, exec } = spyExec();
    const git = createGit("/repo", { execFile: exec, env: {}, gitPath: null });
    await expect(git.run(["status"])).rejects.toMatchObject({
      name: "RepoError",
      code: "GIT_FAILED",
      message: "git was not found on PATH",
    });
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["a relative path", "git"],
    ["a path inside the repository", resolve("/repo/tools/git")],
    ["the repository itself", resolve("/repo")],
  ])("refuses %s as the git program", async (_label, gitPath) => {
    const { calls, exec } = spyExec();
    const git = createGit(resolve("/repo"), { execFile: exec, env: {}, gitPath });
    await expect(git.run(["status"])).rejects.toMatchObject({ code: "GIT_FAILED" });
    expect(calls).toHaveLength(0);
  });

  it("starts git when the cwd of the run is a file system root", async () => {
    const { calls, exec } = spyExec();
    const root = parse(FAKE_GIT).root;
    await createGit(root, { execFile: exec, env: {}, gitPath: FAKE_GIT }).run(["status"]);
    expect(calls[0].file).toBe(FAKE_GIT);
  });
});

describe("findGitOnPath", () => {
  const exe = process.platform === "win32" ? "git.exe" : "git";
  const sep = process.platform === "win32" ? ";" : ":";
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.realpath(await fsp.mkdtemp(join(tmpdir(), "necro-which-")));
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function plant(sub: string, name = exe): Promise<string> {
    const d = join(dir, sub);
    await fsp.mkdir(d, { recursive: true });
    const file = join(d, name);
    await fsp.writeFile(file, "");
    await fsp.chmod(file, 0o755);
    return file;
  }

  it("returns the first absolute PATH entry that holds git", async () => {
    const first = await plant("a");
    await plant("b");
    const path = [join(dir, "missing"), join(dir, "a"), join(dir, "b")].join(sep);
    expect(findGitOnPath({ path, cwd: join(dir, "elsewhere") })).toBe(first);
  });

  it("skips empty and relative entries", async () => {
    await plant("rel");
    const abs = await plant("abs");
    const rel = process.platform === "win32" ? ".\\rel" : "./rel";
    const path = ["", ".", "rel", rel, join(dir, "abs")].join(sep);
    // The relative entries would resolve to dir/rel from the test's cwd.
    const before = process.cwd();
    process.chdir(dir);
    try {
      expect(findGitOnPath({ path, cwd: `${dir}-unrelated` })).toBe(abs);
    } finally {
      process.chdir(before);
    }
  });

  it("skips directories inside the cwd of the run", async () => {
    await plant("repo");
    await plant("repo/bin");
    const outside = await plant("tools");
    const path = [join(dir, "repo"), join(dir, "repo", "bin"), join(dir, "tools")].join(sep);
    expect(findGitOnPath({ path, cwd: join(dir, "repo") })).toBe(outside);
    expect(findGitOnPath({ path: join(dir, "repo", "bin"), cwd: join(dir, "repo") })).toBeNull();
  });

  it("does not skip entries when the cwd is a file system root, and still skips empty and relative ones", async () => {
    const abs = await plant("abs");
    await plant("rel");
    const root = parse(dir).root;
    expect(findGitOnPath({ path: join(dir, "abs"), cwd: root })).toBe(abs);
    const rel = process.platform === "win32" ? ".\\rel" : "./rel";
    const before = process.cwd();
    process.chdir(dir);
    try {
      expect(findGitOnPath({ path: ["", ".", "rel", rel].join(sep), cwd: root })).toBeNull();
      expect(findGitOnPath({ path: ["", "rel", rel, join(dir, "abs")].join(sep), cwd: root })).toBe(abs);
    } finally {
      process.chdir(before);
    }
  });

  it("skips entries inside any of several folders", async () => {
    await plant("repo/node_modules/.bin");
    const outside = await plant("tools");
    const path = [join(dir, "repo", "node_modules", ".bin"), join(dir, "tools")].join(sep);
    expect(findGitOnPath({ path, cwd: [`${dir}-unrelated`, join(dir, "repo")] })).toBe(outside);
  });

  it("skips a directory named like git", async () => {
    await fsp.mkdir(join(dir, "a", exe), { recursive: true });
    expect(findGitOnPath({ path: join(dir, "a"), cwd: `${dir}-unrelated` })).toBeNull();
  });

  it("returns null when PATH is empty or missing", () => {
    expect(findGitOnPath({ path: "", cwd: dir })).toBeNull();
    expect(findGitOnPath({ path: undefined, cwd: dir })).toBeNull();
  });

  it.runIf(process.platform === "win32")("accepts only git.exe on Windows, never git.cmd or git.bat", async () => {
    await plant("a", "git.cmd");
    await plant("a", "git.bat");
    await plant("a", "git.com");
    await plant("a", "git");
    expect(findGitOnPath({ path: join(dir, "a"), cwd: `${dir}-unrelated` })).toBeNull();
    const real = await plant("b", "git.exe");
    expect(findGitOnPath({ path: [join(dir, "a"), join(dir, "b")].join(sep), cwd: `${dir}-unrelated` })).toBe(real);
  });

  it.runIf(process.platform === "win32")("strips quotes around a Windows PATH entry", async () => {
    const real = await plant("with space");
    expect(findGitOnPath({ path: `"${join(dir, "with space")}"`, cwd: `${dir}-unrelated` })).toBe(real);
  });

  it.runIf(process.platform !== "win32")("accepts only an executable regular file elsewhere", async () => {
    const file = await plant("a");
    await fsp.chmod(file, 0o644);
    expect(findGitOnPath({ path: join(dir, "a"), cwd: `${dir}-unrelated` })).toBeNull();
    await fsp.chmod(file, 0o755);
    expect(findGitOnPath({ path: join(dir, "a"), cwd: `${dir}-unrelated` })).toBe(file);
  });
});

describe("isSkippedPathEntry", () => {
  it.each([
    ["C:\\", "C:\\Program Files\\Git\\cmd", false],
    ["C:/", "C:\\Program Files\\Git\\cmd", false],
    ["c:\\", "C:\\Windows\\System32", false],
    ["\\\\server\\share\\", "\\\\server\\share\\tools", false],
    ["C:\\work\\repo", "C:\\work\\repo\\node_modules\\.bin", true],
    ["C:\\work\\repo", "c:\\WORK\\Repo\\bin", true],
    ["C:\\work\\repo", "C:\\work\\repo", true],
    ["C:\\work\\repo", "C:\\work\\repo-other\\bin", false],
    ["C:\\work\\repo", "D:\\work\\repo\\bin", false],
  ])("Windows: cwd %j, entry %j is skipped: %j", (cwd, entry, skipped) => {
    expect(isSkippedPathEntry(entry, [cwd], win32)).toBe(skipped);
  });

  it.each([
    ["/", "/usr/bin", false],
    ["/", "/", false],
    ["/work/repo", "/work/repo/node_modules/.bin", true],
    ["/work/repo", "/work/repo", true],
    ["/work/repo", "/work/repo-other/bin", false],
    ["/work/repo", "/usr/bin", false],
  ])("POSIX: cwd %j, entry %j is skipped: %j", (cwd, entry, skipped) => {
    expect(isSkippedPathEntry(entry, [cwd], posix)).toBe(skipped);
  });

  it("skips an entry inside the folder of the run even when the process folder is a root", () => {
    expect(isSkippedPathEntry("C:\\work\\repo\\node_modules\\.bin", ["C:\\", "C:\\work\\repo"], win32)).toBe(true);
    expect(isSkippedPathEntry("/work/repo/node_modules/.bin", ["/", "/work/repo"], posix)).toBe(true);
    expect(isSkippedPathEntry("/usr/bin", ["/", "/work/repo"], posix)).toBe(false);
  });
});

describe("createGit: the default git and the folder of the run", () => {
  const exe = process.platform === "win32" ? "git.exe" : "git";
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.realpath(await fsp.mkdtemp(join(tmpdir(), "necro-runcwd-")));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.resetModules();
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function plant(sub: string): Promise<string> {
    const d = join(dir, sub);
    await fsp.mkdir(d, { recursive: true });
    const file = join(d, exe);
    await fsp.writeFile(file, "");
    await fsp.chmod(file, 0o755);
    return file;
  }

  it("never starts a git from <repository>/node_modules/.bin when that repository is the cwd", async () => {
    const repo = join(dir, "repo");
    await plant("repo/node_modules/.bin");
    const outside = await plant("tools");
    vi.stubEnv("PATH", [join(repo, "node_modules", ".bin"), join(dir, "tools")].join(delimiter));
    vi.resetModules();
    const fresh = await import("../src/node/git.js");

    const { calls, exec } = spyExec();
    await fresh.createGit(repo, { execFile: exec, env: {} }).run(["status"]);
    expect(calls).toHaveLength(1);
    expect(calls[0].file).toBe(outside);

    // A run elsewhere may still use the first entry.
    const other = spyExec();
    await fresh.createGit(join(dir, "elsewhere"), { execFile: other.exec, env: {} }).run(["status"]);
    expect(other.calls[0].file).toBe(join(repo, "node_modules", ".bin", exe));
  });

  it("reports git as not found when the only git lies inside the repository", async () => {
    const repo = join(dir, "repo");
    await plant("repo/node_modules/.bin");
    vi.stubEnv("PATH", join(repo, "node_modules", ".bin"));
    vi.resetModules();
    const fresh = await import("../src/node/git.js");

    const { calls, exec } = spyExec();
    await expect(fresh.createGit(repo, { execFile: exec, env: {} }).run(["status"])).rejects.toMatchObject({
      code: "GIT_FAILED",
      message: "git was not found on PATH",
    });
    expect(calls).toHaveLength(0);
  });
});

/**
 * Runs `script` in a separate Node process that imports the TypeScript
 * sources: Node strips the types and `./x.js` specifiers fall back to `./x.ts`.
 */
function runNodeChild(script: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): string {
  const hook =
    'import { registerHooks } from "node:module";' +
    "registerHooks({ resolve(s, c, n) { try { return n(s, c); } catch (e) {" +
    ' if (s.startsWith(".") && s.endsWith(".js")) return n(s.slice(0, -3) + ".ts", c); throw e; } } });';
  return execFileSync(
    process.execPath,
    [
      "--experimental-transform-types",
      "--no-warnings",
      "--import",
      `data:text/javascript,${encodeURIComponent(hook)}`,
      "--input-type=module",
      "-e",
      script,
      ...args,
    ],
    { cwd, env, encoding: "utf8" },
  );
}

describe.skipIf(process.platform !== "win32" || !hasGit())(
  "Windows: a git.exe planted in the scanned repository",
  { timeout: 120_000 },
  () => {
    let repo: string;

    beforeEach(async () => {
      repo = await fsp.realpath(await fsp.mkdtemp(join(tmpdir(), "necro-plant-")));
    });

    afterEach(async () => {
      await fsp.rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });

    it("runs the git found on PATH, not the planted copy", async () => {
      // A harmless system program stands in for a hostile git.exe.
      const system = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "hostname.exe");
      await fsp.copyFile(system, join(repo, "git.exe"));

      const env: NodeJS.ProcessEnv = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (k.toUpperCase() !== "NODEFAULTCURRENTDIRECTORYINEXEPATH") env[k] = v;
      }

      const script = `
        import { execFile } from "node:child_process";
        const [repo, moduleUrl] = process.argv.slice(1);
        const { createGit } = await import(moduleUrl);
        const bare = await new Promise((done) =>
          execFile("git", ["--version"], { cwd: repo, encoding: "utf8" }, (e, out, err) =>
            done(String(out) + String(err) + (e ? e.message : ""))),
        );
        const ours = await createGit(repo).run(["--version"]);
        const flag = Object.keys(process.env).some((k) => k.toUpperCase() === "NODEFAULTCURRENTDIRECTORYINEXEPATH");
        console.log(JSON.stringify({ bare, ours: ours.stdout.toString("utf8"), flag }));
      `;
      const moduleUrl = pathToFileURL(resolve(__dirname, "../src/node/git.ts")).href;
      const out = runNodeChild(script, [repo, moduleUrl], repo, env);
      const result = JSON.parse(out.trim().split(/\r?\n/).pop() ?? "{}") as {
        bare: string;
        ours: string;
        flag: boolean;
      };

      expect(result.flag).toBe(false);
      // The defect this guards against: by bare name, the planted program starts.
      expect(result.bare).not.toMatch(/^git version/);
      expect(result.ours).toMatch(/^git version \d/);
    });
  },
);
