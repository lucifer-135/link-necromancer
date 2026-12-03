# Core fixtures

Offline inputs for `packages/core/tests/integration/`. No test that reads them touches the network: HTTP is replayed through core's production `HttpClient` on an undici `MockAgent` with real connections disabled, and DNS, RDAP, Wayback, GitHub and blame are mock ports fed from the same file. A request with no recorded answer fails the test.

## `scenarios/`

One JSON file per scenario, named after it. Each file holds:

- `name`, `description`, and `note` where a choice of name needs explaining;
- `url`, the link under test, and `linkedAt` when blame should report a date;
- the recorded answers: `http` (a URL ending in `/*` answers every other path on that origin, as soft-404 probes, `robots.txt` and sitemaps need), `dns`, `ns`, `rdap`, `wayback` (`captures` plus raw `bodies` by timestamp) and `github` (`owners`);
- `expect`: verdict, reason code, confidence, `unverified`, a subset of the evidence, drift bounds, the number of requests for the URL, and for resurrection scenarios the first fix.

## Names

Hosts use the `.alt` top-level domain (RFC 9476). It is reserved and never delegated in DNS, so no one can register these names, and the classifier does not skip them the way it skips `example.*`, `.test` and `.invalid`.

The `vampire-domain-available` and `vampire-namespace-available` cases exist only here, with mocked ports. Nothing this repository publishes may point at a domain or a GitHub account name that anyone could register: a reader could register it and serve code to everyone who copies the link. The namespace case names `octocat`, an account GitHub itself holds, and the mocked GitHub port pretends it is missing.

## `fixture-link-set.json`

The fixture link set: one entry per scenario with the verdict a person expects. Its test checks every entry and keeps the false dead rate under the 2 % target. It is offline and synthetic, and it is not the labelled list of real links confirmed by hand, which lives in `tools/accuracy`.
