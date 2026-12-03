/** MockAgent helpers for tests that drive the real GitHubApi wrapper offline. */

import { MockAgent, fetch as undiciFetch, type Dispatcher } from "undici";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

/**
 * Adapts undici's fetch, bound to the MockAgent, to the global fetch type. The
 * two Response types differ between undici versions, so the response is copied.
 */
export function fetchVia(dispatcher: Dispatcher): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const r = await undiciFetch(url, {
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: typeof init?.body === "string" ? init.body : undefined,
      dispatcher,
    });
    const empty = r.status === 204 || r.status === 304;
    return new Response(empty ? null : await r.arrayBuffer(), {
      status: r.status,
      statusText: r.statusText,
      headers: Object.fromEntries(r.headers),
    });
  };
}

export interface Seen {
  method: string;
  path: string;
  body: unknown;
  auth: string | undefined;
}

export interface MockGitHub {
  agent: MockAgent;
  fetch: typeof fetch;
  seen: Seen[];
  /** Intercepts one request (decoded path, query ignored) and records it. */
  on(method: string, path: string, status: number, data: unknown): void;
  /** Like `on`, but the interceptor stays for any number of calls. */
  always(method: string, path: string, status: number, data: unknown): void;
}

export function mockGitHub(origin = "https://api.github.com"): MockGitHub {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const seen: Seen[] = [];
  const intercept = (method: string, path: string, status: number, data: unknown) =>
    agent
      .get(origin)
      .intercept({ method, path: (p) => decodeURIComponent(p.split("?")[0]!) === path })
      .reply((req) => {
        const raw = typeof req.body === "string" ? req.body : "";
        const h = req.headers as Record<string, string | undefined>;
        seen.push({ method, path: decodeURIComponent(req.path), body: raw === "" ? undefined : JSON.parse(raw), auth: h.authorization });
        return { statusCode: status, data: JSON.stringify(data), responseOptions: { headers: JSON_HEADERS } };
      });
  return {
    agent,
    fetch: fetchVia(agent),
    seen,
    on: (method, path, status, data) => void intercept(method, path, status, data),
    always: (method, path, status, data) => void intercept(method, path, status, data).persist(),
  };
}
