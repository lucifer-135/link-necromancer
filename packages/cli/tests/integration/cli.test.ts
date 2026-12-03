/**
 * End-to-end runs of `necro` through run() on a temporary git repository
 * with hostile file and branch names. Offline: ports answer from a table.
 */

import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGit } from "@link-necromancer/core/node";
import { run } from "../../src/main.js";
import { LOREM, fakePorts, git, harness, html, initRepo, removeDir, snapshotTree, tempDir, writeFiles } from "../helpers.js";

const GUIDE = "https://docs.acme-tools.dev/guide";
const GONE = "https://docs.acme-tools.dev/old";
const HTTP = "http://docs.acme-tools.dev/guide";
const pages = {
  [GUIDE]: html("Guide", LOREM),
  [HTTP]: { status: 301, headers: { location: GUIDE } },
};

const POSIX = process.platform !== "win32";
const HOSTILE = [
  "a b.md",
  "$(touch pwned).md",
  "`touch pwned`.md",
  ";touch pwned;.md",
  "-n.md",
  "ü.md",
  "x|y.md",
  ...(POSIX ? ['"q".md', "*.md", "new\nline.md"] : []),
].map((name) => name.replace("|", POSIX ? "|" : "_"));
const BRANCH = "$(touch${IFS}pwned)";

let root: string;
beforeAll(async () => {
  root = await tempDir("necro-int-");
  await initRepo(root);
  git(root, "checkout", "-q", "-b", BRANCH);
  const files: Record<string, string> = {};
  HOSTILE.forEach((name, i) => {
    files[name] = `# File ${i}\n\n[gone](${GONE}?f=${i})\n`;
  });
  files["docs/guide.md"] = `[guide](${GUIDE})\n`;
  await writeFiles(root, files);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "hostile names");
  await writeFiles(root, { "-n.md": `# File 4\n\n[gone](${GONE}?f=4)\n\n[moved](${HTTP})\n` });
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "second");
});
afterAll(async () => {
  await removeDir(root);
});

async function necro(args: string[]) {
  const h = harness(root, fakePorts({ pages }), { git: createGit(root) });
  const code = await run(args, h.deps);
  return { code, out: h.stdout.text(), err: h.stderr.text() };
}

interface JsonFindingLite {
  verdict: string;
  occurrences: Array<{ file: string; line: number }>;
}

function keys(out: string): string[] {
  const findings = JSON.parse(out) as JsonFindingLite[];
  return findings.flatMap((f) => f.occurrences.map((o) => `${o.file}:${o.line}`)).sort();
}

async function noPwned(dir: string): Promise<void> {
  const entries = await readdir(dir, { recursive: true });
  expect(entries.filter((e) => /(^|[\\/])pwned$/.test(e))).toEqual([]);
  expect(existsSync(join(process.cwd(), "pwned"))).toBe(false);
}

describe("necro on a repository with hostile names", () => {
  it("scan finds every file and exits by failOn", async () => {
    const { code, out } = await necro(["scan", "--format", "json", "--no-seance"]);
    expect(code).toBe(0);
    const expected = [...HOSTILE.map((n) => `${n}:3`), "-n.md:5", "docs/guide.md:1"].sort();
    expect(keys(out)).toEqual(expected);
    expect((await necro(["scan", "--format", "json", "--no-seance", "--fail-on", "ghost"])).code).toBe(1);
    await noPwned(root);
  });

  it("scan --changed-since HEAD~1 reports only the changed line", async () => {
    const { code, out } = await necro(["scan", "--format", "json", "--no-seance", "--changed-since", "HEAD~1"]);
    expect(code).toBe(0);
    expect(keys(out)).toEqual(["-n.md:5"]);
    await noPwned(root);
  });

  it("scan --changed-since with a ref that starts with '-' exits 2", async () => {
    expect((await necro(["scan", "--changed-since=--output=x"])).code).toBe(2);
    expect((await necro(["scan", "--changed-since", "no-such-ref"])).code).toBe(2);
  });

  it("fix --dry-run prints the patch and changes nothing", async () => {
    const before = await snapshotTree(root);
    const { code, out } = await necro(["fix", "--dry-run", "--no-seance"]);
    expect(code).toBe(0);
    expect(out).toContain(`+[moved](${GUIDE})`);
    expect(await snapshotTree(root)).toEqual(before);
    await noPwned(root);
  });

  it("pretty output names the hostile files", async () => {
    const { out } = await necro(["scan", "--no-seance", "--", "-n.md"]);
    expect(out).toContain("-n.md:5:");
    expect(out).toContain("WANDERER");
  });

  it("baseline then scan hides the accepted findings", async () => {
    expect((await necro(["baseline", "--no-seance"])).code).toBe(0);
    const text = await readFile(join(root, ".necromancer", "baseline.json"), "utf8");
    expect(text.startsWith('{\n  "version": 1')).toBe(true);
    const { code, out, err } = await necro(["scan", "--format", "json", "--no-seance", "--fail-on", "ghost"]);
    expect(code).toBe(0);
    expect(keys(out)).toEqual(["docs/guide.md:1"]);
    expect(err).toContain("hidden by the baseline");
    await noPwned(root);
  });

  it("check prints the evidence for one URL", async () => {
    const { code, out } = await necro(["check", GONE]);
    expect(code).toBe(0);
    expect(out).toContain("ghost/http-404");
    expect(out).toContain("HTTP status");
    await noPwned(root);
  });

  it.todo("examples/haunted-docs with fixture-backed ports (waits for core task 20)");
});
