/**
 * End-to-end runs of `necro` through run() on a temporary git repository
 * with hostile file and branch names. Offline: ports answer from a table.
 */

import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CdxCapture, GitHubOwnerStatus, Ports } from "@link-necromancer/core";
import { createGit } from "@link-necromancer/core/node";
import { makeMockGitHubClient } from "@link-necromancer/core/testing";
import { run } from "../../src/main.js";
import {
  LOREM,
  PUBLIC_IP,
  fakePorts,
  git,
  harness,
  html,
  initRepo,
  removeDir,
  snapshotTree,
  tempDir,
  writeFiles,
} from "../helpers.js";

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

});

/* ------------------------------------------------------------------ */
/* examples/haunted-docs with ports replaying fixtures/haunted-docs/   */
/* ------------------------------------------------------------------ */

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const HAUNTED_DIR = join(REPO_ROOT, "examples", "haunted-docs");
const HAUNTED_FIXTURES = join(REPO_ROOT, "fixtures", "haunted-docs");

interface RecordedRoute {
  url: string;
  status?: number;
  headers?: Record<string, string>;
  body?: string;
}

interface Recorded {
  http?: RecordedRoute[];
  ns?: Record<string, string[]>;
  github?: { owners?: Record<string, GitHubOwnerStatus> };
  wayback?: { captures?: CdxCapture[] };
}

interface ExpectedLink {
  file: string;
  url: string;
  verdict: string;
  reasonCode: string;
  runsCode: string[];
}

interface HauntedFinding {
  canonicalUrl: string;
  fragment: string | null;
  verdict: string;
  reasonCode: string;
  runsCode: string[];
  occurrences: Array<{ file: string; line: number }>;
}

/** Files of the demo, relative to it, with POSIX separators. */
async function hauntedFiles(): Promise<string[]> {
  const entries = await readdir(HAUNTED_DIR, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => relative(HAUNTED_DIR, join(e.parentPath, e.name)).split(sep).join("/"))
    .sort();
}

function cdxKey(url: string): string {
  const u = new URL(url);
  return `${u.hostname.replace(/^www\./, "")}${u.pathname}${u.search}`;
}

/**
 * Ports that answer only from recorded.json. A request with no recorded
 * answer is listed in `misses` and fails, so nothing reaches the network.
 */
function recordedPorts(rec: Recorded): Ports & { misses: string[] } {
  const misses: string[] = [];
  const exact = new Map<string, RecordedRoute>();
  const wildcard = new Map<string, RecordedRoute>();
  for (const route of rec.http ?? []) {
    if (route.url.endsWith("/*")) wildcard.set(new URL(route.url.slice(0, -1)).origin, route);
    else exact.set(new URL(route.url).href, route);
  }
  const captures = rec.wayback?.captures ?? [];
  return {
    misses,
    http: {
      async fetch(url, options) {
        if (options.approvedIps.length === 0) throw new Error("approvedIps missing");
        const u = new URL(url);
        const route = exact.get(u.href) ?? wildcard.get(u.origin);
        if (route === undefined) {
          misses.push(`http ${url}`);
          throw new Error(`no recorded response for ${url}`);
        }
        const body = route.body ?? "";
        return {
          status: route.status ?? 200,
          headers: { ...(route.headers ?? {}) },
          bodyText: async () => body,
          bodyBuffer: async () => Buffer.from(body, "utf8"),
        };
      },
    },
    dns: {
      resolve: async () => ({ status: "ok", addresses: [PUBLIC_IP] }),
      resolveNs: async (domain) => rec.ns?.[domain] ?? [],
    },
    rdap: { lookup: async () => ({ status: "unsupportedTld" }) },
    wayback: {
      async cdxQuery(url, o) {
        let out = captures.filter((c) => cdxKey(c.url) === cdxKey(url));
        if (o.statusFilter) out = out.filter((c) => o.statusFilter!.includes(c.status));
        return o.limit !== undefined ? out.slice(0, o.limit) : out;
      },
      async fetchCapture(timestamp, url) {
        misses.push(`capture ${timestamp} ${url}`);
        throw new Error(`no recorded capture ${timestamp} ${url}`);
      },
    },
    github: makeMockGitHubClient({ ownerStatuses: rec.github?.owners ?? {} }),
    blame: { getLinkedAt: async () => null },
  };
}

function findingKey(canonicalUrl: string, fragment: string | null): string {
  return `${canonicalUrl}#${fragment ?? ""}`;
}

function expectedKey(url: string): string {
  const u = new URL(url);
  const fragment = u.hash === "" ? "" : decodeURIComponent(u.hash.slice(1));
  u.hash = "";
  return findingKey(u.toString(), fragment);
}

describe("necro on examples/haunted-docs with recorded responses", () => {
  it("scan gives every planted link the verdict fixtures/haunted-docs/expected.json promises", { timeout: 60_000 }, async () => {
    const recorded = JSON.parse(await readFile(join(HAUNTED_FIXTURES, "recorded.json"), "utf8")) as Recorded;
    const expected = (
      JSON.parse(await readFile(join(HAUNTED_FIXTURES, "expected.json"), "utf8")) as { links: ExpectedLink[] }
    ).links;
    const files = await hauntedFiles();
    const before = await snapshotTree(HAUNTED_DIR);

    const ports = recordedPorts(recorded);
    const h = harness(HAUNTED_DIR, ports, { git: null });
    const code = await run(["scan", "--format", "json", "--", ...files], h.deps);

    expect(ports.misses).toEqual([]);
    // The parked vampire meets the default failOn (vampire).
    expect(code).toBe(1);
    const findings = JSON.parse(h.stdout.text()) as HauntedFinding[];
    const byKey = new Map(findings.map((f) => [findingKey(f.canonicalUrl, f.fragment), f]));
    const want = new Map(expected.map((e) => [expectedKey(e.url), e]));
    expect([...byKey.keys()].sort()).toEqual([...want.keys()].sort());
    for (const [k, e] of want) {
      const f = byKey.get(k)!;
      expect(`${f.verdict}/${f.reasonCode}`, e.url).toBe(`${e.verdict}/${e.reasonCode}`);
      expect(f.runsCode, e.url).toEqual(e.runsCode);
      expect(f.occurrences.map((o) => o.file), e.url).toContain(e.file);
      for (const o of f.occurrences) expect(o.line, e.url).toBeGreaterThan(0);
    }
    expect(await snapshotTree(HAUNTED_DIR)).toEqual(before);
  });
});
