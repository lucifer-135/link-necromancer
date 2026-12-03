# Implementation Tasks: Core Engine (`packages/core`)

## Task List

- [x] 1. Scaffold the monorepo
  - Create `pnpm-workspace.yaml` listing all packages and apps
  - Create root `package.json` with `"packageManager": "pnpm@..."`, workspace scripts (`build`, `test`, `lint`, `typecheck`), and no runtime dependencies
  - Create `tsconfig.base.json` with `strict: true`, `module: NodeNext`, `moduleResolution: NodeNext`, `target: ES2022`, `declaration: true`, `sourceMap: true`
  - Create per-package `tsconfig.json` files extending the base with `composite: true` and project references; `packages/core` is an ESM package (`"type": "module"`)
  - Create root `vitest.config.ts` and per-package vitest configs; all tests run in Node environment
  - Add ESLint config (flat config, TypeScript rules) and Prettier config at repo root
  - Create `.github/workflows/ci.yml` running `pnpm typecheck`, `pnpm lint`, and `pnpm test` on every push and pull request (Node 24, pnpm via corepack)
  - Add `LICENSE` (Apache-2.0), `README.md` stub, `.gitattributes` with `* text=auto eol=lf`, and `.gitignore` excluding `node_modules/`, `dist/`, `.necromancer/cache/` (never `.kiro/`)
  - Add a smoke test in `packages/core` that imports the (empty) package index and asserts it is an object; CI must pass green
  - Requirements: 14.1 (injectable interfaces), 12.1 (concurrency targets imply a working build)

- [x] 2. Verdict and reason-code types (`src/verdicts.ts`)
  - Define the `Verdict` union type with exactly six values: `vampire`, `ghost`, `zombie`, `wanderer`, `alive`, `unknown`
  - Define the `ReasonCode` union type with all 20 valid codes grouped by verdict (see R1.3–R1.8)
  - Export `VERDICT_SARIF_LEVEL: Record<Verdict, SarifLevel>` mapping each verdict to its SARIF severity
  - Export `VERDICT_PRECEDENCE` ordered array and a `compareVerdicts` helper used by `shouldFail`
  - Define `SarifLevel` as `'error' | 'warning' | 'note' | 'none'`
  - Write unit tests asserting every verdict maps to the correct SARIF level, that all 20 reason codes are present and assigned to the correct verdict, and that precedence order is `vampire > ghost > zombie > wanderer > alive > unknown`
  - Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9

- [x] 3. Data model types and configuration shape (`src/types.ts`, `src/config.ts`)
  - Define all shared data model interfaces: `PatchRange`, `OccurrenceKind`, `Occurrence`, `Evidence`, `SeanceEvidence`, `VerdictCandidate`, `Finding`, `FixSource`, `FixCandidate`, `ScanResult`, `SeanceResult`, `PatchSummary`
  - Define `NecroConfig`, `SeanceConfig`, `FixConfig`, `ReportFormat`; include all defaults documented in the design (`failOnMinConfidence: 0.8`, `seance.driftThreshold: 0.6`, `seance.maxLinks: 100`, `fix.minConfidence: 0.9`, `fix.style: 'replace'`, `concurrency.global: 16`, `concurrency.perHost: 2`, `timeoutMs: 10000`, `failOn: 'vampire'`)
  - Define `NecroError` class with `code` field typed as `'INVALID_CONFIG' | 'UNSUPPORTED_FORMAT' | 'PATCH_CONFLICT'`
  - Write unit tests that verify default field values and that `NecroError` extends `Error` with the correct name
  - Requirements: 1.9, 1.10, 11.3, 11.4, 12.11, 13.7

- [x] 4. Port interfaces and in-memory mock implementations (`src/ports/`)
  - Define all six port interfaces: `HttpClient` (with `HttpRequestOptions` including `approvedIps: string[]`, `HttpResponse`), `DnsResolver` (with `DnsResult` tagged union), `RdapClient` (with `RdapResult` tagged union), `WaybackClient` (with `CdxQueryOptions`, `CdxCapture`, `CaptureResponse`, `RateLimitedError`), `GitHubClient` (`BlameRange`, `TreeEntry`), `BlameProvider`
  - Export the `Ports` bundle interface from `src/ports/index.ts`
  - Implement mock factories for each port that return configurable canned responses, stored under `src/ports/mocks/`; mocks must assert `approvedIps` is provided and non-empty on HTTP calls
  - Write unit tests that all mock factories satisfy their respective interfaces at compile time and that the HTTP mock rejects calls without `approvedIps`
  - Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6

- [x] 5. URL normalizer (`src/normalize/`)
  - Implement `normalizeUrl(raw: string): string` lowercasing scheme and host, stripping default ports (80/http, 443/https), percent-encoding per RFC 3986, decoding over-encoded sequences, converting IDN hostnames to ACE via punycode, stripping the fragment before returning the canonical form
  - Implement `extractFragment(raw: string): string | undefined` returning the fragment identifier (without `#`)
  - Add a BOM-aware byte-offset helper in `src/normalize/idn.ts` that converts UTF-16 character indices to byte offsets for use by extractors
  - **Property-based tests (fast-check)**: for all valid URL strings, `normalizeUrl(normalizeUrl(u)) === normalizeUrl(u)` (idempotence, R3.8); for all pairs of URLs representing the same resource, normalization produces identical canonical forms (R3.9)
  - Additional unit tests: default-port stripping, IDN round-trip, fragment stripping, scheme+host lowercasing
  - Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9

- [x] 6. SSRF guard and `guardedFetch` (`src/check/ssrf.ts`)
  - Implement `checkIp(ip: string): boolean` using `node:net` `BlockList` covering all blocked ranges: private (10/8, 172.16/12, 192.168/16), loopback (127/8, ::1), link-local (169.254/16, fe80::/10), CGNAT (100.64/10), multicast (224/4, ff00::/8), cloud metadata (169.254.169.254), this-network (0/8), unspecified (::), unique-local (fc00::/7), and all IPv4-mapped IPv6 equivalents
  - Implement `guardedFetch` as the single entry point for all outbound HTTP in `packages/core`; it resolves DNS, filters IPs through `checkIp`, acquires a Scheduler permit, calls `ports.http.fetch` with `approvedIps`, and follows up to 10 redirects re-running the SSRF guard on each hop's `Location` URL; re-runs guard on 169.254.169.254 at every hop
  - Implement scheme check (reject non-http/https before DNS), reserved-name check (reject `localhost`, `example.*`, `*.test`, `*.invalid`, `*.localhost`)
  - Implement IP-literal shortcut: when hostname is an IP literal, run `checkIp` directly without DNS
  - Populate the shared `hostname → approvedIps` map before each hop so the `HttpClient` lookup callback never re-resolves
  - **Property-based tests (fast-check)**: for all IPs from all blocked ranges (including hex IPv4-mapped forms such as `::ffff:7f00:1`), `checkIp(ip) === false`; for a representative sample of public routable IPs, `checkIp(ip) === true` (R14.10)
  - Unit tests: each blocked range rejected; redirect to 169.254.169.254 rejected mid-hop; IP literals checked without DNS; scheme rejection; reserved-name rejection
  - Requirements: 4.1–4.17, 5.1, 5.5, 5.20, 14.8

- [x] 7. Scheduler and concurrency primitives (`src/scheduler/`)
  - Implement `Semaphore` class in `src/scheduler/semaphore.ts` with `acquire(): Promise<void>` and `release(): void` using a Promise queue
  - Implement `WaybackSlot` in `src/scheduler/wayback-slot.ts` as a module-level singleton: 1-permit semaphore, tracks `lastRequestAt`, enforces 2 s minimum gap before yielding to `fn`, and applies exponential backoff (starting 2 s, doubling, capped 30 s) on `RateLimitedError`
  - Implement `Scheduler` class with configurable global semaphore (default 16) and per-host semaphore map (default 2 per eTLD+1); `run(host, fn)` wraps a single network attempt; backoff sleeps for retries happen outside the permit
  - Export the process-wide `waybackSlot` singleton from the scheduler module
  - Unit tests: global concurrency limit enforced; per-host limit enforced independently; `WaybackSlot` enforces 2 s gap between consecutive calls; exponential backoff fires on `RateLimitedError`; singleton is shared across two `Scheduler` instances
  - Requirements: 12.1, 12.2, 12.3, 12.12, 8.12

- [ ] 8. Cache implementations (`src/cache/`)
  - Define `Cache` interface with `get<T>`, `set<T>`, and `has` methods
  - Implement `InMemoryCache` with TTL-based expiry, scoped to one scan run
  - Implement `DiskCache` backed by `.necromancer/cache/`; filenames are `sha256(key).json`; entries store `{ value, expiresAt }`; `Date` objects in cached values are serialised as ISO 8601 strings and revived on read by the cache layer; RDAP and DNS `error` results are never cached; writes are atomic (`.tmp` then `fs.rename`; on Windows retry up to 3 times on `EBUSY`/`EPERM`)
  - Apply correct TTLs: HTTP check results 24 h, CDX/RDAP/DNS-NS results 7 days; CDX cache key includes serialised query options (`cdx:<url>?<options>`)
  - Unit tests: TTL expiry; `DiskCache` atomic write; `Date` revival; error results not cached; CDX key variation by options
  - Requirements: 12.4, 12.5, 12.6, 12.9, 12.10

- [ ] 8b. Production port implementations (`src/ports/http-impl.ts`, `src/ports/dns-impl.ts`, `src/ports/rdap-impl.ts`, `src/ports/wayback-impl.ts`, `src/ports/github-impl.ts`)
  - **`http-impl.ts`**: Build an `undici` `Agent` once per process with a `connect` option whose `lookup` callback reads from a shared `Map<hostname, string[]>` (hostname → approvedIps) that `guardedFetch` populates before each hop; the callback throws if the hostname is absent (SSRF guard never bypassed); set `autoSelectFamily: true` so both IPv4 and IPv6 work; keep the original `scheme + host + port` as the connection origin so `Host`, SNI, and certificate validation stay correct; expose a `setApprovedIps(hostname, ips)` function that callers (i.e. `guardedFetch`) call before each hop; tests inject a `MockAgent` as the `undici` dispatcher instead of the real `Agent`
  - **`dns-impl.ts`**: Implement `DnsResolver` using `dns.promises.Resolver` (c-ares, not `dns.lookup`) so that `NXDOMAIN` and `NODATA` are distinguishable on all platforms including Windows; resolve A and AAAA records for `resolve(hostname)`, returning the union into one `addresses` array; resolve NS records for `resolveNs(domain)`; map `ENOTFOUND` to `nxdomain`, empty record set to `nodata`, all other errors to `error`
  - **`rdap-impl.ts`**: Route all RDAP lookups through `guardedFetch` (inheriting SSRF protection); look up the RDAP bootstrap registry (IANA JSON) to find the correct RDAP server for the eTLD+1; send `GET <rdapServer>/domain/<eTLD+1>` with a 10 s timeout; map authoritative HTTP 404 → `notFound`; map a successful response with `events[action=registration].eventDate` → `registered` with parsed `registrationDate`; map missing IANA entry for the TLD → `unsupportedTld`; map 429 / 5xx / timeout → `error`
  - **`wayback-impl.ts`**: Implement `WaybackClient`; route all requests through `guardedFetch` and the process-wide `waybackSlot` singleton (1 concurrent, ≥ 2 s gap, exponential backoff on 429); `cdxQuery` builds the CDX Server API URL (`http://web.archive.org/cdx/search/cdx`) with the correct query parameters from `CdxQueryOptions` and parses the JSON rows into `CdxCapture[]`; `fetchCapture` fetches `https://web.archive.org/web/<timestamp>id_/<url>` with `redirect: 'manual'` and returns `CaptureResponse`; throw `RateLimitedError` when the CDX or capture endpoint returns 429
  - **`github-impl.ts`**: Implement `GitHubClient` using `@octokit/rest` (REST) and `@octokit/graphql` (GraphQL); `graphqlBlame` uses the GraphQL blame query to return `BlameRange[]`; `repoTree` uses `GET /repos/{owner}/{repo}/git/trees/{ref}?recursive=1` to return `TreeEntry[]`; `resolveRename` follows the REST redirect from `GET /repos/{owner}/{repo}` and returns the new `{owner, repo}` from the response URL; all three accept an optional `GITHUB_TOKEN` passed at construction time
  - Requirements: 5.20 (approved-IPs connection callback), 4.1 (SSRF guard on all outbound), 4.16 (approved IPs never re-resolved), 7.1–7.3 (RDAP lookup), 8.2–8.3 (CDX query and raw capture), 8.12 (Wayback politeness), 12.1 (concurrency via scheduler)

- [ ] 9. URL extractor (`src/extract/`)
  - Implement `extractUrls(content: Buffer, filePath: string, blame: BlameProvider, config: NecroConfig): Promise<Occurrence[]>` dispatching to file-type handlers based on file extension
  - `markdown.ts`: parse with `unified` + `remark-gfm`; extract inline links, reference definitions, images, autolinks, and bare URLs; compute `byteRange` and `nodeRange` using the BOM-aware byte-offset helper from the normalizer
  - `html.ts`: parse with `rehype` + `parse5`; extract `href`/`src` on `<a>`, `<img>`, `<link>`, `<script>`, `<source>`; derive byte positions from `parse5` `sourceCodeLocationInfo`; record `openTagEnd` for `<a>` elements
  - `package-json.ts`: extract `homepage`, `repository.url`, `bugs.url`, and all `funding` URLs (string, `{url}` object, or array)
  - `bare-url.ts`: regex fallback for all other text files; mark these occurrences `bare-url` kind (not auto-fixable, R2.4)
  - Apply `ignoreUrls` patterns before returning; record skipped URLs as `unknown/skipped`; record non-http/https schemes as `unknown/skipped` without network check
  - Call `blame.getLinkedAt(file, line)` for each occurrence to populate `linkedAt`
  - Unit tests: each file type returns correct `byteRange`, `nodeRange`, `kind`, `rawUrl`, `linkText`; `ignoreUrls` suppresses output; non-http schemes produce `unknown/skipped`; Buffer input preserves byte offsets for files with BOM and multi-byte characters
  - Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 14.11

- [ ] 10. HTTP checking, status dispatch, and retry logic (`src/check/http-check.ts`)
  - Implement the main HTTP GET step: set `User-Agent`, 10 s timeout via `AbortSignal`, buffer body up to 2 MB, track full redirect chain via `guardedFetch`
  - Implement retry logic: on 403, 429, 999, 5xx, or timeout retry up to 2 times with exponential backoff; honour `Retry-After` capped at 30 s; backoff sleeps outside any Scheduler permit
  - Implement redirect chain classification: `wanderer/permanent-redirect` (all 301/308, same eTLD+1, final 200), `wanderer/https-upgrade` (http→https same host, final 200), `zombie/redirect-to-root` (any code, final path `/`, original path deeper), cross-domain redirect (run parked check, produce `vampire/hostile-redirect` or `wanderer` candidate), 302/307 chains never produce `wanderer`, mixed chains judged by final status only, chain ending in 404/410 produces `ghost`
  - Dispatch non-redirect final status: 404→`ghost/http-404`, 410→`ghost/http-410`, TCP refused→`ghost/connection-refused`, 403/429/999/5xx/timeout/TLS error→`unknown` with correct reason codes; unlisted non-200 status→`unknown/skipped`
  - Unit tests: each status code produces the expected verdict; retry fires on 429 with correct backoff; redirect chain correctly classified for each scenario (all-301, mixed, 302-only, cross-domain, root-redirect, chain-ending-in-404)
  - **Property-based test (fast-check)**: injecting any of {403, 429, 999, 500–599, timeout} always produces `unknown` and never `ghost` or `vampire` (R14.7)
  - Requirements: 5.1–5.20, 14.7

- [ ] 11. Soft-404, parked, and fragment checks (`src/check/soft-404.ts`, `src/check/parked.ts`, `src/check/fragment.ts`, `src/seance/shingle.ts`)
  - `shingle.ts`: implement `shingleJaccard(a: string, b: string, k?: number): number` with 5-word shingles and `J(empty, empty) = 1`; tokenise to lowercase words; **property-based tests (fast-check)**: symmetry (`J(a,b) === J(b,a)`), range (`0 ≤ J ≤ 1`), identity (`J(x,x) === 1`, including empty string) (R6.4, R14.10)
  - `soft-404.ts`: append a random 20-character alphanumeric segment to scheme+host, fetch via `guardedFetch`, extract main text from both pages, compute `shingleJaccard`; if probe returns 200 and similarity ≥ 0.9 flag as `zombie/soft-404` confidence 0.85
  - `parked.ts`: call `dns.resolveNs(etld1)`, compare against known parking nameserver list (Sedo, Bodis, ParkingCrew, Above, Afternic, Dan); scan buffered body for parking signatures ("this domain is for sale"); if either matches flag as `vampire/parked` confidence 0.9
  - `fragment.ts`: per-occurrence DOM check using the shared page buffer; accept `id="<fragment>"`, `name="<fragment>"`, `id="user-content-<fragment>"`, and GitHub heading-slug equivalents; if no match flag as `zombie/fragment-missing` confidence 0.95; each distinct fragment value produces its own Finding
  - Unit tests: soft-404 fires only when probe returns 200 AND similarity ≥ 0.9; parked fires on matching NS or body signature; fragment check accepts all three GitHub id forms; fragment check produces separate Findings per distinct fragment
  - Requirements: 6.1, 6.2, 6.3, 6.4, 7.7

- [ ] 12. DNS/RDAP branch and re-registration check (`src/check/dns-rdap.ts`, `src/check/re-registration.ts`)
  - `dns-rdap.ts`: on NXDOMAIN, call `RdapClient.lookup(etld1)`; `notFound` → `vampire/domain-available` confidence 0.95; `registered` → `ghost/dns-nxdomain` confidence 0.95; `unsupportedTld` or `error` → `unknown/skipped`; on DNS `error` or `nodata` → `unknown/skipped` (stop, do not proceed to RDAP)
  - `re-registration.ts`: runs only when `linkedAt` is known and RDAP returns `registered` with non-null `registrationDate`; compare `registrationDate` against `linkedAt`; when registration is after linkedAt, record a `reRegistrationSignal` on the finding for Phase C resolution; do not resolve to final verdict here (resolution happens in `applySeance` / Phase C)
  - Implement Phase C resolution table: re-registration + drift ≥ 0.8 → `vampire/domain-reregistered` confidence 0.9 (verified); re-registration + drift < 0.8 + no parked → remove vampire candidate (URL may still be `zombie/content-drift`); re-registration + séance not run + no parked → `vampire/domain-reregistered` confidence 0.6 `unverified: true`; parked check always wins over `domain-reregistered` by reason-code precedence
  - Implement `applySeance(finding, seanceResult, config)`: re-runs Step 10 (precedence resolution) over `Finding.candidates` after updating drift from seance evidence; exports from public API
  - Unit tests: each DNS/RDAP branch produces the correct verdict; re-registration with and without séance produces correct confidence and `unverified` flag; `applySeance` correctly upgrades/downgrades verdict after drift is known; `registrationDate: null` skips the check
  - Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 9.1–9.7, 1.9, 14.13

- [ ] 13. Séance: CDX query, raw capture fetch, and drift computation (`src/seance/`)
  - `cdx.ts`: implement CDX query helpers building the CDX Server API URL with correct query parameters (`statusFilter`, `nearDate`, `windowDays`, `before`, `after`, `sort`, `limit`); parse response rows into `CdxCapture[]`
  - `readability.ts`: extract main text from an HTML string using `linkedom` + `@mozilla/readability`; return plain text suitable for shingling
  - `index.ts`: implement `runSeance(url, linkedAt, ports, config, runtime)`: query CDX for 200 captures near `linkedAt` within 365 days; select closest capture; if none, return `{ ran: false }`; fetch raw capture via `id_` URL; extract text from live page (from buffered body) and archived capture; compute `shingleJaccard`; compute confidence `= 0.5 + 0.5 * drift * closeness`; store both texts and word diff (using `diff` package) in `SeanceEvidence`; flag `zombie/content-drift` if drift ≥ `driftThreshold` and no higher-precedence verdict applies; route all Wayback requests through Scheduler with `host = 'web.archive.org'`
  - Implement séance budget allocation at scan level (Phase B): sort eligible URLs by re-registration signal first, then oldest `linkedAt`; cap at `seance.maxLinks`; set `skippedSeanceCount` on `ScanResult`
  - Implement CDX `before` query option for vampire pre-takeover pin (R8.13)
  - Unit tests (all offline via mock ports): CDX no-capture → `ran: false`; drift below threshold → no content-drift finding; drift at threshold → `zombie/content-drift`; confidence formula verified at boundary values; Wayback 429 triggers backoff via `WaybackSlot`; budget cap correctly limits séance runs and sets `skippedSeanceCount`; `before` CDX option filters captures
  - Requirements: 8.1–8.13, 7.4, 7.5, 12.3

- [ ] 14. Full classifier pipeline with precedence resolution (`src/check/index.ts`)
  - Implement `classifyUrl(canonicalUrl, occurrences, ports, config, runtime)` orchestrating Steps 1–10 of the classification pipeline
  - Steps 1–2: scheme check and reserved-name check → `unknown/skipped`
  - Step 3: SSRF guard pre-connection; on DNS `error`/`nodata` → `unknown/skipped`; collect `approvedIps`
  - Step 4: DNS NXDOMAIN branch (delegate to `dns-rdap.ts`)
  - Step 5: HTTP GET via `guardedFetch` with retry policy
  - Step 6: status dispatch and redirect chain classification (delegate to `http-check.ts`)
  - Step 7: run soft-404, parked, and fragment checks concurrently; collect candidates
  - Step 8: re-registration check (delegate to `re-registration.ts`); carry forward `reRegistrationSignal`
  - Step 9: mark séance eligibility; actual séance runs in Phase C at scan level
  - Step 10: apply precedence resolution (`vampire` > `ghost` > `zombie` > `wanderer` > `alive` > `unknown`; vampire reason-code order: `domain-available` > `parked` > `hostile-redirect` > `domain-reregistered`); store all candidates in `Finding.candidates` before resolution
  - Return a complete `Finding` with `evidence`, `confidence`, `unverified`, and `candidates`
  - Integration tests (all offline): one test per verdict/reason-code combination using mock ports; deduplication — two occurrences normalising to the same canonical URL share one Finding; `lineFilter` restricts checked occurrences
  - Requirements: 1.9, 1.10, 5.1–5.20, 6.1–6.4, 7.1–7.8, 14.6, 14.7, 14.8, 14.15

- [ ] 15. Resurrection sources and fix ranking (`src/resurrect/`)
  - `live-redirect.ts`: attempt GET on original URL; if 301/308 to live destination on same registrable domain, propose `FixCandidate` confidence 0.98 `autoApply: true`
  - `archived-redirect.ts`: query CDX for 3xx captures newest-first; read `Location` from raw capture response via `fetchCapture`; verify target is live and not `vampire`; propose confidence 0.90 `autoApply: true`
  - `github-rename.ts`: call `GitHubClient.resolveRename`; if renamed URL is live propose confidence 0.90 `autoApply: true`
  - `github-move.ts`: call `GitHubClient.repoTree`; if same filename exists at a new path propose confidence 0.75 `autoApply: false`
  - `sitemap.ts`: discover sitemaps from `robots.txt` Sitemap entries and `/sitemap.xml`; crawl to index depth 2, at most 5000 URLs; slug-token match; fetch top 5 matching page titles; compare with archived snapshot title; propose confidence 0.60–0.85 `autoApply: false`
  - `snapshot-pin.ts`: propose Wayback nearest 200 capture for `ghost` with no live/archived redirect (confidence 0.90 `autoApply: true`); for `zombie/content-drift` only when `fix.pinDrift: true`; for `vampire` pin to last capture before domain changed hands if one exists, else propose unlink
  - `index.ts`: implement `resurrect(finding, ports, config)`: run pipeline in order (live-redirect → archived-redirect → github-rename → github-move → sitemap → snapshot-pin); first verified candidate wins; keep alternatives sorted by confidence descending, ties by pipeline source order; never propose a URL with `vampire` verdict (R10.11); for `wanderer` only try live-redirect source; vampire fixes listed first in returned array
  - Unit tests (offline): each source returns the correct candidate and confidence; pipeline stops at first verified winner and keeps others as alternatives; `vampire` target rejected; `pinDrift: false` suppresses snapshot-pin for `zombie/content-drift`; unlink proposed for vampire when no capture exists
  - Requirements: 10.1–10.13

- [ ] 16. Patcher (`src/patch/`)
  - `index.ts`: implement `applyFixes(findings, config, dryRun)`: for each finding's best eligible `FixCandidate`, validate confidence ≥ `fix.minConfidence`, validate target domain is not `vampire`, skip `bare-url` occurrences; replace bytes at `byteRange` with new URL bytes; verify bytes at `byteRange` equal `rawUrl` before patching (abort if mismatch); if bytes already equal new URL, skip (idempotence); shift subsequent ranges by length delta; collect patched files into `PatchSummary`
  - `robust-links.ts`: for HTML snapshot-pin fixes, inject `data-originalurl`, `data-versiondate`, `data-versionurl` attributes inside the opening tag at `openTagEnd`
  - Implement `fix.style` modes: `replace` replaces URL bytes only; `annotate` on Markdown appends ` ([archived](<snapshot>))` after `nodeRange.end`
  - Implement unlink: replace full `nodeRange` with link-text bytes; for HTML unlink, `nodeRange` covers the full `<a>...</a>` element
  - Preserve CRLF, UTF-8 BOM, and non-ASCII bytes outside the replaced range
  - **Property-based tests (fast-check)**: every byte outside `byteRange` is unchanged after patching (non-interference, R11.12); applying the same patch twice produces the same file (idempotence, R11.11); after patching, `extractUrls` finds the replacement URL at the expected position (re-extract, R11.13)
  - Unit tests: each `fix.style` mode; unlink for Markdown and HTML; robust-links attribute injection; CRLF and BOM preservation; confidence guard; vampire-domain guard; bare-url skip
  - Requirements: 11.1–11.13, 14.10

- [ ] 17. Report formatters (`src/report/`)
  - `json.ts`: serialise `Finding[]` to JSON including POSIX paths, all evidence fields, `fixes`, `occurrences`, `fragment`, `unverified`, `candidates`
  - `sarif.ts`: emit SARIF 2.1.0; one `result` per occurrence (not per finding); each with `physicalLocation` using POSIX path and line; all occurrences share `ruleId`; `relatedLocations` groups all occurrences; rule IDs follow `NECRO-<VERDICT>-<REASON-CODE>` upper-case pattern; `unverified` appears as a property bag entry on the result
  - `markdown.ts`: group by verdict; list vampire findings first; each entry shows POSIX path, URL, reason code, confidence; mark `unverified` findings clearly
  - `patch.ts`: emit unified diff; each entry replaces only original URL bytes with highest-confidence `FixCandidate` URL using `PatchRange`; include 3 context lines each side from `fileContents`; `unverified` markers appear in the diff preamble (before first `@@`), not inside a hunk; omit findings with no `FixCandidate`; require `fileContents: Map<string, Buffer>` and throw `NecroError('UNSUPPORTED_FORMAT')` when absent
  - Implement `shouldFail(findings, config): boolean`: return `true` when any finding has `confidence >= failOnMinConfidence` and verdict at or above `failOn` severity; return `false` when `failOn === 'none'`
  - Unit tests: JSON output round-trips through `JSON.parse`; SARIF validates rule-ID pattern; Markdown groups correctly and lists vampires first; patch formatter throws on absent `fileContents`; `unverified` appears in all four formats; `shouldFail` returns false for `failOn: 'none'` and correctly applies severity order
  - Requirements: 13.1–13.7, 1.2, 14.14

- [ ] 18. Public API and `scan()` orchestration (`src/index.ts`)
  - Implement `scan(files, config, ports, runtime?, lineFilter?)` orchestrating the three-phase scan: Phase A (run Steps 1–8 for all URLs via Scheduler concurrently), Phase B (séance budget allocation), Phase C (séance + final verdict resolution via `applySeance`); apply `lineFilter` to restrict occurrences; return `ScanResult` with `findings`, `skippedSeanceCount`, `durationMs`
  - Implement `extractUrls`, `checkUrl`, `checkUrls` (shared Scheduler+Cache across batch), `runSeance`, `applySeance`, `resurrect`, `applyFixes`, `formatReport`, `shouldFail` as top-level exports matching the public API signatures in the design
  - Re-export all shared types from `src/index.ts`
  - `checkUrls` constructs one `Scheduler` and one `Cache` and shares them across all targets in the batch
  - Validate config on entry (`NecroError('INVALID_CONFIG')` for invalid values such as `driftThreshold` outside [0,1] or negative concurrency)
  - Unit tests: `checkUrls` shares the same cache (second call returns cached result without network); `scan` respects `lineFilter`; `formatReport` with `format: 'patch'` and absent `fileContents` throws `NecroError`; config validation rejects invalid values
  - Requirements: 12.1, 12.2, 8.9, 8.10, 14.12, 14.13, 14.14, 14.15, 13.4, 13.7

- [ ] 19. Offline integration tests with fixtures (`fixtures/`, `packages/core/tests/integration/`)
  - Record representative HTTP, CDX, RDAP, and DNS fixture responses under `fixtures/` as JSON files (one file per scenario); name them by scenario (e.g. `ghost-404.json`, `vampire-domain-available.json`, `zombie-soft-404.json`, `wanderer-permanent-redirect.json`, `alive-ok.json`, `unknown-429.json`, `seance-high-drift.json`)
  - Write integration tests that load fixtures, construct `MockAgent` / mock port implementations, run `scan()` or `checkUrl()` end-to-end, and assert the expected verdict, reason code, confidence, and evidence fields for each scenario
  - Cover at minimum: one fixture per verdict (all 6), one per `unknown` reason code (7 codes), séance with high and low drift, re-registration verified and unverified, resurrection live-redirect and snapshot-pin, patch non-interference, `shouldFail` threshold
  - Confirm that with all five ports mocked, zero live network calls are made (use mock `http.fetch` that throws on unexpected calls)
  - Also add a fixture link set entry for each fixture scenario (`fixtures/core/fixture-link-set.json`) and check that its false dead rate stays under the 2 % target. The fixture link set is offline and synthetic; it is not the labelled list of real links confirmed by hand, which belongs to `tools/accuracy` (release spec)
  - `domain-available` and `namespace-available` cases exist only in these offline fixtures with mocked ports, on names nobody can register, and each says why in its `note`; no published file may point at a domain or GitHub account name that anyone could register
  - Requirements: 14.6, 14.7, 14.8, 14.9, 14.10

- [ ] 20. `haunted-docs` demo and smoke-test harness (`examples/haunted-docs/`)
  - Create demo Markdown/HTML/`package.json` files planting one ordinary link per verdict: a ghost (404), a vampire (a parked domain that someone owns, used as a plain link and never in a command), a zombie, a wanderer (permanent redirect), an alive link, and an unknown (bot-wall)
  - This folder is the source of the demo; the public demo repository that the web app shows is a copy of it, created by the maintainer. Because it is published and scanned live, it holds no `domain-available` or `namespace-available` case and no link to a domain or GitHub account name that anyone could register; those cases live only in the Task 19 fixtures
  - Write an offline smoke test that calls `scan()` on the `haunted-docs` directory using mock ports wired to responses recorded for its links (`fixtures/haunted-docs/`) and asserts each planted link receives the verdict its line promises
  - Write a safety test that reads every link in the folder and fails if one uses a name on a list of registrable names, or if a link that runs code points at anything except the hosts it allows by name
  - Check every live link once with the built core against the live network, outside the test suite, and record the expected and actual verdicts
  - Confirm the smoke test passes within CI (no live network, no extra dependencies)
  - Requirements: 2.1–2.5 (extraction coverage), 1.1 (all six verdicts represented)
