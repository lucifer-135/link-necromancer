/**
 * Re-exports all mock port factories.
 * Import from this module in tests.
 */

export { makeMockHttpClient } from "./http.js";
export type { MockHttpEntry } from "./http.js";
export { makeMockHttpRouter } from "./http-router.js";
export type { MockHttpRouter, MockHttpRouterOptions } from "./http-router.js";

export { makeMockDnsResolver } from "./dns.js";

export { makeMockRdapClient } from "./rdap.js";

export { makeMockWaybackClient } from "./wayback.js";
export type { MockWaybackOptions } from "./wayback.js";

export { makeMockGitHubClient } from "./github.js";
export type { MockGitHubOptions } from "./github.js";

export { makeMockBlameProvider } from "./blame.js";

// Re-export RateLimitedError so tests only need one import path.
export { RateLimitedError } from "../wayback.js";
