/**
 * Tests for src/cache/disk.ts — DiskCache.
 *
 * Each test uses its own temporary directory under the OS temp dir.
 */

import { createHash } from "node:crypto";
import { promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CACHE_TTL_MS,
  DEFAULT_DISK_CACHE_DIR,
  DiskCache,
  type DiskCacheFs,
} from "../src/cache/index.js";

let dir: string;

beforeEach(async () => {
  dir = await fsp.mkdtemp(join(tmpdir(), "necro-cache-"));
});

afterEach(async () => {
  vi.useRealTimers();
  await fsp.rm(dir, { recursive: true, force: true });
});

function fileFor(key: string): string {
  return join(dir, `${createHash("sha256").update(key).digest("hex")}.json`);
}

function errWithCode(code: string): NodeJS.ErrnoException {
  const e: NodeJS.ErrnoException = new Error(code);
  e.code = code;
  return e;
}

describe("DiskCache — basics", () => {
  it("defaults to .necromancer/cache", () => {
    expect(DEFAULT_DISK_CACHE_DIR).toBe(join(".necromancer", "cache"));
  });

  it("round-trips a value through disk", async () => {
    const c = new DiskCache(dir);
    await c.set("http:https://a.org/", { verdict: "alive", n: 1 }, 1000);
    expect(await c.get("http:https://a.org/")).toEqual({ verdict: "alive", n: 1 });
    expect(await c.has("http:https://a.org/")).toBe(true);
  });

  it("is visible to a second instance on the same directory (cross-run)", async () => {
    await new DiskCache(dir).set("k", [1, 2, 3], 1000);
    expect(await new DiskCache(dir).get("k")).toEqual([1, 2, 3]);
  });

  it("names the file sha256(key).json and stores { value, expiresAt }", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
    const c = new DiskCache(dir);
    await c.set("rdap:a.org", { status: "notFound" }, CACHE_TTL_MS.rdap);
    const raw = JSON.parse(await fsp.readFile(fileFor("rdap:a.org"), "utf8"));
    expect(raw.value).toEqual({ status: "notFound" });
    expect(raw.expiresAt).toBe(Date.parse("2024-01-01T00:00:00Z") + CACHE_TTL_MS.rdap);
  });

  it("creates the cache directory when it does not exist", async () => {
    const nested = join(dir, "a", "b");
    const c = new DiskCache(nested);
    await c.set("k", "v", 1000);
    expect(await c.get("k")).toBe("v");
  });

  it("returns undefined for a missing key", async () => {
    const c = new DiskCache(dir);
    expect(await c.get("nope")).toBeUndefined();
    expect(await c.has("nope")).toBe(false);
  });

  it("returns undefined for a corrupt entry file", async () => {
    await fsp.writeFile(fileFor("bad"), "{not json", "utf8");
    const c = new DiskCache(dir);
    expect(await c.get("bad")).toBeUndefined();
  });
});

describe("DiskCache — TTL", () => {
  it("expires entries after the TTL and removes the file", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
    const c = new DiskCache(dir);
    await c.set("cdx:u?", [], CACHE_TTL_MS.cdx);

    vi.setSystemTime(new Date("2024-01-07T23:59:59Z"));
    expect(await c.has("cdx:u?")).toBe(true);

    vi.setSystemTime(new Date("2024-01-08T00:00:00.001Z"));
    expect(await c.get("cdx:u?")).toBeUndefined();
    await expect(fsp.access(fileFor("cdx:u?"))).rejects.toThrow();
  });
});

describe("DiskCache — Date revival", () => {
  it("stores Dates as ISO 8601 strings and revives them on read", async () => {
    const c = new DiskCache(dir);
    const reg = new Date("2019-05-05T10:20:30.000Z");
    await c.set(
      "rdap:a.org",
      { status: "registered", registrationDate: reg, expirationDate: null, nameservers: ["ns1.a.org"] },
      1000,
    );

    const raw = JSON.parse(await fsp.readFile(fileFor("rdap:a.org"), "utf8"));
    expect(raw.value.registrationDate).toBe("2019-05-05T10:20:30.000Z");

    const got = await c.get<{ registrationDate: Date; expirationDate: Date | null }>("rdap:a.org");
    expect(got?.registrationDate).toBeInstanceOf(Date);
    expect(got?.registrationDate.getTime()).toBe(reg.getTime());
    expect(got?.expirationDate).toBeNull();
  });

  it("revives Dates nested in arrays and objects", async () => {
    const c = new DiskCache(dir);
    const d1 = new Date("2001-01-01T00:00:00Z");
    const d2 = new Date("2002-02-02T00:00:00Z");
    await c.set("k", { list: [{ at: d1 }, { at: d2 }], top: d1 }, 1000);
    const got = await c.get<{ list: Array<{ at: Date }>; top: Date }>("k");
    expect(got?.list[0]?.at).toBeInstanceOf(Date);
    expect(got?.list[1]?.at.toISOString()).toBe(d2.toISOString());
    expect(got?.top).toBeInstanceOf(Date);
  });

  it("revives a top-level Date value", async () => {
    const c = new DiskCache(dir);
    const d = new Date("2010-10-10T00:00:00Z");
    await c.set("k", d, 1000);
    const got = await c.get<Date>("k");
    expect(got).toBeInstanceOf(Date);
    expect(got?.getTime()).toBe(d.getTime());
  });

  it("does not turn ordinary ISO-looking strings into Dates", async () => {
    const c = new DiskCache(dir);
    await c.set("k", { text: "2019-05-05T10:20:30.000Z" }, 1000);
    const got = await c.get<{ text: unknown }>("k");
    expect(got?.text).toBe("2019-05-05T10:20:30.000Z");
  });
});

describe("DiskCache — error results never cached", () => {
  it("does not write an RDAP error result", async () => {
    const c = new DiskCache(dir);
    await c.set("rdap:a.org", { status: "error", message: "HTTP 503" }, 1000);
    expect(await c.has("rdap:a.org")).toBe(false);
    expect(await fsp.readdir(dir)).toEqual([]);
  });

  it("does not write a DNS error result", async () => {
    const c = new DiskCache(dir);
    await c.set("dns:a.org", { status: "error", message: "ESERVFAIL" }, 1000);
    expect(await c.has("dns:a.org")).toBe(false);
  });

  it("does cache notFound, unsupportedTld and DNS ok results", async () => {
    const c = new DiskCache(dir);
    await c.set("a", { status: "notFound" }, 1000);
    await c.set("b", { status: "unsupportedTld" }, 1000);
    await c.set("c", { status: "ok", addresses: ["1.1.1.1"] }, 1000);
    expect(await c.has("a")).toBe(true);
    expect(await c.has("b")).toBe(true);
    expect(await c.has("c")).toBe(true);
  });
});

describe("DiskCache — atomic write", () => {
  function recordingFs(renameFailures: string[]): {
    fs: DiskCacheFs;
    writes: string[];
    renames: Array<[string, string]>;
    unlinks: string[];
  } {
    const writes: string[] = [];
    const renames: Array<[string, string]> = [];
    const unlinks: string[] = [];
    const failures = [...renameFailures];
    const fs: DiskCacheFs = {
      mkdir: (p, o) => fsp.mkdir(p, o),
      readFile: (p, e) => fsp.readFile(p, e),
      writeFile: async (p, d, e) => {
        writes.push(p);
        await fsp.writeFile(p, d, e);
      },
      rename: async (a, b) => {
        renames.push([a, b]);
        const code = failures.shift();
        if (code !== undefined) throw errWithCode(code);
        await fsp.rename(a, b);
      },
      unlink: async (p) => {
        unlinks.push(p);
        await fsp.unlink(p);
      },
    };
    return { fs, writes, renames, unlinks };
  }

  it("writes to a .tmp file and renames it onto sha256(key).json", async () => {
    const r = recordingFs([]);
    const c = new DiskCache(dir, { fs: r.fs });
    await c.set("k", "v", 1000);
    expect(r.writes).toHaveLength(1);
    expect(r.writes[0]?.endsWith(".tmp")).toBe(true);
    expect(r.renames).toEqual([[r.writes[0], fileFor("k")]]);
    expect(await fsp.readdir(dir)).toEqual([`${createHash("sha256").update("k").digest("hex")}.json`]);
  });

  it("never leaves a partial target file: the target only appears after rename", async () => {
    let targetExistedBeforeRename = true;
    const r = recordingFs([]);
    const fs: DiskCacheFs = {
      ...r.fs,
      rename: async (a, b) => {
        targetExistedBeforeRename = await fsp.access(b).then(
          () => true,
          () => false,
        );
        await r.fs.rename(a, b);
      },
    };
    await new DiskCache(dir, { fs }).set("k", { big: "x".repeat(10_000) }, 1000);
    expect(targetExistedBeforeRename).toBe(false);
  });

  it("retries rename on EBUSY and EPERM, then succeeds", async () => {
    const r = recordingFs(["EBUSY", "EPERM", "EBUSY"]);
    const c = new DiskCache(dir, { fs: r.fs, renameRetryDelayMs: 1 });
    await c.set("k", "v", 1000);
    expect(r.renames).toHaveLength(4);
    expect(await c.get("k")).toBe("v");
  });

  it("gives up after 3 retries, removes the .tmp file and rejects", async () => {
    const r = recordingFs(["EPERM", "EPERM", "EPERM", "EPERM"]);
    const c = new DiskCache(dir, { fs: r.fs, renameRetryDelayMs: 1 });
    await expect(c.set("k", "v", 1000)).rejects.toMatchObject({ code: "EPERM" });
    expect(r.renames).toHaveLength(4);
    expect(r.unlinks).toEqual([r.writes[0]]);
    expect(await fsp.readdir(dir)).toEqual([]);
  });

  it("does not retry other rename errors", async () => {
    const r = recordingFs(["EACCES"]);
    const c = new DiskCache(dir, { fs: r.fs, renameRetryDelayMs: 1 });
    await expect(c.set("k", "v", 1000)).rejects.toMatchObject({ code: "EACCES" });
    expect(r.renames).toHaveLength(1);
    expect(await fsp.readdir(dir)).toEqual([]);
  });

  it("concurrent writers to the same key use distinct .tmp files", async () => {
    const r = recordingFs([]);
    const c = new DiskCache(dir, { fs: r.fs });
    await Promise.all([c.set("k", 1, 1000), c.set("k", 2, 1000), c.set("k", 3, 1000)]);
    expect(new Set(r.writes).size).toBe(3);
    expect([1, 2, 3]).toContain(await c.get("k"));
    expect(await fsp.readdir(dir)).toHaveLength(1);
  });
});
