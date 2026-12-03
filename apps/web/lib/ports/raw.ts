/**
 * Raw file reads for the plan route and exports. Every read is pinned to a
 * commit SHA on `raw.githubusercontent.com`, runs through core `guardedFetch`
 * (SSRF guard before connecting) with `maxHops = 0` so no redirect is
 * followed, and is refused past a caller-given size cap.
 */

import {
  SsrfError,
  TooManyRedirectsError,
  guardedFetch,
  type SchedulerLike,
} from "@link-necromancer/core";
import type { DnsResolver, HttpClient } from "@link-necromancer/core/pure";
import { OWNER_PATTERN, REPO_PATTERN } from "../repo-url";

/**
 * The production HttpClient's body limit (2 MB, tech.md). Core does not
 * export its `MAX_BODY_BYTES` from the public entry, so the value is restated.
 */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;

export const RAW_HOST = "raw.githubusercontent.com";
const RAW_PREFIX = `https://${RAW_HOST}/`;

export interface RawDeps {
  http: HttpClient;
  dns: DnsResolver;
  scheduler: SchedulerLike;
}

export interface RawRef {
  owner: string;
  repo: string;
  /** Full commit id: 40 hex characters (SHA-1) or 64 (SHA-256), lowercase. */
  sha: string;
}

export type RawReadErrorCode =
  | "invalid-ref" // owner, repo or SHA is malformed
  | "invalid-path" // empty, absolute, `.`/`..` or empty segment, NUL
  | "refused-host" // not https://raw.githubusercontent.com
  | "blocked" // the SSRF guard refused the resolved address or name
  | "redirect" // the server answered with a redirect
  | "not-found" // 404
  | "http-status" // any other non-200 status
  | "too-large"; // over the size cap

export class RawReadError extends Error {
  readonly code: RawReadErrorCode;
  readonly status?: number;

  constructor(code: RawReadErrorCode, message: string, status?: number) {
    super(message);
    this.name = "RawReadError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

// Fixed-length character classes: linear time.
const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** `https://raw.githubusercontent.com/<owner>/<repo>/<sha>/<path>` with each path segment percent-encoded. */
export function rawFileUrl(ref: RawRef, path: string): string {
  if (!OWNER_PATTERN.test(ref.owner)) throw new RawReadError("invalid-ref", "Invalid repository owner.");
  if (!REPO_PATTERN.test(ref.repo) || ref.repo === "." || ref.repo === "..") {
    throw new RawReadError("invalid-ref", "Invalid repository name.");
  }
  if (!SHA_PATTERN.test(ref.sha)) throw new RawReadError("invalid-ref", "The ref must be a full commit SHA.");
  if (path === "" || path.includes("\u0000")) throw new RawReadError("invalid-path", "Invalid file path.");
  const segments = path.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new RawReadError("invalid-path", "Invalid file path.");
  }
  return `${RAW_PREFIX}${ref.owner}/${ref.repo}/${ref.sha}/${segments.map(encodeURIComponent).join("/")}`;
}

function isRawUrl(raw: string): boolean {
  if (!raw.startsWith(RAW_PREFIX)) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.hostname === RAW_HOST &&
    parsed.port === "" &&
    parsed.username === "" &&
    parsed.password === ""
  );
}

const DIGITS = /^\d{1,15}$/;

/**
 * Reads a raw URL. `maxBytes` may not exceed the core body limit (2 MB): the
 * production client cuts bodies there, so a larger cap could not be checked.
 */
export async function fetchRaw(deps: RawDeps, url: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
  if (!Number.isInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_BODY_BYTES) {
    throw new RangeError(`maxBytes must be an integer from 0 to ${MAX_BODY_BYTES}.`);
  }
  if (!isRawUrl(url)) throw new RawReadError("refused-host", `Raw reads go only to ${RAW_PREFIX}.`);

  let result: Awaited<ReturnType<typeof guardedFetch>>;
  try {
    result = await guardedFetch(
      url,
      { method: "GET", redirect: "manual", ...(signal ? { signal } : {}) },
      { http: deps.http, dns: deps.dns },
      deps.scheduler,
      0,
    );
  } catch (err) {
    if (err instanceof TooManyRedirectsError) throw new RawReadError("redirect", "The raw file server answered with a redirect.");
    if (err instanceof SsrfError) throw new RawReadError("blocked", `The raw file host was refused (${err.code}).`);
    throw err;
  }

  const { response } = result;
  if (response.status === 404) throw new RawReadError("not-found", "The file was not found at this commit.", 404);
  if (response.status !== 200) {
    throw new RawReadError("http-status", `The raw file server answered ${response.status}.`, response.status);
  }

  const lengthHeader = response.headers["content-length"];
  const declared = lengthHeader !== undefined && DIGITS.test(lengthHeader) ? Number(lengthHeader) : undefined;
  if (declared !== undefined && declared > maxBytes) throw new RawReadError("too-large", "The file is over the size limit.");

  const body = await response.bodyBuffer();
  if (body.length > maxBytes) throw new RawReadError("too-large", "The file is over the size limit.");
  // A body that fills the core limit may have been cut there; only a matching
  // Content-Length proves it is whole.
  if (body.length >= MAX_BODY_BYTES && declared !== body.length) {
    throw new RawReadError("too-large", "The file is over the size limit.");
  }
  return body;
}

/** Reads one file of a repository at a pinned commit. */
export function readRawFile(
  deps: RawDeps,
  ref: RawRef,
  path: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  let url: string;
  try {
    url = rawFileUrl(ref, path);
  } catch (err) {
    return Promise.reject(err);
  }
  return fetchRaw(deps, url, maxBytes, signal);
}
