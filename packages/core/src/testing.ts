/**
 * @link-necromancer/core/testing: offline mock ports for the tests of every
 * surface. Not for production use.
 */

export {
  makeMockHttpClient,
  makeMockDnsResolver,
  makeMockRdapClient,
  makeMockWaybackClient,
  makeMockGitHubClient,
  makeMockBlameProvider,
  RateLimitedError,
  type MockHttpEntry,
  type MockWaybackOptions,
  type MockGitHubOptions,
} from "./ports/mocks/index.js";
export { resetWaybackSlotForTesting } from "./scheduler/index.js";
