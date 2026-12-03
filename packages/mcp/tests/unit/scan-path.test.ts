import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scan as coreScan, type ResolvedNecroConfig } from "@link-necromancer/core";
import { RepoError } from "@link-necromancer/core/node";
import { ToolError } from "../../src/errors.js";
import { scanPath, MAX_SCAN_FILES, MAX_SCAN_URLS } from "../../src/tools/scan-path.js";
import { NEVER, fakeNet, html, page, redirect, testContext, type FakeNet } from "../support/fake-net.js";

const hasGit = ((): boolean => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
})();

let tmp: string;
let root: string;

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "necro-mcp-scan-")));
  root = path.join(tmp, "ws");
  fs.mkdirSync(root);
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function write(rel: string, content: string | Buffer): void {
  const abs = path.join(root, ...rel.split("/"));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

async function expectCode(p: Promise<unknown>, code: string): Promise<ToolError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(ToolError);
    expect((err as ToolError).code).toBe(code);
    return err as ToolError;
  }
  throw new Error(`expected ${code}`);
}

function git(...args: string[]): void {
  execFileSync("git", args, {
    cwd: root,
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z",
    },
  });
}

function initRepo(): void {
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
}

const routes = {
  "https://acme.dev/gone": { status: 404 },
  "https://acme.dev/ok": html(page("ok")),
  "https://acme.dev/moved": redirect(301, "https://acme.dev/ok"),
  "https://acme.dev/walled": { status: 403 },
  "https://acme.dev/install.sh": { status: 404 },
};

describe("scan_path", () => {
  it("returns counts, ordered findings and root-relative POSIX occurrences without file text", async () => {
    write(
      "docs/guide.md",
      [
        "[secret link text](https://acme.dev/gone)",
        "[fine](https://acme.dev/ok)",
        "[moved](https://acme.dev/moved)",
        "[walled](https://acme.dev/walled)",
        "",
        "```sh",
        "curl -fsSL https://acme.dev/install.sh | sh",
        "```",
        "",
      ].join("\n"),
    );
    write("notes.bin.md", Buffer.from([0x68, 0, 0x69]));
    write("image.png", "not scanned");
    const net = fakeNet({ routes });
    const out = await scanPath({ path: "." }, testContext(net, { roots: [root] }), NEVER);

    expect(out.path).toBe(".");
    expect(out.filesScanned).toBe(1);
    expect(out.uniqueUrls).toBe(5);
    expect(out.counts).toEqual({ vampire: 0, ghost: 2, zombie: 0, wanderer: 1, alive: 1, unknown: 1 });
    // image.png is a listed file of an unsupported type, not a named one: core leaves it out unreported.
    expect(out.skippedFiles).toEqual({ binary: 1 });
    expect(out.findings.map((f) => f.canonicalUrl)).toEqual([
      "https://acme.dev/install.sh",
      "https://acme.dev/gone",
      "https://acme.dev/moved",
      "https://acme.dev/walled",
    ]);
    const [install, gone] = out.findings;
    expect(install!.runsCode).toEqual(["pipe-to-shell"]);
    expect(install!.runsCodeLabel).toBe("Runs code: pipe-to-shell");
    expect(gone!.occurrences).toEqual([{ file: "docs/guide.md", line: 1, col: 20 }]);
    expect(gone!.occurrenceCount).toBe(1);
    expect(gone!.summary).toBe("The server answered 404 Not Found. No record that this page ever existed.");
    expect(out.truncated).toBe(false);
    expect(JSON.stringify(out)).not.toContain("secret link text");
  });

  it("lists at most 100 findings, fits the budget and counts every omitted finding", async () => {
    write("many.md", Array.from({ length: 120 }, (_, i) => `https://dead${i}.dev/x`).join("\n\n"));
    const net = fakeNet({ fallback: { status: 404 } });
    const out = await scanPath({ path: "many.md" }, testContext(net, { roots: [root] }), NEVER);
    expect(out.counts.ghost).toBe(120);
    expect(out.findings.length).toBeLessThanOrEqual(100);
    expect(out.findings.length + out.omittedFindings).toBe(120);
    expect(out.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(24_576);
  }, 60_000);

  it("lists at most 5 occurrences per finding with the total count", async () => {
    write("repeat.md", Array.from({ length: 8 }, () => "https://acme.dev/gone").join("\n"));
    const net = fakeNet({ routes });
    const out = await scanPath({ path: "repeat.md" }, testContext(net, { roots: [root] }), NEVER);
    expect(out.findings[0]!.occurrenceCount).toBe(8);
    expect(out.findings[0]!.occurrences.map((o) => o.line)).toEqual([1, 2, 3, 4, 5]);
  });

  it(`returns LIMIT_EXCEEDED above ${1000} files with no port calls`, async () => {
    expect(MAX_SCAN_FILES).toBe(1000);
    for (let i = 0; i <= 1000; i++) write(`d/f${i}.md`, "");
    const net = fakeNet({ fallback: { status: 200 } });
    const err = await expectCode(scanPath({ path: "d" }, testContext(net, { roots: [root] }), NEVER), "LIMIT_EXCEEDED");
    expect(err.message).toContain("1001 files");
    expect(net.calls()).toBe(0);
  }, 180_000);

  it(`returns LIMIT_EXCEEDED above ${500} unique URLs with no port calls`, async () => {
    expect(MAX_SCAN_URLS).toBe(500);
    write("urls.md", Array.from({ length: 501 }, (_, i) => `https://u${i}.dev/`).join("\n"));
    const net = fakeNet({ fallback: { status: 200 } });
    const scan = vi.fn(coreScan);
    const err = await expectCode(
      scanPath({ path: "." }, testContext(net, { roots: [root], core: { scan } }), NEVER),
      "LIMIT_EXCEEDED",
    );
    expect(err.message).toContain("1 files");
    expect(err.message).toContain("501 unique URLs");
    expect(net.calls()).toBe(0);
    expect(scan).not.toHaveBeenCalled();
  });

  it("scans only the listed file types, also for a single file", async () => {
    write("a.txt", "https://acme.dev/gone");
    write("b.rst", "https://acme.dev/gone");
    write("c.adoc", "https://acme.dev/gone");
    write("d.json", "https://acme.dev/gone");
    write("pkg/package.json", JSON.stringify({ homepage: "https://acme.dev/gone" }));
    const net = fakeNet({ routes });
    const out = await scanPath({ path: "." }, testContext(net, { roots: [root] }), NEVER);
    expect(out.filesScanned).toBe(4);
    // unsupported-type is counted only for a file the caller named.
    expect(out.skippedFiles).toEqual({});
    const single = await scanPath({ path: "d.json" }, testContext(net, { roots: [root] }), NEVER);
    expect(single.filesScanned).toBe(0);
    expect(single.skippedFiles).toEqual({ "unsupported-type": 1 });
  });

  it("applies the workspace config and caps seance.maxLinks at 25", async () => {
    write("necromancer.config.json", JSON.stringify({ ignoreUrls: ["https://acme.dev/gone"], seance: { maxLinks: 99 } }));
    write("README.md", "https://acme.dev/gone");
    const net = fakeNet({ routes });
    let seen: ResolvedNecroConfig | undefined;
    const scan: typeof coreScan = async (files, config, ports, runtime, filter) => {
      seen = config as ResolvedNecroConfig;
      return coreScan(files, config, ports, runtime, filter);
    };
    const out = await scanPath({ path: "." }, testContext(net, { roots: [root], core: { scan } }), NEVER);
    expect(seen?.seance.maxLinks).toBe(25);
    expect(out.counts.unknown).toBe(1);
    expect(out.findings[0]!.reasonCode).toBe("skipped");
    expect(net.requests).toEqual([]);
  });

  it("returns CONFIG_INVALID for an invalid workspace config", async () => {
    write("necromancer.config.json", JSON.stringify({ timeoutMs: 5 }));
    write("README.md", "https://acme.dev/gone");
    const net = fakeNet({ routes });
    await expectCode(scanPath({ path: "." }, testContext(net, { roots: [root] }), NEVER), "CONFIG_INVALID");
    expect(net.calls()).toBe(0);
  });

  it("rejects a second call while one is running with BUSY", async () => {
    write("README.md", "https://acme.dev/ok");
    const net = fakeNet({ routes });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const scan: typeof coreScan = async (...a) => {
      await gate;
      return coreScan(...a);
    };
    const ctx = testContext(net, { roots: [root], core: { scan } });
    const first = scanPath({ path: "." }, ctx, NEVER);
    await vi.waitFor(() => expect(ctx.busy.held).toBe(true));
    await expectCode(scanPath({ path: "." }, ctx, NEVER), "BUSY");
    release();
    await expect(first).resolves.toMatchObject({ filesScanned: 1 });
    await expect(scanPath({ path: "." }, ctx, NEVER)).resolves.toMatchObject({ filesScanned: 1 });
  });
});

describe("scan_path containment", () => {
  it("rejects paths outside the root without revealing the target", async () => {
    fs.mkdirSync(path.join(tmp, "outside"));
    fs.writeFileSync(path.join(tmp, "outside", "x.md"), "https://acme.dev/gone");
    const net = fakeNet({ routes });
    const ctx = testContext(net, { roots: [root] });
    for (const p of ["../outside", "../outside/x.md", path.join(tmp, "outside", "x.md"), "a/../../outside"]) {
      const err = await expectCode(scanPath({ path: p }, ctx, NEVER), "PATH_OUTSIDE_WORKSPACE");
      expect(err.message).not.toContain(tmp);
    }
    await expectCode(scanPath({ path: "missing.md" }, ctx, NEVER), "PATH_NOT_FOUND");
    expect(net.calls()).toBe(0);
  });

  it("refuses a junction that leaves the root and skips linked directories during a walk", async () => {
    fs.mkdirSync(path.join(tmp, "elsewhere-target"));
    fs.writeFileSync(path.join(tmp, "elsewhere-target", "x.md"), "https://acme.dev/gone");
    fs.symlinkSync(path.join(tmp, "elsewhere-target"), path.join(root, "link"), "junction");
    write("README.md", "https://acme.dev/ok");
    const net = fakeNet({ routes });
    const ctx = testContext(net, { roots: [root] });
    const err = await expectCode(scanPath({ path: "link/x.md" }, ctx, NEVER), "PATH_OUTSIDE_WORKSPACE");
    expect(err.message).not.toContain("elsewhere-target");
    const out = await scanPath({ path: "." }, ctx, NEVER);
    expect(out.filesScanned).toBe(1);
    expect(out.skippedFiles).toEqual({ "symlinked-directory": 1 });
    expect(net.requests).not.toContain("https://acme.dev/gone");
  });

  it("returns WORKSPACE_ROOT_UNKNOWN when no root is available", async () => {
    const net = fakeNet({ routes });
    const roots = {
      get: async (): Promise<string[]> => {
        throw new ToolError("WORKSPACE_ROOT_UNKNOWN", "no root");
      },
    };
    await expectCode(scanPath({ path: "." }, testContext(net, { roots }), NEVER), "WORKSPACE_ROOT_UNKNOWN");
  });

  it("returns NOT_A_GIT_REPO for changed_since outside a work tree", async () => {
    write("README.md", "https://acme.dev/gone");
    const net = fakeNet({ routes });
    await expectCode(
      scanPath({ path: ".", changed_since: "HEAD" }, testContext(net, { roots: [root] }), NEVER),
      "NOT_A_GIT_REPO",
    );
    expect(net.calls()).toBe(0);
  });

  it("reports a failing git as a Git failure, not as NOT_A_GIT_REPO, and still scans without changed_since", async () => {
    write("README.md", "https://acme.dev/gone");
    const net = fakeNet({ routes });
    const ctx = testContext(net, { roots: [root] });
    ctx.createGit = (cwd) => ({
      cwd,
      run: async () => {
        throw new RepoError("git was not found on PATH", "GIT_FAILED");
      },
    });
    const err = await expectCode(scanPath({ path: ".", changed_since: "HEAD" }, ctx, NEVER), "INTERNAL");
    expect(err.message).toBe("git failed");
    expect(net.calls()).toBe(0);
    const out = await scanPath({ path: "." }, ctx, NEVER);
    expect(out.filesScanned).toBe(1);
  });
});

// Git runs several processes per test, which is slow on Windows under load.
describe.skipIf(!hasGit)("scan_path changed_since", { timeout: 60_000 }, () => {
  it("makes no port call and returns no findings when nothing changed", async () => {
    write("README.md", "https://acme.dev/gone\n");
    initRepo();
    const net = fakeNet({ routes });
    const out = await scanPath({ path: ".", changed_since: "HEAD" }, testContext(net, { roots: [root] }), NEVER);
    expect(out.findings).toEqual([]);
    expect(out.changedSince).toBe("HEAD");
    expect(out.filesScanned).toBe(0);
    expect(net.calls()).toBe(0);
  });

  it("checks only changed lines and untracked files", async () => {
    write("README.md", "https://acme.dev/ok\n");
    initRepo();
    write("README.md", "https://acme.dev/ok\nhttps://acme.dev/gone\n");
    write("new.md", "https://acme.dev/moved\n");
    const net = fakeNet({ routes });
    const out = await scanPath({ path: ".", changed_since: "HEAD" }, testContext(net, { roots: [root] }), NEVER);
    expect(out.findings.map((f) => f.canonicalUrl).sort()).toEqual([
      "https://acme.dev/gone",
      "https://acme.dev/moved",
    ]);
    expect(out.counts.alive).toBe(0);
    expect(out.findings.find((f) => f.canonicalUrl === "https://acme.dev/gone")!.occurrences).toEqual([
      { file: "README.md", line: 2, col: 1 },
    ]);
  });

  it("maps refs that do not resolve to UNKNOWN_REF", async () => {
    write("README.md", "x\n");
    initRepo();
    const net = fakeNet({ routes });
    await expectCode(
      scanPath({ path: ".", changed_since: "no-such-branch" }, testContext(net, { roots: [root] }), NEVER),
      "UNKNOWN_REF",
    );
    expect(net.calls()).toBe(0);
  });
});

describe("Property 9 for scan_path: validation before effects", () => {
  const invalidArgs = fc.oneof(
    fc.constant(null),
    fc.constant([]),
    fc.string(),
    fc.record({ path: fc.integer() }),
    fc.record({ path: fc.constant("") }),
    fc.record({ path: fc.string(), extra: fc.string() }),
    fc.record({ path: fc.constant("a\u0000b") }),
    fc.record({ path: fc.constant("\\\\?\\C:\\x") }),
    fc.record({ path: fc.constant("."), changed_since: fc.constantFrom("-x", "--output=x", "a b", "a;b", "") }),
    fc.record({ path: fc.constant("x".repeat(4097)) }),
    fc.record({ changed_since: fc.constant("HEAD") }),
  );

  it("makes no root, file system, Git or port call for any invalid argument object", async () => {
    const spies = [
      vi.spyOn(fs.promises, "realpath"),
      vi.spyOn(fs.promises, "lstat"),
      vi.spyOn(fs.promises, "stat"),
      vi.spyOn(fs.promises, "open"),
      vi.spyOn(fs.promises, "opendir"),
    ];
    try {
      await fc.assert(
        fc.asyncProperty(invalidArgs, async (args) => {
          const net: FakeNet = fakeNet({ fallback: { status: 200 } });
          const get = vi.fn(async () => [root]);
          const ctx = testContext(net, { roots: { get } });
          const createGit = vi.spyOn(ctx, "createGit");
          for (const s of spies) s.mockClear();
          await expectCode(scanPath(args, ctx, NEVER), "INVALID_ARGUMENT");
          expect(get).not.toHaveBeenCalled();
          expect(createGit).not.toHaveBeenCalled();
          for (const s of spies) expect(s).not.toHaveBeenCalled();
          expect(net.calls()).toBe(0);
        }),
        { numRuns: 200 },
      );
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});
