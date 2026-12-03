/**
 * Production HttpClient built on an undici Agent.
 *
 * Connection safety:
 *   - The Agent's connector uses a `lookup` that answers only from the
 *     approved-IP registry, which holds the addresses guardedFetch approved
 *     for each hostname. A hostname with no approval fails the connection;
 *     DNS is never consulted at connection time.
 *   - After the socket connects, its remote address is checked against the
 *     registry again. This also covers IP-literal hosts, for which Node skips
 *     `lookup` entirely.
 *   - Every request is sent with `reset: true` on an HTTP/1.1-only Agent, so a
 *     socket carries exactly one request and is never reused by a later
 *     request whose approval may differ.
 *
 * Concurrency: approvals are grants. Each request adds its own grant for its
 * hostname and releases only that grant when its response headers arrive or
 * the request fails. While two requests to the same host are in flight the
 * lookup may return addresses from either grant; every one of them was
 * approved by the SSRF guard for that same hostname, and nothing outlives
 * the last in-flight request.
 *
 * Request semantics: exactly one request per call, redirects are never
 * followed, bodies are capped at 2 MB, and each call is aborted after at most
 * 10 s (covering headers and body). A body with Content-Encoding gzip,
 * x-gzip, br or deflate is decoded while it is read (the cap applies to the
 * decoded bytes, so a compression bomb stops at 2 MB) and the header is
 * removed; Wayback `id_` captures arrive compressed even when nothing asked
 * for it. A broken compressed stream fails the read like any other network
 * error. A caller that does not want the body
 * calls `discard()` on the response to close the socket at once.
 */

import { BlockList, isIP, type LookupFunction } from "node:net";
import type { Readable, Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate, createInflateRaw } from "node:zlib";
import { Agent, buildConnector, type Dispatcher } from "undici";
import type { HttpClient, HttpRequestOptions, HttpResponse } from "./http.js";

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_TIMEOUT_MS = 10_000;

/** Raised when a connection would go to an address the SSRF guard did not approve. */
export class UnapprovedConnectionError extends Error {
  readonly code = "ERR_NECRO_UNAPPROVED_CONNECTION";
  constructor(message: string) {
    super(message);
    this.name = "UnapprovedConnectionError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Raised when a request exceeds its time budget. */
export class HttpTimeoutError extends Error {
  readonly code = "ETIMEDOUT";
  constructor(url: string, timeoutMs: number) {
    super(`Request to ${url} timed out after ${timeoutMs} ms`);
    this.name = "TimeoutError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function normaliseHost(hostname: string): string {
  const h = hostname.toLowerCase();
  return h.startsWith("[") && h.endsWith("]") ? h.slice(1, -1) : h;
}

interface Grant {
  ips: readonly string[];
  blockList: BlockList;
}

/** hostname → active grants. Lookups return only addresses from active grants. */
export class ApprovedIpRegistry {
  private readonly grants = new Map<string, Set<Grant>>();

  /**
   * Adds a grant of approved IPs for `hostname`. Returns a release function
   * that removes this grant only; calling it again has no effect.
   */
  grant(hostname: string, ips: readonly string[]): () => void {
    const blockList = new BlockList();
    for (const ip of ips) {
      const family = isIP(ip);
      if (family === 0) throw new TypeError(`Not an IP address: ${ip}`);
      blockList.addAddress(ip, family === 6 ? "ipv6" : "ipv4");
    }
    const key = normaliseHost(hostname);
    const g: Grant = { ips: Object.freeze([...ips]), blockList };
    let set = this.grants.get(key);
    if (!set) {
      set = new Set();
      this.grants.set(key, set);
    }
    set.add(g);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.grants.get(key);
      if (!current) return;
      current.delete(g);
      if (current.size === 0) this.grants.delete(key);
    };
  }

  /** All approved IPs for `hostname` across active grants, de-duplicated. */
  lookup(hostname: string): string[] {
    const set = this.grants.get(normaliseHost(hostname));
    if (!set) return [];
    const out: string[] = [];
    for (const g of set) for (const ip of g.ips) if (!out.includes(ip)) out.push(ip);
    return out;
  }

  /** True when `ip` is in an active grant for `hostname`. */
  isApproved(hostname: string, ip: string): boolean {
    const family = isIP(ip);
    if (family === 0) return false;
    const set = this.grants.get(normaliseHost(hostname));
    if (!set) return false;
    for (const g of set) {
      if (g.blockList.check(ip, family === 6 ? "ipv6" : "ipv4")) return true;
    }
    return false;
  }
}

const sharedRegistry = new ApprovedIpRegistry();

/**
 * Registers the IPs guardedFetch approved for `hostname` in the process-wide
 * registry used by the default Agent. Call before each hop and call the
 * returned release function once the hop's response has arrived.
 */
export function setApprovedIps(hostname: string, ips: readonly string[]): () => void {
  return sharedRegistry.grant(hostname, ips);
}

/** Currently approved IPs for `hostname` in the process-wide registry. */
export function getApprovedIps(hostname: string): string[] {
  return sharedRegistry.lookup(hostname);
}

/** A `net` lookup function that answers only from `registry` and never uses DNS. */
export function createApprovedLookup(registry: ApprovedIpRegistry): LookupFunction {
  return (hostname, options, callback) => {
    const wanted = options.family === 4 || options.family === 6 ? options.family : 0;
    const addresses = registry
      .lookup(hostname)
      .map((address) => ({ address, family: isIP(address) }))
      .filter((a) => wanted === 0 || a.family === wanted);

    if (addresses.length === 0) {
      const err = new UnapprovedConnectionError(
        `No SSRF-approved address for ${hostname}; refusing to connect`,
      );
      process.nextTick(() => callback(err, "", 0));
      return;
    }
    if (options.all) {
      process.nextTick(() => callback(null, addresses));
    } else {
      const first = addresses[0] as { address: string; family: number };
      process.nextTick(() => callback(null, first.address, first.family));
    }
  };
}

function createApprovedConnector(registry: ApprovedIpRegistry): buildConnector.connector {
  const base = buildConnector({
    lookup: createApprovedLookup(registry),
    autoSelectFamily: true,
    allowH2: false,
    timeout: MAX_TIMEOUT_MS,
  });
  return (options, callback) => {
    base(options, (...args) => {
      const [err, socket] = args;
      if (err !== null) {
        callback(err, null);
        return;
      }
      const remote = socket.remoteAddress;
      if (remote === undefined || !registry.isApproved(options.hostname, remote)) {
        socket.destroy();
        callback(
          new UnapprovedConnectionError(
            `Connected address ${remote ?? "(unknown)"} is not SSRF-approved for ${options.hostname}`,
          ),
          null,
        );
        return;
      }
      callback(null, socket);
    });
  };
}

export function createApprovedIpAgent(registry: ApprovedIpRegistry): Agent {
  return new Agent({
    connect: createApprovedConnector(registry),
    allowH2: false,
    pipelining: 1,
    maxRequestsPerClient: 1,
    headersTimeout: MAX_TIMEOUT_MS,
    bodyTimeout: MAX_TIMEOUT_MS,
  });
}

let defaultAgent: Agent | undefined;

/** The process-wide Agent bound to the shared registry, created on first use. */
function getDefaultAgent(): Agent {
  defaultAgent ??= createApprovedIpAgent(sharedRegistry);
  return defaultAgent;
}

/**
 * A response whose connection can be released without reading the body.
 * Call `discard()` when the body is not needed (a 404, a redirect) so the
 * socket closes at once instead of at the timeout. It has no effect once a
 * read has started; reads after it reject. Bodies stay readable for callers
 * that never discard.
 */
export interface DiscardableHttpResponse extends HttpResponse {
  discard(): void;
}

/** The production client: an HttpClient whose responses are discardable. */
export interface DiscardingHttpClient extends HttpClient {
  fetch(url: string, options: HttpRequestOptions): Promise<DiscardableHttpResponse>;
}

export interface HttpClientImplOptions {
  /**
   * Dispatcher to send requests through. Defaults to the process-wide Agent
   * (or, when `registry` is given, an Agent bound to that registry). Tests
   * inject an undici MockAgent here.
   */
  dispatcher?: Dispatcher;
  /** Registry to record approvals in. Defaults to the process-wide registry. */
  registry?: ApprovedIpRegistry;
  /**
   * When true (default), each fetch grants `options.approvedIps` for the URL's
   * hostname for the duration of the request. Set false when the caller
   * registers approvals itself via `setApprovedIps`.
   */
  registerApprovals?: boolean;
  /** Per-request time budget; never more than 10 s. */
  timeoutMs?: number;
}

export function createHttpClient(opts: HttpClientImplOptions = {}): DiscardingHttpClient {
  const registry = opts.registry ?? sharedRegistry;
  const dispatcher =
    opts.dispatcher ??
    (opts.registry !== undefined ? createApprovedIpAgent(opts.registry) : getDefaultAgent());
  const registerApprovals = opts.registerApprovals ?? true;
  const timeoutMs = Math.min(opts.timeoutMs ?? MAX_TIMEOUT_MS, MAX_TIMEOUT_MS);

  return {
    async fetch(url: string, options: HttpRequestOptions): Promise<DiscardableHttpResponse> {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new TypeError(`Only http and https URLs can be fetched, got ${parsed.protocol}`);
      }
      if (options.approvedIps.length === 0) {
        throw new UnapprovedConnectionError(
          `No SSRF-approved address for ${parsed.hostname}; refusing to connect`,
        );
      }

      const timeoutController = new AbortController();
      const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
      timer.unref?.();
      const signal = options.signal
        ? AbortSignal.any([options.signal, timeoutController.signal])
        : timeoutController.signal;
      const timedOut = (): boolean => timeoutController.signal.aborted;

      const release = registerApprovals
        ? registry.grant(parsed.hostname, options.approvedIps)
        : () => undefined;

      let data: Dispatcher.ResponseData;
      try {
        data = await dispatcher.request({
          origin: parsed.origin,
          path: `${parsed.pathname}${parsed.search}`,
          method: options.method,
          headers: options.headers,
          signal,
          reset: true,
        });
      } catch (err) {
        clearTimeout(timer);
        if (timedOut()) throw new HttpTimeoutError(url, timeoutMs);
        throw err;
      } finally {
        release();
      }

      const headers = flattenHeaders(data.headers);
      const encodings = contentEncodings(headers["content-encoding"]);
      // The body is handed on decoded, so nobody downstream decodes it again.
      if (encodings !== undefined) delete headers["content-encoding"];
      let bodyPromise: Promise<Buffer> | undefined;
      let discarded = false;
      const readBody = (): Promise<Buffer> => {
        if (discarded) return Promise.reject(new Error(`Response body of ${url} was discarded`));
        bodyPromise ??= readCapped(data.body, MAX_BODY_BYTES, encodings ?? [])
          .catch((err: unknown) => {
            if (timedOut()) throw new HttpTimeoutError(url, timeoutMs);
            throw err;
          })
          .finally(() => clearTimeout(timer));
        return bodyPromise;
      };

      return {
        status: data.statusCode,
        headers,
        async bodyText(): Promise<string> {
          return (await readBody()).toString("utf8");
        },
        bodyBuffer: readBody,
        discard(): void {
          // A read in progress owns the stream and finishes or hits the cap.
          if (discarded || bodyPromise !== undefined) return;
          discarded = true;
          clearTimeout(timer);
          // Destroying an unread body makes undici emit RequestAbortedError;
          // nobody reads it any more, so the error must not go unhandled.
          data.body.on("error", () => undefined);
          data.body.destroy();
        },
      };
    },
  };
}

function flattenHeaders(raw: Dispatcher.ResponseData["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    out[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
  }
  return out;
}

type Encoding = "gzip" | "br" | "deflate";

/**
 * The decodings a Content-Encoding header asks for, in the order to apply
 * them (the reverse of the header order). `identity` entries are dropped.
 * Undefined when there is no header, or when it names an encoding this
 * client cannot decode: the body is then passed on as it arrived.
 */
export function contentEncodings(header: string | undefined): Encoding[] | undefined {
  if (header === undefined) return undefined;
  const out: Encoding[] = [];
  for (const raw of header.split(",")) {
    const name = raw.trim().toLowerCase();
    if (name === "" || name === "identity") continue;
    if (name === "gzip" || name === "x-gzip") out.push("gzip");
    else if (name === "br") out.push("br");
    else if (name === "deflate") out.push("deflate");
    else return undefined;
  }
  return out.reverse();
}

/** First byte of a zlib-wrapped deflate stream with a 32 KB window or smaller (RFC 1950). */
function isZlibHeader(first: number, second: number | undefined): boolean {
  return (first & 0x0f) === 8 && first >> 4 <= 7 && second !== undefined && ((first << 8) | second) % 31 === 0;
}

/**
 * A decoder for one encoding. `deflate` is meant to be zlib-wrapped but some
 * servers send raw deflate, so the first bytes decide.
 */
function decoder(encoding: Encoding, head: Buffer): Transform {
  switch (encoding) {
    case "gzip":
      return createGunzip();
    case "br":
      return createBrotliDecompress();
    case "deflate":
      return isZlibHeader(head[0] ?? 0, head[1]) ? createInflate() : createInflateRaw();
  }
}

/** Waits for the first chunk of `stream` so a decoder can be chosen; undefined at end of stream. */
async function firstChunk(stream: Readable): Promise<Buffer | undefined> {
  return new Promise<Buffer | undefined>((resolve, reject) => {
    const cleanup = (): void => {
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onError);
    };
    const onData = (chunk: Buffer | Uint8Array | string): void => {
      cleanup();
      stream.pause();
      resolve(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    };
    const onEnd = (): void => {
      cleanup();
      resolve(undefined);
    };
    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };
    stream.on("data", onData);
    stream.once("end", onEnd);
    stream.once("error", onError);
  });
}

/**
 * Chains the decoders onto `source`. Returns the decoded stream and a
 * function that destroys every stage. An error in any stage reaches the
 * returned stream.
 */
async function decodedStream(source: Readable, encodings: readonly Encoding[]): Promise<{ stream: Readable; destroy: () => void } | undefined> {
  let stream: Readable = source;
  const stages: Readable[] = [source];
  for (const encoding of encodings) {
    const head = await firstChunk(stream);
    if (head === undefined) return undefined;
    const next = decoder(encoding, head);
    const from = stream;
    from.on("error", (err: Error) => next.destroy(err));
    next.write(head);
    from.pipe(next);
    from.resume();
    stages.push(next);
    stream = next;
  }
  return {
    stream,
    destroy: () => {
      for (const s of stages) {
        s.on("error", () => undefined);
        s.destroy();
      }
    },
  };
}

/**
 * Reads at most `cap` bytes of the body, decoded with `encodings`. The cap
 * applies to the decoded bytes as they come out of the decoder, so a small
 * compressed body that expands without limit stops at `cap`. A broken
 * compressed stream rejects like any other read failure.
 */
async function readCapped(body: Dispatcher.ResponseData["body"], cap: number, encodings: readonly Encoding[]): Promise<Buffer> {
  let source: Readable = body;
  let destroy = (): void => {
    body.destroy();
  };
  if (encodings.length > 0) {
    const decoded = await decodedStream(body, encodings);
    if (decoded === undefined) return Buffer.alloc(0);
    source = decoded.stream;
    destroy = decoded.destroy;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of source) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    const room = cap - total;
    if (buf.length >= room) {
      chunks.push(buf.subarray(0, room));
      total = cap;
      destroy();
      break;
    }
    chunks.push(buf);
    total += buf.length;
  }
  return Buffer.concat(chunks, total);
}
