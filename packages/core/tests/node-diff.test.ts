/**
 * Tests for src/node/diff.ts: unified diff parsing and changed-line filters
 * (correctness properties 4 and 5 of the cli-and-action design).
 */

import { execFileSync } from "node:child_process";
import { promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createTwoFilesPatch, diffLines } from "diff";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  changedLines,
  createGit,
  parseUnifiedDiff,
  toLineFilter,
  type ExecFileLike,
} from "../src/node/index.js";

// Real git runs take seconds each on Windows.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

function hasGit(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Independent oracle: new-file line numbers of inserted lines, from diffLines. */
function addedLines(oldText: string, newText: string): number[] {
  const out: number[] = [];
  let line = 1;
  for (const part of diffLines(oldText, newText)) {
    const count = part.count ?? 0;
    if (part.added) for (let i = 0; i < count; i++) out.push(line + i);
    if (!part.removed) line += count;
  }
  return out;
}

/** Quote a path the way git's quote_c_style does; returns a byte string (one char per byte). */
function gitQuote(name: string, quoteNonAscii: boolean): string {
  const bytes = Buffer.from(name, "utf8");
  const named: Record<number, string> = {
    7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r", 34: '\\"', 92: "\\\\",
  };
  let needs = false;
  let body = "";
  for (const b of bytes) {
    if (named[b] !== undefined) {
      needs = true;
      body += named[b];
    } else if (b < 0x20 || b === 0x7f || (quoteNonAscii && b >= 0x80)) {
      needs = true;
      body += "\\" + b.toString(8).padStart(3, "0");
    } else {
      body += String.fromCharCode(b);
    }
  }
  return needs ? `"${body}"` : body;
}

/** `header` is a byte string (one char per byte). */
function patchFor(header: string, hasSpace: boolean): Buffer {
  const text = [
    "diff --git x y",
    "new file mode 100644",
    "--- /dev/null",
  ].join("\n");
  return Buffer.concat([
    Buffer.from(text + "\n+++ ", "utf8"),
    Buffer.from(header, "latin1"),
    Buffer.from((hasSpace ? "\t" : "") + "\n@@ -0,0 +1 @@\n+x\n", "utf8"),
  ]);
}

describe("parseUnifiedDiff: property 4 (line soundness)", () => {
  const line = fc.constantFrom("alpha", "beta", "gamma", "delta", "", "+++ b/x", "--- a/x", "@@ -1 +1 @@");
  const text = fc
    .tuple(fc.array(line, { maxLength: 25 }), fc.boolean())
    .map(([lines, eol]) => (lines.length === 0 ? "" : lines.join("\n") + (eol ? "\n" : "")));

  it("returns exactly the inserted or changed new-file lines", () => {
    fc.assert(
      fc.property(text, text, fc.integer({ min: 0, max: 5 }), (oldText, newText, context) => {
        const patch = createTwoFilesPatch("a/f.md", "b/f.md", oldText, newText, undefined, undefined, { context });
        const parsed = parseUnifiedDiff(Buffer.from(patch, "utf8"));
        expect(parsed.get("f.md") ?? []).toEqual(addedLines(oldText, newText));
        for (const key of parsed.keys()) expect(key).toBe("f.md");
      }),
      { numRuns: 300 },
    );
  });

  it("adds nothing for pure deletions", () => {
    const patch = createTwoFilesPatch("a/f.md", "b/f.md", "a\nb\nc\n", "a\nc\n");
    expect(parseUnifiedDiff(Buffer.from(patch)).get("f.md") ?? []).toEqual([]);
  });
});

describe("parseUnifiedDiff: property 5 (git path quoting)", () => {
  const name = fc
    .string({ unit: "binary", minLength: 1, maxLength: 20 })
    .filter((s) => Buffer.from(s, "utf8").toString("utf8") === s && !s.includes("\0") && !s.includes("/"));

  it("returns the original name for any C-quoted header", () => {
    fc.assert(
      fc.property(name, fc.boolean(), (n, quoteNonAscii) => {
        const header = gitQuote(`b/${n}`, quoteNonAscii);
        const parsed = parseUnifiedDiff(patchFor(header, n.includes(" ")));
        expect([...parsed.keys()]).toEqual([n]);
        expect(parsed.get(n)).toEqual([1]);
      }),
      { numRuns: 300 },
    );
  });

  it.each([
    ['"b/\\303\\274.md"', "\u00fc.md"],
    ['"b/\\"q\\".md"', '"q".md'],
    ['"b/tab\\there.md"', "tab\there.md"],
    ['"b/new\\nline.md"', "new\nline.md"],
    ['"b/back\\\\slash.md"', "back\\slash.md"],
    ["b/a b.md\t", "a b.md"],
    ["b/\u00fc.md", "\u00fc.md"],
  ])("decodes %s", (header, expected) => {
    const parsed = parseUnifiedDiff(patchFor(Buffer.from(header, "utf8").toString("latin1"), false));
    expect([...parsed.keys()]).toEqual([expected]);
  });
});

describe("parseUnifiedDiff: git-specific forms", () => {
  it("uses the new path for renames", () => {
    const patch = [
      "diff --git a/old.md b/new.md",
      "similarity index 90%",
      "rename from old.md",
      "rename to new.md",
      "index 1111111..2222222 100644",
      "--- a/old.md",
      "+++ b/new.md",
      "@@ -2,0 +3 @@ heading",
      "+added",
      "",
    ].join("\n");
    expect(Object.fromEntries(parseUnifiedDiff(Buffer.from(patch)))).toEqual({ "new.md": [3] });
  });

  it("handles /dev/null adds and deletes, pure renames, binaries and mode changes", () => {
    const patch = [
      "diff --git a/gone.md b/gone.md",
      "deleted file mode 100644",
      "--- a/gone.md",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-x",
      "-y",
      "diff --git a/added.md b/added.md",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/added.md",
      "@@ -0,0 +1,2 @@",
      "+one",
      "+two",
      "diff --git a/r1.md b/r2.md",
      "similarity index 100%",
      "rename from r1.md",
      "rename to r2.md",
      "diff --git a/img.png b/img.png",
      "new file mode 100644",
      "Binary files /dev/null and b/img.png differ",
      "diff --git a/run.sh b/run.sh",
      "old mode 100644",
      "new mode 100755",
      "diff --git a/m.md b/m.md",
      "--- a/m.md",
      "+++ b/m.md",
      "@@ -5 +5 @@",
      "-a",
      "+b",
      "@@ -9,2 +8,0 @@",
      "-c",
      "-d",
      "@@ -20,0 +20,3 @@",
      "+e",
      "+f",
      "+g",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    expect(Object.fromEntries(parseUnifiedDiff(Buffer.from(patch)))).toEqual({
      "added.md": [1, 2],
      "m.md": [5, 20, 21, 22],
    });
  });

  it("tolerates CRLF line endings in the patch", () => {
    const patch = "--- a/x.md\r\n+++ b/x.md\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n";
    expect(Object.fromEntries(parseUnifiedDiff(Buffer.from(patch)))).toEqual({ "x.md": [1] });
  });
});

describe("toLineFilter", () => {
  it("builds file:line keys", () => {
    const filter = toLineFilter(new Map([["a b.md", [1, 3]], ["x.md", [2]]]));
    expect([...filter].sort()).toEqual(["a b.md:1", "a b.md:3", "x.md:2"]);
  });
});

describe("changedLines: argument checks", () => {
  it("rejects a base or head that is not a full SHA without spawning git", async () => {
    const calls: unknown[] = [];
    const exec: ExecFileLike = (_f, args, _o, cb) => {
      calls.push(args);
      cb(null, Buffer.alloc(0), Buffer.alloc(0));
    };
    const git = createGit("/repo", { execFile: exec, env: {} });
    await expect(changedLines(git, "-x", "worktree")).rejects.toMatchObject({ code: "BAD_REF" });
    await expect(changedLines(git, "HEAD", "worktree")).rejects.toMatchObject({ code: "BAD_REF" });
    await expect(changedLines(git, "a".repeat(40), "--output=x")).rejects.toMatchObject({ code: "BAD_REF" });
    expect(calls).toHaveLength(0);
  });

  it("passes the hardened diff flags with --end-of-options before the SHA and paths after --", async () => {
    const seen: Array<readonly string[]> = [];
    const exec: ExecFileLike = (_f, args, _o, cb) => {
      seen.push(args);
      cb(null, Buffer.alloc(0), Buffer.alloc(0));
    };
    const git = createGit("/repo", { execFile: exec, env: {} });
    const sha = "b".repeat(40);
    await changedLines(git, sha, "worktree", { paths: ["-n.md"] });
    const diff = seen.find((a) => a.includes("diff"));
    expect(diff).toBeDefined();
    const args = diff ?? [];
    for (const flag of ["--no-color", "--no-ext-diff", "--no-textconv", "-U0", "-M", "--relative", "--src-prefix=a/", "--dst-prefix=b/"]) {
      expect(args).toContain(flag);
    }
    const eoo = args.indexOf("--end-of-options");
    expect(args[eoo + 1]).toBe(sha);
    expect(args.slice(args.indexOf("--"))).toEqual(["--", "-n.md"]);
    const lsFiles = seen.find((a) => a.includes("ls-files")) ?? [];
    expect(lsFiles).toContain("-z");
    expect(lsFiles.slice(lsFiles.indexOf("--"))).toEqual(["--", "-n.md"]);
  });
});

describe.skipIf(!hasGit())("changedLines against a real repository with hostile names", { timeout: 120_000 }, () => {
  let dir: string;
  let repo: string;
  let env: Record<string, string>;

  const posix = process.platform !== "win32";
  const hostile = [
    "a b.md",
    "$(touch pwned).md",
    "`x`.md",
    ";x;.md",
    "-n.md",
    "\u00fc.md",
    ...(posix ? ['"q".md', "*.md", "new\nline.md", "|p|.md"] : []),
  ];

  function sh(args: string[], cwd = repo): string {
    return execFileSync("git", args, { cwd, encoding: "utf8", env }).trim();
  }

  beforeEach(async () => {
    dir = await fsp.realpath(await fsp.mkdtemp(join(tmpdir(), "necro-diff-")));
    repo = join(dir, "repo");
    env = { ...(process.env as Record<string, string>), GIT_CEILING_DIRECTORIES: dirname(repo) };
    await fsp.mkdir(join(repo, "sub"), { recursive: true });
    sh(["init", "-q"]);
    sh(["config", "user.name", "Test"]);
    sh(["config", "user.email", "test@example.com"]);
    sh(["config", "commit.gpgsign", "false"]);
    sh(["config", "core.autocrlf", "false"]);
    for (const name of hostile) await fsp.writeFile(join(repo, name), "one\ntwo\n");
    await fsp.writeFile(join(repo, "sub", "x.md"), "one\ntwo\n");
    await fsp.writeFile(join(repo, "renamed-from.md"), "l1\nl2\nl3\nl4\nl5\nl6\n");
    await fsp.writeFile(join(repo, ".gitignore"), "ignored.md\n");
    sh(["add", "-A"]);
    sh(["commit", "-q", "-m", "base"]);
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  async function walk(d: string): Promise<string[]> {
    const out: string[] = [];
    for (const e of await fsp.readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      out.push(e.name);
      if (e.isDirectory()) out.push(...(await walk(p)));
    }
    return out;
  }

  it("covers staged, unstaged and untracked changes and executes nothing", async () => {
    const base = sh(["rev-parse", "HEAD"]);
    // staged: line 3 appended to every hostile name
    for (const name of hostile) await fsp.writeFile(join(repo, name), "one\ntwo\nthree\n");
    sh(["add", "-A"]);
    // unstaged: line 1 of sub/x.md changed
    await fsp.writeFile(join(repo, "sub", "x.md"), "ONE\ntwo\n");
    // rename with an edit
    await fsp.rename(join(repo, "renamed-from.md"), join(repo, "renamed-to.md"));
    await fsp.writeFile(join(repo, "renamed-to.md"), "l1\nl2\nl3\nNEW\nl5\nl6\n");
    sh(["add", "-A", "--", "renamed-from.md", "renamed-to.md"]);
    // untracked and ignored
    await fsp.writeFile(join(repo, "untracked.md"), "u1\nu2\nu3");
    await fsp.writeFile(join(repo, "ignored.md"), "i1\n");

    const git = createGit(repo, { env });
    const keys = await changedLines(git, base, "worktree");

    const expected = new Set<string>([
      ...hostile.map((n) => `${n}:3`),
      "sub/x.md:1",
      "renamed-to.md:4",
      "untracked.md:1",
      "untracked.md:2",
      "untracked.md:3",
    ]);
    expect(new Set(keys)).toEqual(expected);
    expect((await walk(dir)).filter((n) => n === "pwned")).toEqual([]);
  });

  it("keys paths relative to a subdirectory with --relative", async () => {
    const base = sh(["rev-parse", "HEAD"]);
    await fsp.writeFile(join(repo, "sub", "x.md"), "one\nTWO\n");
    await fsp.writeFile(join(repo, "sub", "new.md"), "n1\n");
    await fsp.writeFile(join(repo, "a b.md"), "changed\n");
    const git = createGit(join(repo, "sub"), { env });
    expect(new Set(await changedLines(git, base, "worktree"))).toEqual(new Set(["x.md:2", "new.md:1"]));
  });

  it("compares two commits without untracked files", async () => {
    const base = sh(["rev-parse", "HEAD"]);
    await fsp.writeFile(join(repo, "-n.md"), "zero\none\ntwo\n");
    sh(["commit", "-q", "-am", "head"]);
    const head = sh(["rev-parse", "HEAD"]);
    await fsp.writeFile(join(repo, "untracked.md"), "u1\n");
    const git = createGit(repo, { env });
    expect([...(await changedLines(git, base, head))]).toEqual(["-n.md:1"]);
  });

  it("limits the result to the given paths", async () => {
    const base = sh(["rev-parse", "HEAD"]);
    await fsp.writeFile(join(repo, "sub", "x.md"), "one\nTWO\n");
    await fsp.writeFile(join(repo, "a b.md"), "changed\n");
    const git = createGit(repo, { env });
    expect([...(await changedLines(git, base, "worktree", { paths: ["sub"] }))]).toEqual(["sub/x.md:2"]);
  });
});
