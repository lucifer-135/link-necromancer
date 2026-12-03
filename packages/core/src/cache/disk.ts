/**
 * DiskCache — file-backed cache under `.necromancer/cache/` (CLI only).
 *
 * Each entry lives in `<sha256(key)>.json` as `{ value, expiresAt, datePaths }`.
 * Dates inside `value` are written as ISO 8601 strings; `datePaths` records
 * where they were so the cache layer revives exactly those positions on read
 * and leaves ordinary strings alone.
 *
 * Writes go to a unique `.tmp` file first and are then renamed onto the
 * target. On Windows the rename can fail transiently with EBUSY/EPERM while
 * another process holds the target open; it is retried up to 3 times.
 */

import { createHash, randomBytes } from "node:crypto";
import { promises as fsp } from "node:fs";
import { join } from "node:path";
import type { Cache } from "./index.js";
import { isCacheable } from "./keys.js";

export const DEFAULT_DISK_CACHE_DIR = join(".necromancer", "cache");

/** The subset of `fs/promises` DiskCache uses; injectable for tests. */
export interface DiskCacheFs {
  mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, data: string, encoding: "utf8"): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface DiskCacheOptions {
  fs?: DiskCacheFs;
  /** Base delay between rename retries; multiplied by the attempt number. Default 50 ms. */
  renameRetryDelayMs?: number;
}

const RENAME_RETRIES = 3;
const RETRYABLE_RENAME_CODES = new Set(["EBUSY", "EPERM"]);

type PathSegment = string | number;

interface StoredEntry {
  value: unknown;
  expiresAt: number;
  datePaths?: PathSegment[][];
}

export class DiskCache implements Cache {
  private readonly fs: DiskCacheFs;
  private readonly retryDelayMs: number;
  private dirReady: Promise<unknown> | undefined;

  constructor(
    private readonly dir: string = DEFAULT_DISK_CACHE_DIR,
    options: DiskCacheOptions = {},
  ) {
    this.fs = options.fs ?? fsp;
    this.retryDelayMs = options.renameRetryDelayMs ?? 50;
  }

  async get<T>(key: string): Promise<T | undefined> {
    const file = this.fileFor(key);
    let entry: StoredEntry;
    try {
      const parsed: unknown = JSON.parse(await this.fs.readFile(file, "utf8"));
      if (!isStoredEntry(parsed)) return undefined;
      entry = parsed;
    } catch {
      return undefined;
    }
    if (Date.now() > entry.expiresAt) {
      await this.fs.unlink(file).catch(() => undefined);
      return undefined;
    }
    return reviveDates(entry.value, entry.datePaths ?? []) as T;
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    if (!isCacheable(value)) return;

    const datePaths: PathSegment[][] = [];
    const encoded = encode(value, [], datePaths);
    const entry: StoredEntry = { value: encoded, expiresAt: Date.now() + ttlMs, datePaths };

    this.dirReady ??= this.fs.mkdir(this.dir, { recursive: true });
    await this.dirReady;

    const target = this.fileFor(key);
    const tmp = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    await this.fs.writeFile(tmp, JSON.stringify(entry), "utf8");
    try {
      await this.renameWithRetry(tmp, target);
    } catch (err) {
      await this.fs.unlink(tmp).catch(() => undefined);
      throw err;
    }
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== undefined;
  }

  private fileFor(key: string): string {
    return join(this.dir, `${createHash("sha256").update(key).digest("hex")}.json`);
  }

  private async renameWithRetry(from: string, to: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.fs.rename(from, to);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (attempt >= RENAME_RETRIES || code === undefined || !RETRYABLE_RENAME_CODES.has(code)) {
          throw err;
        }
        await sleep(this.retryDelayMs * (attempt + 1));
      }
    }
  }
}

function isStoredEntry(v: unknown): v is StoredEntry {
  return (
    typeof v === "object" &&
    v !== null &&
    "value" in v &&
    typeof (v as { expiresAt?: unknown }).expiresAt === "number"
  );
}

/**
 * Converts a value to a JSON-safe tree, writing Dates as ISO strings and
 * recording each Date's path. Follows JSON.stringify semantics for
 * undefined and invalid Dates.
 */
function encode(value: unknown, path: PathSegment[], datePaths: PathSegment[][]): unknown {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    datePaths.push(path);
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item, i) => {
      const out = encode(item, [...path, i], datePaths);
      return out === undefined ? null : out;
    });
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const enc = encode(v, [...path, k], datePaths);
      if (enc !== undefined) out[k] = enc;
    }
    return out;
  }
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  return value;
}

function reviveDates(value: unknown, datePaths: PathSegment[][]): unknown {
  let root = value;
  for (const p of datePaths) {
    if (p.length === 0) {
      if (typeof root === "string") root = new Date(root);
      continue;
    }
    let parent: unknown = root;
    for (const seg of p.slice(0, -1)) {
      parent = typeof parent === "object" && parent !== null
        ? (parent as Record<PathSegment, unknown>)[seg]
        : undefined;
    }
    const last = p[p.length - 1] as PathSegment;
    if (typeof parent === "object" && parent !== null) {
      const container = parent as Record<PathSegment, unknown>;
      const raw = container[last];
      if (typeof raw === "string") container[last] = new Date(raw);
    }
  }
  return root;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
