import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiskCache, NecroError, type Ports } from "@link-necromancer/core";
import * as nodeHelpers from "@link-necromancer/core/node";
import { BASELINE_PATH, RepoError, createGit, fingerprint, serializeBaseline } from "@link-necromancer/core/node";
import { createContext, prepare } from "../../src/commands/prepare.js";
import {
  LOREM,
  fakePorts,
  git,
  harness,
  html,
  initRepo,
  noNetworkPorts,
  removeDir,
  tempDir,
  writeFiles,
} from "../helpers.js";

vi.mock("@link-necromancer/core/node", async (importOriginal) => {
  const original = await importOriginal<typeof import("@link-necromancer/core/node")>();
  return { ...original, createNodePorts: vi.fn(original.createNodePorts) };
});

const ALIVE = "https://docs.acme-tools.dev/guide";
const GONE = "https://docs.acme-tools.dev/old";
const pages = { [ALIVE]: html("Guide", LOREM) };

let root: string;
beforeEach(async () => {
  root = await tempDir();
});
afterEach(async () => {
  await removeDir(root);
  vi.mocked(nodeHelpers.createNodePorts).mockClear();
});

describe("createContext", () => {
  it("loads necromancer.config.json from the root", async () => {
    await writeFiles(root, {
      "necromancer.config.json": JSON.stringify({ failOn: "ghost", seance: { driftThreshold: 0.7 }, include: ["docs/**"] }),
    });
    const ctx = await createContext(harness(root, noNetworkPorts()).deps);
    expect(ctx.config.failOn).toBe("ghost");
    expect(ctx.config.seance.driftThreshold).toBe(0.7);
    expect(ctx.config.include).toEqual(["docs/**"]);
  });

  it("uses the defaults when there is no config file", async () => {
    const ctx = await createContext(harness(root, noNetworkPorts()).deps);
    expect(ctx.config.failOn).toBe("vampire");
    expect(ctx.config.include).toContain("**/*.{md,mdx,html,htm}");
  });

  it("throws INVALID_CONFIG naming the key", async () => {
    await writeFiles(root, { "necromancer.config.json": JSON.stringify({ timeoutMs: "fast" }) });
    const err = await createContext(harness(root, noNetworkPorts()).deps).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NecroError);
    expect((err as NecroError).code).toBe("INVALID_CONFIG");
    expect((err as Error).message).toContain("timeoutMs");
  });

  it("warns about unknown config keys", async () => {
    await writeFiles(root, { "necromancer.config.json": JSON.stringify({ colour: "red" }) });
    const h = harness(root, noNetworkPorts());
    await createContext(h.deps);
    expect(h.stderr.text()).toContain('unknown key "colour"');
  });

  it("roots the default DiskCache in the user cache folder, not in the repository", async () => {
    const home = await tempDir("necro-home-");
    try {
      const h = harness(root, noNetworkPorts(), { env: { XDG_CACHE_HOME: home, LOCALAPPDATA: home }, homedir: home });
      const { cache: _ignored, ...deps } = h.deps;
      const ctx = await createContext(deps);
      expect(ctx.cache).toBeInstanceOf(DiskCache);
      await ctx.cache.set("http:https://a.dev/", { status: 200 }, 60_000);
      const files = await readdir(join(home, "link-necromancer"), { recursive: true });
      expect(files.length).toBeGreaterThan(0);
      expect(existsSync(join(root, ".necromancer", "cache"))).toBe(false);
    } finally {
      await removeDir(home);
    }
  });

  it("passes GITHUB_TOKEN to createNodePorts and never prints it", async () => {
    const token = "ghp_secretTOKEN1234567890";
    await writeFiles(root, { "a.md": "No links here.\n" });
    const h = harness(root, noNetworkPorts(), { env: { GITHUB_TOKEN: token } });
    const { ports: _ignored, ...deps } = h.deps;
    const ctx = await createContext(deps);
    const spy = vi.mocked(nodeHelpers.createNodePorts);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toMatchObject({ githubToken: token });
    await prepare({ paths: [], seance: false, baseline: true }, ctx);
    expect(h.stdout.text()).not.toContain(token);
    expect(h.stderr.text()).not.toContain(token);
  });

  it("finds git only inside a work tree", async () => {
    const h = harness(root, noNetworkPorts());
    const { git: _ignored, ...deps } = h.deps;
    expect((await createContext(deps)).git).toBeNull();
    await initRepo(root);
    expect((await createContext(deps)).git).not.toBeNull();
  });
});

describe("prepare", () => {
  it("applies flags over config values", async () => {
    await writeFiles(root, {
      "necromancer.config.json": JSON.stringify({ failOn: "ghost", seance: { enabled: true, maxLinks: 7 } }),
      "a.md": `[guide](${ALIVE})\n`,
    });
    const ports = fakePorts({ pages });
    const ctx = await createContext(harness(root, ports).deps);
    const p = await prepare({ paths: [], seance: false, failOn: "zombie", baseline: true }, ctx);
    expect(p.config.failOn).toBe("zombie");
    expect(p.config.seance.enabled).toBe(false);
    expect(p.config.seance.maxLinks).toBe(7);
    expect(p.files).toEqual(["a.md"]);
    expect(p.result.findings.map((f) => f.verdict)).toEqual(["alive"]);
  });

  it("does not warn about files that match no include glob, but warns about refused ones", async () => {
    await writeFiles(root, { "a.md": "text\n", "notes.txt": "https://x.acme-tools.dev/\n", "big.md": "x".repeat(1024 * 1024 + 1) });
    const h = harness(root, noNetworkPorts());
    const p = await prepare({ paths: [], seance: false, baseline: true }, await createContext(h.deps));
    expect(p.files).toEqual(["a.md"]);
    expect(h.stderr.text()).not.toContain("notes.txt");
    expect(h.stderr.text()).toContain('skipped "big.md": it is too large');
  });

  it("names a missing path argument", async () => {
    const ctx = await createContext(harness(root, noNetworkPorts()).deps);
    const err = await prepare({ paths: ["nope.md"], seance: false, baseline: true }, ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepoError);
    expect((err as RepoError).code).toBe("NOT_FOUND");
    expect((err as Error).message).toContain("nope.md");
  });

  it("refuses a path outside the root", async () => {
    const ctx = await createContext(harness(root, noNetworkPorts()).deps);
    const err = await prepare({ paths: ["../x.md"], seance: false, baseline: true }, ctx).catch((e: unknown) => e);
    expect((err as RepoError).code).toBe("OUTSIDE_ROOT");
  });

  it("--changed-since scans only lines changed since the ref, plus untracked files", async () => {
    await initRepo(root);
    await writeFiles(root, { "a.md": `[old](${GONE})\n` });
    git(root, "add", "a.md");
    git(root, "commit", "-q", "-m", "first");
    await writeFiles(root, { "a.md": `[old](${GONE})\n\n[new](${ALIVE})\n`, "b.md": `[b](${ALIVE}#b)\n` });

    const ports = fakePorts({ pages });
    const ctx = await createContext(harness(root, ports, { git: createGit(root) }).deps);
    const p = await prepare({ paths: [], changedSince: "HEAD", seance: false, baseline: true }, ctx);
    const keys = p.result.findings.flatMap((f) => f.occurrences.map((o) => `${o.file}:${o.line}`)).sort();
    expect(keys).toEqual(["a.md:3", "b.md:1"]);
  });

  it("--changed-since outside a work tree is a RepoError", async () => {
    const ctx = await createContext(harness(root, noNetworkPorts()).deps);
    const err = await prepare({ paths: [], changedSince: "HEAD", seance: false, baseline: true }, ctx).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RepoError);
    expect((err as RepoError).code).toBe("NOT_A_REPO");
  });

  it("applies the baseline unless baseline is false, and returns the hidden count", async () => {
    await writeFiles(root, { "a.md": `[old](${GONE})\n[old again](${GONE})\n[guide](${ALIVE})\n` });
    const fp = fingerprint("a.md", GONE, "http-404");
    await writeFiles(root, { [BASELINE_PATH]: serializeBaseline([fp]) });

    const ports: Ports = fakePorts({ pages });
    const ctx = await createContext(harness(root, ports).deps);
    const hidden = await prepare({ paths: [], seance: false, baseline: true }, ctx);
    expect(hidden.hiddenOccurrences).toBe(2);
    expect(hidden.visible.map((f) => f.canonicalUrl)).toEqual([ALIVE]);
    expect(hidden.result.findings).toHaveLength(2);

    const shown = await prepare({ paths: [], seance: false, baseline: false }, ctx);
    expect(shown.hiddenOccurrences).toBe(0);
    expect(shown.visible.map((f) => f.canonicalUrl).sort()).toEqual([GONE, ALIVE].sort());
  });

  it("rejects a malformed baseline", async () => {
    await writeFiles(root, { "a.md": "text\n", [BASELINE_PATH]: '{"version":2,"fingerprints":[]}' });
    const ctx = await createContext(harness(root, noNetworkPorts()).deps);
    const err = await prepare({ paths: [], seance: false, baseline: true }, ctx).catch((e: unknown) => e);
    expect((err as RepoError).code).toBe("BAD_BASELINE");
  });

  it("uses links.lock as the drift reference and rejects a hostile lock before any request", async () => {
    await writeFiles(root, { "a.md": `[guide](${ALIVE})\n`, "links.lock": '{"lockfileVersion":2,"links":{}}\n' });
    const ports = noNetworkPorts();
    const ctx = await createContext(harness(root, ports).deps);
    const err = await prepare({ paths: [], seance: false, baseline: true }, ctx).catch((e: unknown) => e);
    expect((err as Error).name).toBe("LockError");
    expect(ports.requests).toEqual([]);
    expect(existsSync(join(root, ".necromancer", "cache"))).toBe(false);
  });
});
