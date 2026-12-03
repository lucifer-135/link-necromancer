/**
 * Request guard run first by every API route: server config (503
 * `misconfigured`), method (405), JSON content type for POST (415), `Origin`
 * equal to the app origin when present (403; without `appOrigin`, an Origin
 * whose host equals the `Host` header also counts), body size (400), then the
 * rate limiter (429).
 */

import type { RateLimiter } from "../rate-limit";
import type { ServerConfig } from "../server-config";
import { errorResponse } from "./errors";

export type GuardMethod = "GET" | "POST";

export interface GuardOptions {
  methods: readonly GuardMethod[];
  /** Maximum POST body size in bytes. */
  maxBodyBytes?: number;
  serverConfig: ServerConfig;
  limiter?: RateLimiter;
  /** Defaults to the origin of the request URL. */
  appOrigin?: string;
}

export type GuardResult =
  | { ok: true; ip: string; body: unknown; config: Extract<ServerConfig, { ok: true }> }
  | { ok: false; response: Response };

const DEFAULT_MAX_BODY = 32 * 1024;
const MAX_IP_CHARS = 64;

/** `x-real-ip` (set by Vercel), else the first `x-forwarded-for` entry, else the shared key `unknown`. */
export function clientIp(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  const forwarded = headers.get("x-forwarded-for")?.split(",", 1)[0]?.trim();
  const ip = real || forwarded || "unknown";
  return ip.slice(0, MAX_IP_CHARS);
}

function isJson(contentType: string | null): boolean {
  if (contentType === null) return false;
  return contentType.split(";", 1)[0].trim().toLowerCase() === "application/json";
}

/** Reads at most `max` bytes; returns undefined when the body is larger. */
async function readCapped(req: Request, max: number): Promise<string | undefined> {
  const declared = req.headers.get("content-length");
  if (declared !== null && /^\d{1,15}$/.test(declared.trim()) && Number(declared.trim()) > max)
    return undefined;
  if (req.body === null) return "";
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * True when the host (name and port) of an http(s) `Origin` equals the
 * `Host` header, compared in lower case. Next.js builds `req.url` from the
 * name the server was started with, so this is what recognises the app's own
 * page opened by IP address or behind a proxy. A missing or malformed value
 * on either side never matches; `Origin: null` fails to parse.
 */
function originMatchesHost(origin: string, hostHeader: string | null): boolean {
  if (hostHeader === null) return false;
  const host = hostHeader.trim().toLowerCase();
  const wanted = origin.trim().toLowerCase();
  if (host === "" || wanted === "") return false;
  try {
    const o = new URL(wanted);
    if (o.protocol !== "http:" && o.protocol !== "https:") return false;
    if (o.origin !== wanted) return false;
    const h = new URL(`${o.protocol}//${host}`);
    if (h.host !== host || h.pathname !== "/" || h.username !== "" || h.password !== "")
      return false;
    return o.host === h.host;
  } catch {
    return false;
  }
}

export async function guardRequest(req: Request, options: GuardOptions): Promise<GuardResult> {
  const fail = (response: Response): GuardResult => ({ ok: false, response });
  const config = options.serverConfig;
  if (!config.ok) return fail(errorResponse(503, "misconfigured", config.message));

  const method = req.method.toUpperCase();
  if (!options.methods.some((m) => m === method)) {
    return fail(
      errorResponse(405, "method-not-allowed", "This route does not accept that method.", {
        allow: options.methods.join(", "),
      }),
    );
  }
  const isPost = method === "POST";
  if (isPost && !isJson(req.headers.get("content-type"))) {
    return fail(
      errorResponse(415, "unsupported-media-type", "Send the request body as application/json."),
    );
  }

  const origin = req.headers.get("origin");
  if (origin !== null) {
    let appOrigin = options.appOrigin;
    if (appOrigin === undefined) {
      try {
        appOrigin = new URL(req.url).origin;
      } catch {
        appOrigin = undefined;
      }
    }
    const own =
      origin === appOrigin ||
      (options.appOrigin === undefined && originMatchesHost(origin, req.headers.get("host")));
    if (!own) {
      return fail(
        errorResponse(403, "forbidden-origin", "Requests from other sites are not accepted."),
      );
    }
  }

  let body: unknown = undefined;
  if (isPost) {
    const max = options.maxBodyBytes ?? DEFAULT_MAX_BODY;
    const text = await readCapped(req, max);
    if (text === undefined) {
      return fail(errorResponse(400, "body-too-large", `The request body is over ${max} bytes.`));
    }
    try {
      body = JSON.parse(text);
    } catch {
      return fail(errorResponse(400, "invalid-json", "The request body is not valid JSON."));
    }
  }

  const ip = clientIp(req.headers);
  if (options.limiter) {
    const decision = options.limiter.check(ip);
    if (!decision.ok) {
      return fail(
        errorResponse(
          429,
          "rate-limited",
          "Too many requests from this address. Try again later.",
          {
            "retry-after": String(decision.retryAfterS),
          },
        ),
      );
    }
  }

  return { ok: true, ip, body, config };
}
