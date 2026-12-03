import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  estimateJaccard,
  serializeLock,
  sketchText,
  type Fingerprint,
  type LockEntry,
  type LockObservation,
  type Ports,
  type SeanceResult,
  type WaybackClient,
} from "@link-necromancer/core/pure";
import type { observePage } from "@link-necromancer/core";
import { resetWaybackSlotForTesting } from "@link-necromancer/core/testing";
import type { RecallResponse } from "../../lib/api-types";
import { LIMITS } from "../../lib/config";
import { nullBlame } from "../../lib/ports/index";
import { RawReadError, type RawRef } from "../../lib/ports/raw";
import { createRateLimiter } from "../../lib/rate-limit";
import { signToken, tagTarget } from "../../lib/scan-token";
import { loadServerConfig } from "../../lib/server-config";
import { createLockCache, readLockAt, LOCK_CACHE_MAX } from "../../lib/server/lock-cache";
import { LOCK_PATH } from "../../lib/server/plan";
import { createSeanceHandler, type SeanceDeps } from "../../lib/server/seance";

const LOCK_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../fixtures/web/lock");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const NOW = Date.parse("2025-12-01T12:00:00Z");
const CONFIG = loadServerConfig({ NECRO_SERVER_SECRET: "l".repeat(40), GITHUB_TOKEN: "ghp_seanceLockToken" });
if (!CONFIG.ok) throw new Error("test config must be ok");
const KEYS = CONFIG.keys;
const CANONICAL = "https://old-docs.example.com/guide";
const KEY = `${CANONICAL}#`;
const DATE = "2019-03-12T09:30:00.000Z";
const REF: RawRef = { owner: "octocat", repo: "haunted-docs", sha: SHA };

const THEN_TEXT = "Install the toolkit with the setup script and then run the first example from the guide to check it works on your machine today";
const NOW_TEXT = "This product has been retired and the toolkit is no longer offered; read the archive notice for the history of the project instead";

function fingerprint(text: string): Fingerprint {
  return sketchText(text);
}

function lockBytes(entry: Partial<LockEntry> = {}): Buffer {
  const full: LockEntry = {
    linkedAt: "2019-03-12T09:30:00.000Z",
    recordedAt: "2019-03-13",
    finalUrl: `${CANONICAL}/`,
    title: "Install guide",
    fingerprint: fingerprint(THEN_TEXT),
    snapshot: null,
    ...entry,
  };
  return Buffer.from(serializeLock({ lockfileVersion: 1, links: new Map([[CANONICAL, full]]) }));
}

function observation(fp: Fingerprint | null, ok = true): LockObservation {
  return { canonicalUrl: CANONICAL, linkedAt: null, ok, finalUrl: null, title: null, fingerprint: fp, snapshot: "not-queried" };
}

type ObserveFn = typeof observePage;
type ReadFileFn = NonNullable<SeanceDeps["readFile"]>;

function fakeWayback(): WaybackClient {
  return { cdxQuery: async () => [], fetchCapture: async () => ({ status: 404, headers: {}, body: "" }) };
}

function fakePorts(): Ports {
  return {
    http: {
      fetch: async () => {
        throw new Error("no network in tests");
      },
    },
    dns: { resolve: async () => ({ status: "ok", addresses: ["93.184.216.34"] }), resolveNs: async () => [] },
    rdap: { lookup: async () => ({ status: "error", message: "offline" }) },
    wayback: fakeWayback(),
    github: {
      graphqlBlame: async () => [],
      repoTree: async () => [],
      resolveRename: async () => ({ owner: "o", repo: "r" }),
      ownerStatus: async () => "unknown",
    },
    blame: nullBlame,
  };
}

let sidCounter = 0;

function harness(opts: { lock?: Buffer | Error; seance?: SeanceResult; observe?: ObserveFn; sid?: string } = {}) {
  const sid = opts.sid ?? `sid-lock-${++sidCounter}`;
  const lock = opts.lock ?? lockBytes();
  const readFile = vi.fn<ReadFileFn>(async () => {
    if (lock instanceof Error) throw lock;
    return lock;
  });
  const observe = vi.fn<ObserveFn>(opts.observe ?? (async () => observation(fingerprint(NOW_TEXT))));
  const deps: SeanceDeps = {
    config: CONFIG,
    limiter: createRateLimiter(10_000, 600_000),
    makePorts: () => fakePorts(),
    now: () => NOW,
    runSeance: vi.fn(async () => opts.seance ?? { ran: false }),
    recallThen: vi.fn(async () => ({ ran: false as const })),
    newestCapture: vi.fn(async () => ({ status: "ok" as const })),
    readFile,
    observePage: observe,
    lockCache: createLockCache(),
  };
  const scan = signToken({ v: 1, sid, o: REF.owner, r: REF.repo, sha: SHA, exp: NOW + LIMITS.tokenTtlMs }, KEYS.token);
  const request = (want = "both") => {
    const params = new URLSearchParams({ url: CANONICAL, date: DATE, key: KEY, scan, tag: tagTarget(sid, KEY, CANONICAL, DATE, KEYS.tag), want });
    return new Request(`https://necro.example/api/seance?${params.toString()}`, { headers: { "x-real-ip": "203.0.113.7" } });
  };
  const recall = async (want = "both"): Promise<RecallResponse> => {
    const res = await createSeanceHandler(deps)(request(want));
    expect(res.status).toBe(200);
    return (await res.json()) as RecallResponse;
  };
  return { deps, readFile, observe, recall };
}

afterEach(() => {
  resetWaybackSlotForTesting();
});

describe("lock-cache: readLockAt", () => {
  it("reads links.lock at the given commit with the 2 MB cap and validates it with core", async () => {
    const readFile = vi.fn<ReadFileFn>(async () => lockBytes());
    const lock = await readLockAt(readFile, REF, NOW, new AbortController().signal);
    expect(readFile).toHaveBeenCalledWith(REF, LOCK_PATH, LIMITS.lockMaxBytes, expect.any(AbortSignal));
    expect(lock?.links.get(CANONICAL)?.title).toBe("Install guide");
  });

  it.each(["duplicate-key.links.lock", "control-title.links.lock", "script-final-url.links.lock"])("gives null for %s", async (name) => {
    const bytes = readFileSync(join(LOCK_DIR, name));
    expect(await readLockAt(async () => bytes, REF, NOW, new AbortController().signal)).toBeNull();
  });

  it("gives null for a read error, a missing file or bytes over the cap", async () => {
    const signal = new AbortController().signal;
    expect(await readLockAt(async () => Promise.reject(new RawReadError("http-status", "500", 500)), REF, NOW, signal)).toBeNull();
    expect(await readLockAt(async () => Promise.reject(new RawReadError("not-found", "404", 404)), REF, NOW, signal)).toBeNull();
    expect(await readLockAt(async () => Buffer.alloc(LIMITS.lockMaxBytes + 1, 0x20), REF, NOW, signal)).toBeNull();
  });
});

describe("lock-cache: createLockCache", () => {
  it("loads once per sid, also for concurrent calls", async () => {
    const cache = createLockCache();
    const load = vi.fn(async () => null);
    await Promise.all([cache.get("a", load), cache.get("a", load), cache.get("a", load)]);
    await cache.get("a", load);
    expect(load).toHaveBeenCalledTimes(1);
    await cache.get("b", load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps at most 50 scans and evicts the oldest", async () => {
    expect(LOCK_CACHE_MAX).toBe(50);
    const cache = createLockCache();
    const load = vi.fn(async () => null);
    for (let i = 0; i <= LOCK_CACHE_MAX; i++) await cache.get(`sid-${i}`, load);
    expect(cache.size()).toBe(LOCK_CACHE_MAX);
    await cache.get(`sid-${LOCK_CACHE_MAX}`, load);
    expect(load).toHaveBeenCalledTimes(LOCK_CACHE_MAX + 1);
    await cache.get("sid-0", load);
    expect(load).toHaveBeenCalledTimes(LOCK_CACHE_MAX + 2);
  });

  it("does not keep a load that rejected, such as an aborted read", async () => {
    const cache = createLockCache();
    const load = vi.fn<() => Promise<null>>().mockRejectedValueOnce(new Error("aborted")).mockResolvedValue(null);
    expect(await cache.get("a", load)).toBeNull();
    expect(await cache.get("a", load)).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("GET /api/seance: lockEstimate", () => {
  it("is the core fingerprint estimate when no capture exists and the live page is observed", async () => {
    const h = harness();
    const body = await h.recall();
    const expected = 1 - estimateJaccard(fingerprint(THEN_TEXT), fingerprint(NOW_TEXT));
    expect(body.lockEstimate).toBe(expected);
    expect(expected).toBeGreaterThan(0.5);
    expect(h.readFile).toHaveBeenCalledWith(REF, LOCK_PATH, LIMITS.lockMaxBytes, expect.any(AbortSignal));
    const [target, , runtime, options] = h.observe.mock.calls[0];
    expect(target).toEqual({ canonicalUrl: CANONICAL, linkedAt: null });
    expect(runtime.signal).toBeInstanceOf(AbortSignal);
    expect(options.archive).toBe(false);
  });

  it("changes nothing else in the response, so it cannot change a verdict", async () => {
    const withLock = await harness().recall();
    const without = await harness({ lock: new RawReadError("not-found", "404", 404) }).recall();
    expect(without.lockEstimate).toBeUndefined();
    const { lockEstimate: _e, ...rest } = withLock;
    expect(rest).toEqual(without);
    expect(rest.seance).toEqual({ ran: false });
  });

  it("re-reads the lock once per scan", async () => {
    const h = harness();
    await h.recall();
    await h.recall();
    expect(h.readFile).toHaveBeenCalledTimes(1);
    expect(h.observe).toHaveBeenCalledTimes(2);
  });

  it("is not set when a capture exists", async () => {
    const seance: SeanceResult = {
      ran: true,
      evidence: { snapshotTimestamp: "20190304101010", snapshotUrl: "https://web.archive.org/web/x", drift: 0.8, liveText: "a", archiveText: "b", wordDiff: "" },
    };
    const h = harness({ seance });
    expect((await h.recall()).lockEstimate).toBeUndefined();
    expect(h.readFile).not.toHaveBeenCalled();
    expect(h.observe).not.toHaveBeenCalled();
  });

  it("is not set for want=then, where no live text exists", async () => {
    const h = harness();
    expect((await h.recall("then")).lockEstimate).toBeUndefined();
    expect(h.readFile).not.toHaveBeenCalled();
    expect(h.observe).not.toHaveBeenCalled();
  });

  it("is not set when the archive failed", async () => {
    const h = harness();
    h.deps.runSeance = vi.fn(async () => {
      throw new Error("CDX 503");
    });
    const body = await h.recall();
    expect(body.reason).toBe("archive-unavailable");
    expect(body.lockEstimate).toBeUndefined();
    expect(h.observe).not.toHaveBeenCalled();
  });

  it.each(["duplicate-key.links.lock", "control-title.links.lock", "script-final-url.links.lock"])(
    "is never set from a lock the plan marks invalid (%s)",
    async (name) => {
      const h = harness({ lock: readFileSync(join(LOCK_DIR, name)) });
      expect((await h.recall()).lockEstimate).toBeUndefined();
      expect(h.observe).not.toHaveBeenCalled();
    },
  );

  it("is not set for an entry without a fingerprint, or a URL the lock does not list", async () => {
    const noFp = harness({ lock: lockBytes({ fingerprint: null, recordedAt: null }) });
    expect((await noFp.recall()).lockEstimate).toBeUndefined();
    expect(noFp.observe).not.toHaveBeenCalled();
    const other = Buffer.from(serializeLock({ lockfileVersion: 1, links: new Map() }));
    const missing = harness({ lock: other });
    expect((await missing.recall()).lockEstimate).toBeUndefined();
    expect(missing.observe).not.toHaveBeenCalled();
  });

  it("is not set when the live page cannot be observed, and the recall still answers", async () => {
    const notOk = harness({ observe: async () => observation(null, false) });
    expect((await notOk.recall()).lockEstimate).toBeUndefined();
    const throws = harness({
      observe: async () => {
        throw new Error("boom");
      },
    });
    const body = await throws.recall();
    expect(body.lockEstimate).toBeUndefined();
    expect(body.reason).toBeUndefined();
  });

  it("is not set when the token's commit has a lock that cannot be read", async () => {
    const h = harness({ lock: new RawReadError("http-status", "500", 500) });
    expect((await h.recall()).lockEstimate).toBeUndefined();
    expect(h.observe).not.toHaveBeenCalled();
  });
});
