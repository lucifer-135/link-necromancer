/**
 * Tests for src/node/files.ts: path containment, contained reads and file
 * selection (correctness property 9 of the cli-and-action design and
 * properties 1 and 2 of the mcp-and-power design).
 */

import { execFileSync } from "node:child_process";
import fs, { promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import path, { dirname, join } from "node:path";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_EXCLUDE,
  DEFAULT_INCLUDE,
  MAX_FILE_BYTES,
  RepoError,
  checkPathInput,
  createGit,
  isInside,
  readContained,
  resolveInside,
  resolveTarget,
  selectFiles,
  type SkipReason,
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

const sel = { include: [...DEFAULT_INCLUDE], exclude: [...DEFAULT_EXCLUDE] };

let base: string;
let root: string;
let outside: string;
let fileLinks = false;

async function tryFileSymlink(target: string, link: string): Promise<boolean> {
  try {
    await fsp.symlink(target, link, "file");
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EPERM") return false;
    throw err;
  }
}

beforeAll(async () => {
  base = await fsp.realpath(await fsp.mkdtemp(join(tmpdir(), "necro-files-")));
  root = join(base, "root");
  outside = join(base, "outside");
  await fsp.mkdir(join(root, "docs", "deep"), { recursive: true });
  await fsp.mkdir(join(root, "node_modules", "pkg"), { recursive: true });
  await fsp.mkdir(join(root, ".necromancer"), { recursive: true });
  await fsp.mkdir(outside, { recursive: true });
  await fsp.writeFile(join(root, "README.md"), "# readme\n");
  await fsp.writeFile(join(root, "package.json"), "{}\n");
  await fsp.writeFile(join(root, "notes.txt"), "not included\n");
  await fsp.writeFile(join(root, "docs", "a.md"), "a\n");
  await fsp.writeFile(join(root, "docs", "-n.md"), "n\n");
  await fsp.writeFile(join(root, "docs", "deep", "b.mdx"), "b\n");
  await fsp.writeFile(join(root, "docs", "big.md"), Buffer.alloc(MAX_FILE_BYTES + 1, 0x61));
  await fsp.writeFile(join(root, "docs", "bin.md"), Buffer.from([0x61, 0x00, 0x62]));
  await fsp.writeFile(join(root, "node_modules", "pkg", "README.md"), "dep\n");
  await fsp.writeFile(join(root, ".necromancer", "x.md"), "cache\n");
  await fsp.writeFile(join(outside, "secret.md"), "secret\n");
  // Directory links: junctions on Windows need no privileges.
  await fsp.symlink(outside, join(root, "link-out"), "junction");
  await fsp.symlink(join(root, "docs"), join(root, "link-in"), "junction");
  fileLinks =
    (await tryFileSymlink(join(outside, "secret.md"), join(root, "secret-link.md"))) &&
    (await tryFileSymlink(join(root, "README.md"), join(root, "inside-link.md")));
});

afterAll(async () => {
  await fsp.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function expectCode(p: Promise<unknown>, code: string): Promise<void> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(RepoError);
  expect(err).toMatchObject({ code });
}

describe("isInside", () => {
  it("accepts the root and descendants and rejects everything else", () => {
    const r = path.resolve("/r/root");
    expect(isInside(r, r)).toBe(true);
    expect(isInside(r, path.join(r, "a", "b"))).toBe(true);
    expect(isInside(r, path.join(r, "..a"))).toBe(true);
    expect(isInside(r, path.resolve("/r"))).toBe(false);
    expect(isInside(r, path.resolve("/r/root2"))).toBe(false);
    expect(isInside(r, path.resolve("/r/root/../other"))).toBe(false);
  });
});

describe("checkPathInput", () => {
  it.each(["a\0b", "x".repeat(4097), "\\\\?\\C:\\x", "\\\\.\\pipe\\x", "//?/C:/x", "//./nul"])(
    "rejects %j with INVALID_PATH",
    (input) => {
      expect(() => checkPathInput(input)).toThrow(expect.objectContaining({ code: "INVALID_PATH" }));
    },
  );

  it.runIf(process.platform === "win32").each(["con", "docs/NUL.md", "aux.txt", "a\\com1", "LPT9.x.y", "nul "])(
    "rejects the Windows device name %j",
    (input) => {
      expect(() => checkPathInput(input)).toThrow(expect.objectContaining({ code: "INVALID_PATH" }));
    },
  );

  it.each(["docs/a.md", ".", "console.md", "a b/$(x).md", "-n.md"])("accepts %j", (input) => {
    expect(() => checkPathInput(input)).not.toThrow();
  });
});

describe("resolveInside", () => {
  it("returns the canonical path of a file or directory inside root", async () => {
    expect(await resolveInside(root, "docs/a.md")).toBe(join(root, "docs", "a.md"));
    expect(await resolveInside(root, "docs\\a.md".replace(/\\/g, path.sep))).toBe(join(root, "docs", "a.md"));
    expect(await resolveInside(root, "-n.md".replace("-n.md", "docs/-n.md"))).toBe(join(root, "docs", "-n.md"));
    expect(await resolveInside(root, ".")).toBe(root);
    expect(await resolveInside(root, join(root, "README.md"))).toBe(join(root, "README.md"));
  });

  it("throws OUTSIDE_ROOT for lexical escapes without touching the file system", async () => {
    const spies = [
      vi.spyOn(fs.promises, "realpath"),
      vi.spyOn(fs.promises, "lstat"),
      vi.spyOn(fs.promises, "stat"),
      vi.spyOn(fs.promises, "open"),
    ];
    for (const input of ["..", "../outside/secret.md", "docs/../../outside", join(outside, "secret.md"), path.resolve("/")]) {
      await expectCode(resolveInside(root, input), "OUTSIDE_ROOT");
    }
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });

  it("throws SYMLINK for directory links, both pointing out and pointing in", async () => {
    await expectCode(resolveInside(root, "link-out/secret.md"), "SYMLINK");
    await expectCode(resolveInside(root, "link-out"), "SYMLINK");
    await expectCode(resolveInside(root, "link-in/a.md"), "SYMLINK");
  });

  it("throws SYMLINK for file links when the platform allows creating them", async () => {
    if (!fileLinks) return;
    await expectCode(resolveInside(root, "secret-link.md"), "SYMLINK");
    await expectCode(resolveInside(root, "inside-link.md"), "SYMLINK");
  });

  it("throws NOT_FOUND for a missing path and INVALID_PATH for a NUL byte", async () => {
    await expectCode(resolveInside(root, "docs/missing.md"), "NOT_FOUND");
    await expectCode(resolveInside(root, "docs/a.md\0x"), "INVALID_PATH");
  });

  it("property 9: always throws or returns a non-symlink path inside root", async () => {
    const segment = fc.constantFrom(
      "..", ".", "docs", "deep", "a.md", "-n.md", "link-out", "link-in", "secret.md", "secret-link.md",
      "README.md", "outside", "", "docs\0", "C:", "c:\\", "\\\\?\\", "\\",
    );
    const input = fc.oneof(
      fc.array(segment, { minLength: 1, maxLength: 6 }).map((s) => s.join("/")),
      fc.array(segment, { minLength: 1, maxLength: 6 }).map((s) => s.join("\\")),
      fc.array(segment, { minLength: 1, maxLength: 4 }).map((s) => join(base, ...s)),
      fc.array(segment, { minLength: 1, maxLength: 4 }).map((s) => "/" + s.join("/")),
    );
    await fc.assert(
      fc.asyncProperty(input, async (p) => {
        let out: string;
        try {
          out = await resolveInside(root, p);
        } catch (err) {
          expect(err).toBeInstanceOf(RepoError);
          return;
        }
        expect(isInside(root, out)).toBe(true);
        expect(await fsp.realpath(out)).toBe(out);
        expect((await fsp.lstat(out)).isSymbolicLink()).toBe(false);
      }),
      { numRuns: 300 },
    );
  });
});

describe("resolveTarget", () => {
  it("picks the first root for relative input and the containing root for absolute input", async () => {
    const other = join(base, "outside");
    expect(await resolveTarget([root, other], "docs")).toEqual({
      root,
      target: join(root, "docs"),
      rel: "docs",
      kind: "directory",
    });
    expect(await resolveTarget([root, other], join(other, "secret.md"))).toEqual({
      root: other,
      target: join(other, "secret.md"),
      rel: "secret.md",
      kind: "file",
    });
    expect((await resolveTarget([root], ".")).rel).toBe(".");
  });

  it("throws OUTSIDE_ROOT without file system calls when no root contains the input", async () => {
    const spy = vi.spyOn(fs.promises, "realpath");
    await expectCode(resolveTarget([join(root, "docs")], join(outside, "secret.md")), "OUTSIDE_ROOT");
    await expectCode(resolveTarget([root], "../outside"), "OUTSIDE_ROOT");
    await expectCode(resolveTarget([], "docs"), "OUTSIDE_ROOT");
    expect(spy).not.toHaveBeenCalled();
  });

  it("does not reveal the canonical target in the error message", async () => {
    const err = await resolveTarget([root], "link-out/secret.md").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepoError);
    expect((err as Error).message).not.toContain(outside);
  });
});

describe("readContained", () => {
  it("reads a regular file inside root", async () => {
    const r = await readContained(root, join(root, "docs", "a.md"));
    expect(r).toEqual({ status: "ok", content: Buffer.from("a\n") });
  });

  it("skips files that are too large, binary, missing or outside root", async () => {
    expect(await readContained(root, join(root, "docs", "big.md"))).toEqual({ status: "skipped", reason: "too-large" });
    expect(await readContained(root, join(root, "docs", "bin.md"))).toEqual({ status: "skipped", reason: "binary" });
    expect(await readContained(root, join(root, "docs", "nope.md"))).toEqual({ status: "skipped", reason: "unreadable" });
    expect(await readContained(root, join(outside, "secret.md"))).toEqual({ status: "skipped", reason: "outside-root" });
    expect(await readContained(root, join(root, "link-out", "secret.md"))).toEqual({ status: "skipped", reason: "symlink" });
    expect(await readContained(root, join(root, "docs"))).toEqual({ status: "skipped", reason: "not-regular-file" });
    if (fileLinks) {
      expect(await readContained(root, join(root, "secret-link.md"))).toEqual({ status: "skipped", reason: "symlink" });
    }
  });

  it("honours a custom size limit and binary switch", async () => {
    expect(await readContained(root, join(root, "README.md"), { maxBytes: 3 })).toEqual({ status: "skipped", reason: "too-large" });
    const bin = await readContained(root, join(root, "docs", "bin.md"), { rejectBinary: false });
    expect(bin.status).toBe("ok");
  });
});

describe("selectFiles in walk mode", () => {
  it("returns sorted include-matched files, skipping links, excluded and skipped directories", async () => {
    const skipped: Array<[string, SkipReason]> = [];
    const files = await selectFiles(root, ["."], sel, null, { onSkip: (p, r) => skipped.push([p, r]) });
    expect(files).toEqual(["README.md", "docs/-n.md", "docs/a.md", "docs/bin.md", "docs/deep/b.mdx", "package.json"]);
    expect(skipped).toContainEqual(["docs/big.md", "too-large"]);
    expect(skipped).toContainEqual(["link-out", "symlinked-directory"]);
    expect(skipped).toContainEqual(["link-in", "symlinked-directory"]);
    if (fileLinks) {
      expect(skipped).toContainEqual(["secret-link.md", "symlink"]);
      expect(skipped).toContainEqual(["inside-link.md", "symlink"]);
    }
    expect(skipped.some(([p]) => p.startsWith("node_modules") || p.startsWith(".necromancer"))).toBe(false);
  });

  it("defaults to the whole root and de-duplicates overlapping arguments", async () => {
    const all = await selectFiles(root, [], sel, null);
    expect(await selectFiles(root, [".", "docs", "docs/a.md"], sel, null)).toEqual(all);
  });

  it("scans an explicit file that matches no include, but never an excluded one", async () => {
    expect(await selectFiles(root, ["notes.txt"], sel, null)).toEqual(["notes.txt"]);
    expect(await selectFiles(root, ["node_modules/pkg/README.md"], sel, null)).toEqual([]);
  });

  it("throws for missing, outside and symlinked arguments", async () => {
    await expectCode(selectFiles(root, ["missing.md"], sel, null), "NOT_FOUND");
    await expectCode(selectFiles(root, ["../outside"], sel, null), "OUTSIDE_ROOT");
    await expectCode(selectFiles(root, ["link-out"], sel, null), "SYMLINK");
  });
});

describe.skipIf(!hasGit())("selectFiles in git mode", { timeout: 120_000 }, () => {
  let repo: string;
  let env: Record<string, string>;

  beforeAll(async () => {
    repo = join(base, "repo");
    env = { ...(process.env as Record<string, string>), GIT_CEILING_DIRECTORIES: dirname(repo) };
    await fsp.mkdir(join(repo, "docs"), { recursive: true });
    const sh = (args: string[]) => execFileSync("git", args, { cwd: repo, env, stdio: "ignore" });
    sh(["init", "-q"]);
    sh(["config", "user.name", "Test"]);
    sh(["config", "user.email", "test@example.com"]);
    sh(["config", "commit.gpgsign", "false"]);
    await fsp.writeFile(join(repo, ".gitignore"), "ignored.md\nbuild/\n");
    await fsp.writeFile(join(repo, "tracked.md"), "t\n");
    await fsp.writeFile(join(repo, "docs", "$(touch pwned).md"), "x\n");
    await fsp.writeFile(join(repo, "docs", "-n.md"), "x\n");
    await fsp.writeFile(join(repo, "docs", "*.md".replace("*", process.platform === "win32" ? "star" : "*")), "x\n");
    sh(["add", "-A"]);
    sh(["commit", "-q", "-m", "base"]);
    await fsp.writeFile(join(repo, "untracked.md"), "u\n");
    await fsp.writeFile(join(repo, "ignored.md"), "i\n");
    await fsp.mkdir(join(repo, "build"));
    await fsp.writeFile(join(repo, "build", "out.md"), "o\n");
    await fsp.symlink(outside, join(repo, "docs", "out-link"), "junction");
  });

  it("respects .gitignore, includes untracked files and returns sorted paths", async () => {
    const git = createGit(repo, { env });
    const files = await selectFiles(repo, ["."], sel, git);
    const star = process.platform === "win32" ? "docs/star.md" : "docs/*.md";
    expect(files).toEqual(["docs/$(touch pwned).md", star, "docs/-n.md", "tracked.md", "untracked.md"].sort());
    await expect(fsp.access(join(repo, "pwned"))).rejects.toThrow();
  });

  it("treats a directory argument literally even when it looks like a pathspec", async () => {
    const git = createGit(repo, { env });
    expect(await selectFiles(repo, ["docs"], sel, git)).toEqual(
      [process.platform === "win32" ? "docs/star.md" : "docs/*.md", "docs/$(touch pwned).md", "docs/-n.md"].sort(),
    );
  });

  it("skips a tracked file whose directory was replaced by a link out of the root", async () => {
    const sub = join(repo, "swap");
    await fsp.mkdir(sub);
    await fsp.writeFile(join(sub, "s.md"), "s\n");
    execFileSync("git", ["add", "swap/s.md"], { cwd: repo, env, stdio: "ignore" });
    await fsp.rm(sub, { recursive: true });
    await fsp.mkdir(join(outside, "swapdir"), { recursive: true });
    await fsp.writeFile(join(outside, "swapdir", "s.md"), "outside\n");
    await fsp.symlink(join(outside, "swapdir"), sub, "junction");
    const skipped: Array<[string, SkipReason]> = [];
    const files = await selectFiles(repo, ["."], sel, createGit(repo, { env }), { onSkip: (p, r) => skipped.push([p, r]) });
    expect(files).not.toContain("swap/s.md");
    expect(skipped.find(([p]) => p === "swap/s.md")).toBeDefined();
  });
});
