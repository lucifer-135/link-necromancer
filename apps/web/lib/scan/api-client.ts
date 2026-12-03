/**
 * Browser client for the three routes. Same-origin only; errors become
 * `ApiError` with the route's `{ code, message }`, the HTTP status (0 for a
 * network failure) and `Retry-After` in seconds when sent.
 */

import type { CheckEvent, CheckRequest, PlanResponse, RecallQuery, RecallResponse } from "../api-types";
import { readNdjson } from "./ndjson";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterS?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ScanApi {
  plan(repoUrl: string, signal: AbortSignal): Promise<PlanResponse>;
  check(body: CheckRequest, signal: AbortSignal): AsyncIterable<CheckEvent>;
  recall(query: RecallQuery, signal: AbortSignal): Promise<RecallResponse>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const EVENT_TYPES: ReadonlySet<string> = new Set(["finding", "fixes", "unchecked", "fix-timeout", "done"]);
const MAX_MESSAGE = 300;

function retryAfter(res: Response): number | undefined {
  const raw = res.headers.get("retry-after");
  if (raw === null) return undefined;
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 0) return Math.ceil(n);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

async function errorFrom(res: Response): Promise<ApiError> {
  let code = `http-${res.status}`;
  let message = `The server answered ${res.status}.`;
  try {
    const body: unknown = await res.json();
    if (typeof body === "object" && body !== null) {
      const b = body as { code?: unknown; message?: unknown };
      if (typeof b.code === "string") code = b.code.slice(0, 64);
      if (typeof b.message === "string") message = b.message.slice(0, MAX_MESSAGE);
    }
  } catch {
    // Not JSON: keep the status message.
  }
  return new ApiError(res.status, code, message, retryAfter(res));
}

function isAbort(err: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (err instanceof DOMException && err.name === "AbortError");
}

async function send(fetchFn: FetchLike, url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetchFn(url, { ...init, signal, credentials: "same-origin", cache: "no-store" });
  } catch (err) {
    if (isAbort(err, signal)) throw err;
    throw new ApiError(0, "network", "The request did not reach the server.");
  }
  if (!res.ok) throw await errorFrom(res);
  return res;
}

async function json<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(res.status, "bad-response", "The server sent a response that could not be read.");
  }
}

function isCheckEvent(v: unknown): v is CheckEvent {
  return typeof v === "object" && v !== null && EVENT_TYPES.has(String((v as { type?: unknown }).type));
}

export function createApiClient(fetchFn: FetchLike = (url, init) => fetch(url, init), base = ""): ScanApi {
  return {
    async plan(repoUrl, signal) {
      const res = await send(
        fetchFn,
        `${base}/api/plan`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ repoUrl }) },
        signal,
      );
      return json<PlanResponse>(res);
    },

    async *check(body, signal) {
      const res = await send(
        fetchFn,
        `${base}/api/check`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
        signal,
      );
      if (!res.body) throw new ApiError(res.status, "bad-response", "The server sent no results.");
      try {
        for await (const value of readNdjson(res.body)) {
          if (!isCheckEvent(value)) throw new ApiError(res.status, "bad-response", "The server sent an event that could not be read.");
          yield value;
        }
      } catch (err) {
        if (err instanceof ApiError || isAbort(err, signal)) throw err;
        throw new ApiError(0, "network", "The results stream broke off.");
      }
    },

    async recall(query, signal) {
      const params = new URLSearchParams({
        url: query.url,
        date: query.date,
        key: query.key,
        scan: query.scan,
        tag: query.tag,
        want: query.want,
      });
      const res = await send(fetchFn, `${base}/api/seance?${params.toString()}`, { method: "GET" }, signal);
      return json<RecallResponse>(res);
    },
  };
}
