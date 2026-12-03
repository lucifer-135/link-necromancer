/**
 * The `fetch` given to Octokit and core `createGitHubClient`. It refuses any
 * URL outside `https://api.github.com/`, stops each request after 20 s, and
 * records the rate-limit budget GitHub reports per resource so the plan route
 * can answer `503 github-budget` before the token runs dry.
 */

export const GITHUB_API_PREFIX = "https://api.github.com/";
const GITHUB_API_HOST = "api.github.com";
export const API_TIMEOUT_MS = 20_000;
/** REST requests or GraphQL points kept back; equals `LIMITS.githubReserve` in lib/config.ts. */
export const GITHUB_RESERVE = 500;

export type GitHubResource = "core" | "graphql";

export interface ResourceBudget {
  remaining: number;
  /** Epoch seconds when the window resets (`x-ratelimit-reset`). */
  reset: number;
  /** Epoch milliseconds when this was recorded. */
  updatedAt: number;
}

export interface ApiBudget {
  record(resource: GitHubResource, remaining: number, reset: number): void;
  get(resource: GitHubResource): ResourceBudget | undefined;
  /** True when any known resource has fewer than the reserve left. */
  isBelowReserve(): boolean;
  /** Seconds until every resource under the reserve resets; at least 1. */
  retryAfterS(): number;
  /** True when a resource was never seen or was recorded more than `maxAgeMs` ago. */
  isStale(maxAgeMs: number): boolean;
}

export interface ApiBudgetOptions {
  reserve?: number;
  now?: () => number;
}

const RESOURCES: readonly GitHubResource[] = ["core", "graphql"];

export function createApiBudget(options: ApiBudgetOptions = {}): ApiBudget {
  const reserve = options.reserve ?? GITHUB_RESERVE;
  const now = options.now ?? Date.now;
  const seen = new Map<GitHubResource, ResourceBudget>();
  const under = () => [...seen.values()].filter((b) => b.remaining < reserve);

  return {
    record(resource, remaining, reset) {
      seen.set(resource, { remaining, reset, updatedAt: now() });
    },
    get(resource) {
      const b = seen.get(resource);
      return b === undefined ? undefined : { ...b };
    },
    isBelowReserve() {
      return under().length > 0;
    },
    retryAfterS() {
      const nowS = now() / 1000;
      const waits = under().map((b) => Math.ceil(b.reset - nowS));
      return Math.max(1, ...waits);
    },
    isStale(maxAgeMs) {
      const t = now();
      return RESOURCES.some((r) => {
        const b = seen.get(r);
        return b === undefined || t - b.updatedAt > maxAgeMs;
      });
    },
  };
}

/** Thrown before any connection when a URL is not on api.github.com. */
export class ApiFetchRefusedError extends Error {
  constructor() {
    super("Refused a GitHub API request to a host other than https://api.github.com.");
    this.name = "ApiFetchRefusedError";
  }
}

export type ApiFetch = typeof globalThis.fetch & { readonly budget: ApiBudget };

export interface ApiFetchOptions {
  fetch?: typeof globalThis.fetch;
  budget?: ApiBudget;
  timeoutMs?: number;
  reserve?: number;
  now?: () => number;
}

function urlOf(input: Parameters<typeof globalThis.fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function isApiUrl(raw: string): boolean {
  if (!raw.startsWith(GITHUB_API_PREFIX)) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.hostname === GITHUB_API_HOST &&
    parsed.port === "" &&
    parsed.username === "" &&
    parsed.password === ""
  );
}

// Decimal digits only: a single character class, linear time.
const DIGITS = /^\d{1,15}$/;

function resourceOf(headers: Headers, url: string): GitHubResource | undefined {
  const named = headers.get("x-ratelimit-resource");
  if (named !== null) return named === "core" || named === "graphql" ? named : undefined;
  return new URL(url).pathname === "/graphql" ? "graphql" : "core";
}

function recordBudget(budget: ApiBudget, response: Response, url: string): void {
  const remaining = response.headers.get("x-ratelimit-remaining");
  const reset = response.headers.get("x-ratelimit-reset");
  if (remaining === null || reset === null || !DIGITS.test(remaining) || !DIGITS.test(reset)) return;
  const resource = resourceOf(response.headers, url);
  if (resource === undefined) return;
  budget.record(resource, Number(remaining), Number(reset));
}

export function createApiFetch(options: ApiFetchOptions = {}): ApiFetch {
  const inner = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? API_TIMEOUT_MS;
  const budget = options.budget ?? createApiBudget({ reserve: options.reserve, now: options.now });

  const apiFetch = async (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ): Promise<Response> => {
    const url = urlOf(input);
    if (!isApiUrl(url)) throw new ApiFetchRefusedError();

    // A plain timer rather than AbortSignal.timeout, so it is cleared as soon
    // as the response arrives and tests can drive it with fake timers.
    const timer = new AbortController();
    const handle = setTimeout(() => {
      timer.abort(new Error(`GitHub API request timed out after ${timeoutMs / 1000} s.`));
    }, timeoutMs);
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const signal = callerSignal ? AbortSignal.any([callerSignal, timer.signal]) : timer.signal;
    try {
      const response = await inner(input, { ...init, signal });
      recordBudget(budget, response, url);
      return response;
    } catch (err) {
      if (timer.signal.aborted) throw timer.signal.reason;
      throw err;
    } finally {
      clearTimeout(handle);
    }
  };

  return Object.assign(apiFetch, { budget }) as ApiFetch;
}
