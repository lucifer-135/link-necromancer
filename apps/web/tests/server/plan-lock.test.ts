import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { PlanResponse, PlanTarget } from "../../lib/api-types";
import { LIMITS } from "../../lib/config";
import { createApiBudget } from "../../lib/ports/api-fetch";
import type { PlanTreeEntry } from "../../lib/ports/github-plan";
import { RawReadError, type RawRef } from "../../lib/ports/raw";
import { createRateLimiter } from "../../lib/rate-limit";
import { verifyTag } from "../../lib/scan-token";
import { loadServerConfig } from "../../lib/server-config";
import { createPlanHandler, LOCK_PATH, type PlanDeps } from "../../lib/server/plan";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_DIR = resolve(HERE, "../../../../fixtures/web/plan/repo");
const LOCK_DIR = resolve(HERE, "../../../../fixtures/web/lock");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const NOW = Date.parse("2025-12-01T12:00:00Z");
const CONFIG = loadServerConfig({ NECRO_SERVER_SECRET: "s".repeat(48), GITHUB_TOKEN: "ghp_planLockToken" });
if (!CONFIG.ok) throw new Error("test config must be ok");
const KEYS = CONFIG.keys;
const SID = "scan-id-lock";

const GUIDE = "https://old-docs.example.com/guide#";
const BLOG = "https://blog.example.net/2019/launch#";
const API = "https://docs.example.org/api#auth";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [relative(REPO_DIR, full).split("\\").join("/")];
  });
}

function repoFiles(lock?: Buffer | string): Map<string, Buffer> {
  const files = new Map<string, Buffer>(walk(REPO_DIR).map((p) => [p, readFileSync(join(REPO_DIR, p))]));
  if (lock !== undefined) files.set(LOCK_PATH, typeof lock === "string" ? readFileSync(join(LOCK_DIR, lock)) : lock);
  return files;
}

interface Options {
  files?: Map<string, Buffer>;
  tree?: (entries: PlanTreeEntry[]) => PlanTreeEntry[];
  failBlame?: string[];
  readFile?: PlanDeps["readFile"];
}

function harness(options: Options = {}) {
  const files = options.files ?? repoFiles();
  const base = [...files].map(([path, bytes]): PlanTreeEntry => ({ path, type: "blob", mode: "100644", size: bytes.length }));
  const tree = options.tree ? options.tree(base) : base;
  const reads: { ref: RawRef; path: string; maxBytes: number }[] = [];
  const failBlame = new Set(options.failBlame ?? []);
  const deps: PlanDeps = {
    config: CONFIG,
    limiter: createRateLimiter(1000, 600_000),
    budget: createApiBudget({ now: () => NOW }),
    github: {
      getRepo: async () => ({ defaultBranch: "main" }),
      getBranchSha: async () => SHA,
      getTree: async () => ({ entries: tree, truncated: false }),
      refreshRateLimit: async () => undefined,
    },
    readFile:
      options.readFile ??
      (async (ref, path, maxBytes) => {
        reads.push({ ref, path, maxBytes });
        const bytes = files.get(path);
        if (bytes === undefined) throw new RawReadError("not-found", "missing", 404);
        if (bytes.length > maxBytes) throw new RawReadError("too-large", "too large");
        return bytes;
      }),
    blame: async (_ref, paths) => {
      const failed = new Set(paths.filter((p) => failBlame.has(p)));
      return {
        failedFiles: failed,
        getLinkedAt: async (file, line) => (failed.has(file) ? null : new Date(Date.UTC(2019, 0, line))),
        commitFor: (file, line) => (failed.has(file) ? undefined : `${line}`.padEnd(40, "c")),
      };
    },
    now: () => NOW,
    newScanId: () => SID,
  };
  return { deps, reads };
}

async function plan(h: ReturnType<typeof harness>): Promise<PlanResponse> {
  const res = await createPlanHandler(h.deps)(
    new Request("https://necro.example/api/plan", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.9" },
      body: JSON.stringify({ repoUrl: "https://github.com/octocat/haunted-docs" }),
    }),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as PlanResponse;
}

function target(p: PlanResponse, key: string): PlanTarget {
  const t = p.targets.find((x) => x.key === key);
  if (t === undefined) throw new Error(`no target ${key}`);
  return t;
}

function withoutLock(targets: PlanTarget[]): PlanTarget[] {
  return targets.map(({ lock: _lock, ...rest }) => rest);
}

describe("POST /api/plan: no links.lock", () => {
  it("answers lock: 'absent' and reads nothing when the root has no links.lock", async () => {
    const h = harness();
    const p = await plan(h);
    expect(p.lock).toBe("absent");
    expect(h.reads.map((r) => r.path)).not.toContain(LOCK_PATH);
    expect(p.targets.every((t) => t.lock === undefined)).toBe(true);
  });

  it("ignores a links.lock that is not at the root", async () => {
    const files = repoFiles();
    files.set("docs/links.lock", readFileSync(join(LOCK_DIR, "valid.links.lock")));
    const h = harness({ files });
    const p = await plan(h);
    expect(p.lock).toBe("absent");
    expect(h.reads.map((r) => r.path)).not.toContain("docs/links.lock");
  });
});

describe("POST /api/plan: a valid links.lock", () => {
  it("is read once at the pinned SHA with the 2 MB cap", async () => {
    const h = harness({ files: repoFiles("valid.links.lock") });
    const p = await plan(h);
    expect(p.lock).toBe("valid");
    const lockReads = h.reads.filter((r) => r.path === LOCK_PATH);
    expect(lockReads).toEqual([{ ref: { owner: "octocat", repo: "haunted-docs", sha: SHA }, path: LOCK_PATH, maxBytes: LIMITS.lockMaxBytes }]);
    expect(LIMITS.lockMaxBytes).toBe(2 * 1024 * 1024);
  });

  it("attaches a LockView to each matching target and to no other", async () => {
    const p = await plan(harness({ files: repoFiles("valid.links.lock"), failBlame: ["docs/guide.md"] }));
    expect(target(p, GUIDE).lock).toEqual({
      title: "Install guide",
      finalUrl: "https://old-docs.example.com/guide/",
      snapshotUrl: "https://web.archive.org/web/20190304101010/https://old-docs.example.com/guide",
      hasFingerprint: true,
    });
    expect(target(p, BLOG).lock).toEqual({
      writtenAt: "2017-05-02T08:00:00.000Z",
      title: "Launch post",
      finalUrl: "https://blog.example.net/2019/launch/",
      hasFingerprint: false,
    });
    expect(target(p, API).lock).toBeUndefined();
    expect(p.targets.some((t) => t.url.includes("gone.example.com"))).toBe(false);
  });

  it("keeps the lock's written date only for a target that blame did not date", async () => {
    const dated = await plan(harness({ files: repoFiles("valid.links.lock") }));
    expect(target(dated, BLOG).linkedAt).toBeDefined();
    expect(target(dated, BLOG).lock?.writtenAt).toBeUndefined();
    expect(target(dated, GUIDE).lock?.writtenAt).toBeUndefined();

    const undated = await plan(harness({ files: repoFiles("valid.links.lock"), failBlame: ["docs/guide.md"] }));
    expect(target(undated, BLOG).lock?.writtenAt).toBe("2017-05-02T08:00:00.000Z");
  });

  it("never changes a target's URL, linkedAt or tag, so it cannot steer the check", async () => {
    const opts = { failBlame: ["docs/guide.md"] };
    const without = await plan(harness(opts));
    const withLock = await plan(harness({ ...opts, files: repoFiles("valid.links.lock") }));
    expect(withoutLock(withLock.targets)).toEqual(without.targets);
    const blog = target(withLock, BLOG);
    expect(blog.linkedAt).toBeUndefined();
    expect(verifyTag(SID, blog.key, blog.url, undefined, blog.tag, KEYS.tag)).toBe(true);
    expect(withLock.occurrences).toEqual(without.occurrences);
    expect(withLock.files).toEqual(without.files);
  });

  it("is not scanned for links itself", async () => {
    const p = await plan(harness({ files: repoFiles("valid.links.lock") }));
    expect(p.files.map((f) => f.path)).not.toContain(LOCK_PATH);
  });
});

describe("POST /api/plan: an invalid links.lock", () => {
  async function expectInvalid(h: ReturnType<typeof harness>): Promise<PlanResponse> {
    const p = await plan(h);
    expect(p.lock).toBe("invalid");
    expect(p.targets.every((t) => t.lock === undefined)).toBe(true);
    return p;
  }

  it.each(["duplicate-key.links.lock", "control-title.links.lock", "script-final-url.links.lock"])(
    "rejects %s with the core validator and uses nothing from it",
    async (name) => {
      await expectInvalid(harness({ files: repoFiles(name) }));
    },
  );

  it.each([
    ["not JSON", "{ links: "],
    ["an HTML page", "<!doctype html><script>alert(1)</script>"],
    ["not UTF-8", Buffer.from([0x7b, 0xff, 0xfe, 0x7d])],
    ["the wrong version", JSON.stringify({ lockfileVersion: 2, links: {} })],
    ["an unknown field", JSON.stringify({ lockfileVersion: 1, links: {}, verdicts: { "https://a.example/": "alive" } })],
  ] as const)("rejects %s", async (_name, body) => {
    await expectInvalid(harness({ files: repoFiles(Buffer.from(body)) }));
  });

  it("does not read a lock the tree says is over 2 MB", async () => {
    const h = harness({
      files: repoFiles(Buffer.from("{}")),
      tree: (entries) => entries.map((e) => (e.path === LOCK_PATH ? { ...e, size: LIMITS.lockMaxBytes + 1 } : e)),
    });
    await expectInvalid(h);
    expect(h.reads.map((r) => r.path)).not.toContain(LOCK_PATH);
  });

  it("treats a read past the cap as invalid", async () => {
    const big = Buffer.alloc(LIMITS.lockMaxBytes + 10, 0x20);
    await expectInvalid(harness({ files: repoFiles(big), tree: (entries) => entries.map((e) => (e.path === LOCK_PATH ? { path: e.path, type: e.type, mode: e.mode } : e)) }));
  });

  it("treats bytes over the cap from a misbehaving reader as invalid", async () => {
    const files = repoFiles(Buffer.from("{}"));
    const readFile: PlanDeps["readFile"] = async (_ref, path) => {
      if (path === LOCK_PATH) return Buffer.alloc(LIMITS.lockMaxBytes + 1, 0x20);
      const bytes = files.get(path);
      if (bytes === undefined) throw new RawReadError("not-found", "missing", 404);
      return bytes;
    };
    await expectInvalid(harness({ files, readFile }));
  });

  it("treats a failed read as invalid and still answers the plan", async () => {
    const files = repoFiles(Buffer.from("{}"));
    const readFile: PlanDeps["readFile"] = async (_ref, path) => {
      if (path === LOCK_PATH) throw new RawReadError("http-status", "500", 500);
      const bytes = files.get(path);
      if (bytes === undefined) throw new RawReadError("not-found", "missing", 404);
      return bytes;
    };
    const p = await expectInvalid(harness({ files, readFile }));
    expect(p.targets.length).toBeGreaterThan(0);
  });

  it("does not follow a links.lock symlink", async () => {
    const h = harness({
      files: repoFiles("valid.links.lock"),
      tree: (entries) => entries.map((e) => (e.path === LOCK_PATH ? { ...e, mode: "120000" } : e)),
    });
    await expectInvalid(h);
    expect(h.reads.map((r) => r.path)).not.toContain(LOCK_PATH);
  });
});
