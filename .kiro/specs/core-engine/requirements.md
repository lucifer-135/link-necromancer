# Requirements Document

## Introduction

The `packages/core` library is the verdict engine shared by every Link Necromancer surface (CLI, GitHub Action, web app, MCP server). It extracts every http(s) URL from a repository, decides what kind of problem each link has with supporting evidence, proposes or applies fixes, and formats findings into structured reports. No surface reimplements any of this logic; they all call into `packages/core`.

## Glossary

- **Verdict_Engine**: The `packages/core` library as a whole.
- **Extractor**: The subsystem that finds URL strings in source files.
- **Normalizer**: The subsystem that reduces URL variants to a canonical form.
- **SSRF_Guard**: The subsystem that rejects connections to internal network addresses.
- **Classifier**: The subsystem that assigns a verdict and reason code to each URL.
- **Séance**: The subsystem that fetches a Wayback Machine snapshot and computes content drift.
- **Resurrector**: The subsystem that finds and ranks fix candidates for broken links.
- **Patcher**: The subsystem that rewrites a file's bytes at the exact URL byte range.
- **Report_Formatter**: The subsystem that serialises findings into a supported output format.
- **Verdict**: One of `vampire`, `ghost`, `zombie`, `wanderer`, `alive`, or `unknown`.
- **ReasonCode**: The specific sub-cause attached to a verdict (e.g. `http-404`, `soft-404`, `domain-available`).
- **ConfidenceScore**: A floating-point value in [0, 1] representing classifier certainty.
- **EvidenceTrail**: The structured log of signals that produced a verdict.
- **Séance_Drift**: The Jaccard dissimilarity between today's page text and its archived snapshot.
- **Shingle_Jaccard**: Jaccard similarity computed over a sliding-window shingle set of tokens.
- **CDX_API**: The Wayback Machine CDX Server API used to discover captures.
- **RDAP**: Registration Data Access Protocol, used to query domain registration data.
- **eTLD+1**: The effective top-level domain plus one label (e.g. `example.com`), computed via `tldts`.
- **LinkedAt**: The Git commit timestamp when a URL was first introduced.
- **InMemoryCache**: The per-run cache held in RAM, discarded when the run completes.
- **DiskCache**: The `.necromancer/cache/` directory cache maintained by the CLI.
- **FixCandidate**: A URL replacement proposed by the Resurrector with an associated confidence score.
- **PatchRange**: The start and end byte offsets of a URL within a file.

---

## Requirements

### Requirement 1: Verdict and Reason-Code Model

**User Story:** As a surface (CLI, Action, web, MCP), I want a well-defined verdict and reason-code type system, so that I can present consistent, machine-readable findings without duplicating classification logic.

#### Acceptance Criteria

1. THE Verdict_Engine SHALL define exactly six verdict values: `vampire`, `ghost`, `zombie`, `wanderer`, `alive`, and `unknown`.
2. THE Verdict_Engine SHALL associate each verdict with the following SARIF severity levels: `vampire` → `error`; `ghost` → `warning`; `zombie` → `warning`; `wanderer` → `note`; `alive` → `none`; `unknown` → `none`.
3. THE Verdict_Engine SHALL define reason codes `domain-available`, `domain-reregistered`, `parked`, `hostile-redirect`, `page-hijacked` and `namespace-available` as the valid codes for the `vampire` verdict.
4. THE Verdict_Engine SHALL define reason codes `http-404`, `http-410`, `dns-nxdomain`, and `connection-refused` as the valid codes for the `ghost` verdict.
5. THE Verdict_Engine SHALL define reason codes `soft-404`, `redirect-to-root`, `content-drift`, and `fragment-missing` as the valid codes for the `zombie` verdict.
6. THE Verdict_Engine SHALL define reason codes `permanent-redirect` and `https-upgrade` as the valid codes for the `wanderer` verdict.
7. THE Verdict_Engine SHALL define reason code `ok` as the valid code for the `alive` verdict.
8. THE Verdict_Engine SHALL define reason codes `http-403`, `http-429`, `http-999`, `http-5xx`, `timeout`, `tls-error`, and `skipped` as the valid codes for the `unknown` verdict.
9. WHEN more than one verdict could apply to a URL, THE Classifier SHALL apply the first matching verdict in this precedence order: `vampire`, then `ghost`, then `zombie`, then `wanderer`, then `alive`, then `unknown`; within the `vampire` verdict, reason codes are prioritised in this order: `domain-available` > `parked` > `hostile-redirect` > `page-hijacked` > `domain-reregistered` > `namespace-available`.
10. THE Verdict_Engine SHALL attach a ConfidenceScore and an EvidenceTrail to every finding; ConfidenceScore values SHALL follow the reference values in the design document (e.g. `http-404` and `http-410` at 1.0, `domain-available` at 0.95, `parked` at 0.9, all `unknown` codes at 0).

---

### Requirement 2: URL Extraction

**User Story:** As a maintainer, I want the Extractor to find every http(s) URL in a repository across all supported file types, so that no link is silently skipped.

#### Acceptance Criteria

1. WHEN a Markdown or MDX file is processed, THE Extractor SHALL parse it with `unified` and `remark-gfm` and extract every `[text](url)` link, `[ref]: url` reference definition, `![alt](url)` image URL, `<url>` autolink, inline bare URL matched by the remark bare-URL parser, and every other `http://` or `https://` URL present in the file.
2. WHEN an HTML file is processed, THE Extractor SHALL parse it with `rehype` and `parse5` and extract `href` and `src` attribute values on `<a>`, `<img>`, `<link>`, `<script>`, and `<source>` elements that begin with `http://` or `https://`; byte positions SHALL be derived from `parse5`'s `sourceCodeLocationInfo`.
3. WHEN a `package.json` file is processed, THE Extractor SHALL extract the values of the `homepage`, `repository.url`, and `bugs.url` fields; WHEN the `funding` field is a string, an object with a `url` key, or an array of such values, THE Extractor SHALL extract every URL from it.
4. WHEN a URL appears in any other text file (not Markdown, MDX, HTML, or `package.json`), THE Extractor SHALL apply a bare-URL regex to extract strings that begin with `http://` or `https://` and are bounded by whitespace or punctuation, report each as a finding, and SHALL NOT auto-fix it and SHALL NOT propose it for automatic application.
5. THE Extractor SHALL record the following fields for each extracted URL occurrence: POSIX-relative source file path from scan root (forward slashes, no leading `./`), line number, column number, `byteRange` (byte offset range of the URL itself), `nodeRange` (byte offset range of the full enclosing syntax node — the whole `[text](url)` or `<a href="...">` element), `rawUrl` (the URL exactly as written in the source, before any decoding), `kind` (one of: `inline-link`, `image`, `autolink`, `bare-url`, `html-href`, `html-src`, `pkg-field`), and `linkText`.
6. THE Extractor SHALL obtain LinkedAt for each URL by calling a blame provider interface supplied by the caller; the blame provider SHALL accept either a git-blame porcelain output or a GitHub GraphQL blame response.
7. WHEN a URL scheme is not `http` or `https`, THE Extractor SHALL record the URL with reason code `skipped` and verdict `unknown` without attempting any network check.
8. WHEN a URL's canonical form matches any pattern in the `ignoreUrls` configuration list, THE Extractor SHALL record it as `unknown/skipped` without further processing. Each pattern is a wildcard pattern, not a regular expression: `*` matches any run of characters (including none), every other character is literal, and the pattern must match the whole canonical URL. Matching SHALL run in time linear in the pattern and URL lengths, because a config file can come from a hostile repository; any string without control characters is a valid pattern.
9. THE Extractor SHALL accept file content as `Buffer` (not `string`) so that byte offsets for `byteRange` and `nodeRange` are always correct regardless of encoding; a BOM-aware helper SHALL convert UTF-16 character indices from parsers to byte offsets.
10. WHEN a URL contains template text, THE Extractor SHALL NOT extract it and SHALL NOT record it as skipped. Template text is `${...}`, `$(...)`, `{{...}}`, `{name}` or `<name>` anywhere in the URL; `$NAME` in the path at the start of a segment or after `v`, `-`, `_` or `.`; a whole path segment in square brackets; any of these percent-encoded; a second `http(s)://` address after a `|` (a sed expression); or a bare URL followed directly by `<name>` (not an inline HTML tag such as `<br>`). A `$` in the query (`?$format=zip`, `?price=$5`), a `$` inside a word, an OData segment such as `/$metadata`, and brackets inside a segment or in the query are not template text. Dropping a URL SHALL NOT change the byte ranges of the other occurrences.
11. WHEN a bare URL or a GFM autolink literal contains `][`, THE Extractor SHALL end the URL before the `][`: `[https://www.contributor-covenant.org/faq][FAQ]` gives `https://www.contributor-covenant.org/faq`.
12. THE Extractor SHALL NOT extract the `href` of a `<link>` element whose `rel` contains the token `preconnect` or `dns-prefetch`, in HTML, Markdown, MDX, JSX or any other text file: such a hint names a server, not a page.

---

### Requirement 3: URL Normalization

**User Story:** As a maintainer, I want equivalent URLs to be deduplicated and checked only once, so that report counts are accurate and no host is contacted redundantly.

#### Acceptance Criteria

1. THE Normalizer SHALL lower-case the scheme and host components of every URL.
2. THE Normalizer SHALL remove the default port when it matches the scheme (port 80 for `http`, port 443 for `https`).
3. THE Normalizer SHALL percent-encode characters that must be encoded per RFC 3986 and decode over-encoded sequences to their canonical form.
4. THE Normalizer SHALL decode internationalized domain names (IDN) to their ASCII-Compatible Encoding (ACE) form for network operations while preserving the original display form in reports.
5. THE Normalizer SHALL strip the `#fragment` component from the canonical URL before any network request; the fetched page SHALL be shared across all occurrences of that canonical URL.
6. WHEN two or more source URLs normalize to the same canonical form and have no fragment identifier, THE Verdict_Engine SHALL check the canonical URL exactly once and share the resulting verdict and evidence across all source occurrences.
7. WHEN a URL occurrence has a fragment identifier, THE Classifier SHALL retain that fragment identifier separately; the deduplication key is `canonicalUrl + '#' + fragment` for occurrences with a fragment, and `canonicalUrl` for occurrences without; the page fetch (HTTP GET and body buffer) is shared across all occurrences of the same canonical URL, but each distinct fragment key gets its own Finding and its own fragment anchor verdict.
8. FOR ALL valid URL inputs, THE Normalizer SHALL produce a result such that applying normalization a second time produces the same output (idempotence property).
9. FOR ALL pairs of URL strings that represent the same resource, THE Normalizer SHALL produce identical canonical forms.

---

### Requirement 4: SSRF Guard

**User Story:** As an operator of the hosted web app, I want every outbound connection attempt to be validated against a blocklist of internal addresses, so that the hosted app cannot be used to probe internal infrastructure.

#### Acceptance Criteria

1. THE SSRF_Guard SHALL be enforced on every outbound HTTP request made by any module in `packages/core`, including classifier fetches, séance live-fetches, soft-404 probes, resurrection candidate verification, and sitemap crawls; no module in `packages/core` calls the HTTP port directly — all calls go through `guardedFetch`.
2. WHEN any resolved IP address falls within `10.0.0.0/8`, `172.16.0.0/12`, or `192.168.0.0/16`, THE SSRF_Guard SHALL reject the connection and return `unknown/skipped`.
3. WHEN any resolved IP address falls within `127.0.0.0/8` or is `::1`, THE SSRF_Guard SHALL reject the connection and return `unknown/skipped`.
4. WHEN any resolved IP address falls within `169.254.0.0/16` or `fe80::/10`, THE SSRF_Guard SHALL reject the connection and return `unknown/skipped`.
5. WHEN any resolved IP address falls within `100.64.0.0/10`, THE SSRF_Guard SHALL reject the connection and return `unknown/skipped`.
6. WHEN any resolved IP address falls within `224.0.0.0/4` or `ff00::/8`, THE SSRF_Guard SHALL reject the connection and return `unknown/skipped`.
7. WHEN any resolved IP address is an IPv4-mapped IPv6 address whose IPv4 component falls within any of the ranges in criteria 2–6, THE SSRF_Guard SHALL reject the connection and return `unknown/skipped`.
8. WHEN any resolved IP address falls within `0.0.0.0/8` (this-network), THE SSRF_Guard SHALL reject the connection and return `unknown/skipped`.
9. WHEN any resolved IP address is `::` (the unspecified IPv6 address), THE SSRF_Guard SHALL reject the connection and return `unknown/skipped`.
10. WHEN any resolved IP address falls within `fc00::/7` (IPv6 unique-local), THE SSRF_Guard SHALL reject the connection and return `unknown/skipped`.
11. WHEN a URL resolves to `169.254.169.254` (the cloud metadata endpoint) on any redirect hop, THE SSRF_Guard SHALL reject the connection before the hop is followed.
12. WHEN a URL scheme is not `http` or `https`, THE SSRF_Guard SHALL reject the URL before any DNS resolution is attempted.
13. WHEN a redirect hop is followed, THE SSRF_Guard SHALL re-run all address checks against the redirect target before making the connection.
14. WHEN a URL falls within any reserved name category (domains matching `example.*`, `.test`, `.invalid`, `.localhost`, or the hostname `localhost`), THE Classifier SHALL record it as `unknown/skipped` without network access.
15. WHEN a hostname is an IP literal, THE SSRF_Guard SHALL run the address check directly against the literal IP without DNS resolution.
16. WHEN a hostname has passed the SSRF guard after DNS resolution, THE Verdict_Engine SHALL pass all approved IP addresses to the HTTP client's connection callback and SHALL NOT re-resolve the hostname at connection time.
17. FOR ALL IP addresses generated from private, loopback, link-local, CGNAT, multicast, metadata, this-network, unspecified, and unique-local address ranges (both IPv4 and IPv6 including IPv4-mapped forms), THE SSRF_Guard SHALL reject the address.
18. WHEN any resolved IP address falls within `240.0.0.0/4` (reserved/experimental, RFC 1112) or is `255.255.255.255` (limited broadcast), THE SSRF_Guard SHALL reject the connection and return `unknown/skipped`.
19. WHEN any resolved IPv6 address falls within `64:ff9b::/96` (NAT64 well-known prefix, RFC 6052), THE SSRF_Guard SHALL reject the connection and return `unknown/skipped`; the lower 32 bits of such an address encode an IPv4 address that must itself be in a blocked range to reach internal infrastructure.
20. WHEN any resolved IPv6 address falls within `2002::/16` (6to4, RFC 3056), THE SSRF_Guard SHALL reject the connection and return `unknown/skipped`; bits 16–47 of such an address encode an IPv4 address that can reach internal infrastructure.
21. WHEN a URL on `github.com`, `www.github.com` or `raw.githubusercontent.com` has a placeholder owner (`YOUR_USERNAME`, `yourusername`, `your-username`, `your-org` or `username`, compared without case, hyphens and underscores) or the placeholder owner and repository `user/repo` or `owner/repo` (compared without case and a trailing `.git`), THE Classifier SHALL record it as `unknown/skipped` without network access and SHALL NOT record `vampire/namespace-available` for it. The list lives in `src/check/reserved.ts` beside the reserved names.

---

### Requirement 5: HTTP Checking and Status Handling

**User Story:** As a maintainer, I want the Classifier to make an accurate verdict from HTTP responses, so that live links are never reported as dead and bot-wall responses are recorded honestly.

#### Acceptance Criteria

1. THE Classifier SHALL send HTTP requests using GET with `redirect: 'manual'`, with the full redirect chain tracked internally by `guardedFetch` in core.
2. THE Classifier SHALL include the `User-Agent` header `LinkNecromancer/<version>` (no URL until the project's public repository exists) on every HTTP request, unless the caller supplies a full `User-Agent` string, which SHALL be sent instead.
3. THE Classifier SHALL stream and buffer the response body up to 2 MB; the buffered body SHALL be available for the soft-404 probe, parked check, fragment check, and séance without issuing a second request.
4. THE Classifier SHALL time out each HTTP request after 10 seconds.
5. THE Classifier SHALL follow up to 10 redirect hops per URL, with the SSRF guard re-run on each hop's target before the hop is followed.
6. WHEN an HTTP response status is 301 or 308 on every hop in the chain AND the final URL shares the same eTLD+1 as the original AND the final status is 200, THE Classifier SHALL record the verdict as `wanderer` with reason code `permanent-redirect`.
7. WHEN an HTTP response upgrades from `http` to `https` on the same host (any redirect code) and the final status is 200, THE Classifier SHALL record the verdict as `wanderer` with reason code `https-upgrade`.
8. WHEN an HTTP response status is 404, THE Classifier SHALL record the verdict as `ghost` with reason code `http-404`.
9. WHEN an HTTP response status is 410, THE Classifier SHALL record the verdict as `ghost` with reason code `http-410`.
10. WHEN the TCP connection is refused on every attempt (the first attempt and all retries), THE Classifier SHALL record the verdict as `ghost` with reason code `connection-refused`; IF any attempt produced a different outcome, THE Classifier SHALL judge the verdict by the most recent attempt that was not refused.
11. WHEN an HTTP response status is 403, 429, or 999, THE Classifier SHALL record the verdict as `unknown` with the corresponding reason code (`http-403`, `http-429`, `http-999`) and SHALL NOT record the verdict as `ghost` or `vampire`.
12. WHEN an HTTP response status is in the 5xx range, THE Classifier SHALL record the verdict as `unknown` with reason code `http-5xx` and SHALL NOT record the verdict as `ghost` or `vampire`.
13. WHEN a request times out after all retries are exhausted, THE Classifier SHALL record the verdict as `unknown` with reason code `timeout` and SHALL NOT record the verdict as `ghost` or `vampire`.
14. WHEN a TLS handshake error occurs, THE Classifier SHALL record the verdict as `unknown` with reason code `tls-error`.
15. WHEN an HTTP response status is 403, 429, 999, 5xx, or a timeout or refused connection occurs, THE Classifier SHALL retry the request up to 2 times using exponential backoff; backoff sleeps SHALL occur outside any Scheduler permit; IF a `Retry-After` header is present, THE Classifier SHALL wait at most 30 seconds before the next retry.
16. WHEN a redirect leads to a final URL whose eTLD+1 is different from the original URL's eTLD+1, THE Classifier SHALL run the parked check on the redirect destination; IF the destination matches parked or marketplace patterns, THE Classifier SHALL record the verdict as `vampire` with reason code `hostile-redirect` and ConfidenceScore 0.85; OTHERWISE, IF every hop in the redirect chain was 301 or 308 and the final status is 200, THE Classifier SHALL add a `wanderer/permanent-redirect` candidate with ConfidenceScore 0.60 and continue checking the final page; IF the chain is not all-301/308 and the destination is not parked, THE Classifier SHALL judge the verdict by the final response status only.
17. WHEN a redirect chain (any redirect code) leads to a final URL with path `/` on the same registrable domain as the original (private suffixes such as `github.io` treated as public), AND the original URL had a path deeper than the root that is not an index page (`/index.<ext>`, e.g. `/index.html`, `/index.php`) or a bare language path (e.g. `/en`, `/en-us/`), THE Classifier SHALL add `zombie` with reason code `redirect-to-root` as a candidate regardless of redirect code and continue checking the final page. THE Classifier SHALL NOT add this candidate WHEN the final page is a sign-in, consent or bot-challenge page (Requirements 5.22 and 5.24) or WHEN the page moved to its own subdomain (Requirement 5.23).
18. WHEN a redirect chain consists entirely of 302 or 307 responses, THE Classifier SHALL judge the verdict by the final response status and SHALL NOT produce `wanderer`.
19. WHEN a redirect chain ends with a 404 or 410 response, THE Classifier SHALL record the verdict as `ghost` with the corresponding reason code.
20. THE production HTTP client implementation SHALL pass all approved IP addresses (`approvedIps`) to the connection callback using `autoSelectFamily: true` so both IPv4 and IPv6 work, while keeping the original scheme, host, and port as the connection origin so that `Host`, SNI, and certificate validation remain correct.
21. WHEN every hop of a redirect chain is 301 or 308, the final status is 200, and the final URL differs from the original only by a removed trailing `.git`, an added or removed trailing slash, or the letter case of the host (scheme, port, path otherwise and query unchanged), THE Classifier SHALL NOT add a `wanderer` candidate: the link is alive (`alive/ok` unless another check applies) and no fix is proposed. GitHub answers every `https://github.com/owner/repo.git`, the usual `package.json` repository URL, with such a 301.
22. WHEN a redirect chain ends with status 200 on a sign-in, cookie consent or bot-challenge page, THE Classifier SHALL NOT add `zombie/redirect-to-root` or `wanderer/permanent-redirect`, SHALL NOT run the 200 HTML checks or the séance on that page, and SHALL record `unknown` with reason code `skipped` and ConfidenceScore 0 (for a bot challenge per Requirement 5.24): such a page says nothing about the deep link, so no verdict can be decided and the link is never reported `alive/ok` with confidence 1.0 on its evidence. A higher-precedence candidate (for example `vampire/hostile-redirect` or a re-registration verdict) still applies, and an `http → https` upgrade on the same host is still `wanderer/https-upgrade`. The page is recognised by its final URL (a path segment such as `/login`, `/signin`, `/sign_in`, `/sso`, `/oauth`, `/authorize` or `/consent`, or a first host label such as `login`, `signin`, `auth`, `accounts`, `id`, `sso` or `consent` on a host of at least three labels), counting only a segment or first host label that the original URL did not have, so a renamed repository such as `https://github.com/old-org/oauth2` → `https://github.com/new-org/oauth2` is not a sign-in page; or by its document (a password field, a sign-in title, a consent title or first heading, or a bot challenge as in Requirement 5.24). A password field, a sign-in title and a consent title or heading count only on a page with fewer than 150 words of body text whose title and body text outside forms do not read as a not-found page and which does not strongly match a spam category (as in Requirement 8.6a): an article titled "Using HTTP cookies", a deleted forum topic with a login box in its header and a hijacked gambling page titled "Login & Daftar" are checked as usual. WHEN the original URL is itself a sign-in or consent URL, the document of the final page is judged as without a redirect (only a bot challenge is recognised): the link points at a sign-in page on purpose.
23. WHEN a redirect stays within one registrable domain but goes to another host, AND the first label of the final host contains the last path segment of the original URL (both lower-cased with hyphens and underscores removed; segments shorter than two characters ignored), THE Classifier SHALL treat the page as moved to its own subdomain and SHALL NOT add `zombie/redirect-to-root`: an all-301/308 chain gives `wanderer/permanent-redirect` with ConfidenceScore 0.90, and any other chain is judged by the final status. Examples: `https://hexdocs.pm/nimble_options` → `https://nimble-options.hexdocs.pm/`, `https://e2b.dev/docs` → `https://docs.e2b.dev/`. A redirect from `https://gitter.im/vuejs/vue` to `https://app.gitter.im/` is still `redirect-to-root`.
24. WHEN a response with status 200 and an HTML body, with or without a redirect, is a bot challenge, THE Classifier SHALL record `unknown` with reason code `skipped` and ConfidenceScore 0, and SHALL NOT run the 200 HTML checks or the séance on it; a `vampire/hostile-redirect` found first still applies. A page is a bot challenge WHEN it has a challenge element (e.g. `#challenge-form`, `#px-captcha`), a script or frame loaded from a challenge platform (`/cdn-cgi/challenge-platform/`, `captcha-delivery.com`), an inline Cloudflare challenge marker (`_cf_chl_opt`, `__cf_chl_`), a captcha widget (including Cloudflare Turnstile, `challenges.cloudflare.com/turnstile`) on a page with fewer than 80 words of body text or on any archive.today host, OR challenge wording in the title (e.g. "Just a moment", "Attention Required", "Client Challenge") or in the first `h1` or `h2` (e.g. "One more step") on a page with fewer than 150 words of body text. Challenge wording alone on a page with more text is not a challenge: an article titled "How CAPTCHA works" or "Security check for your house" is checked as usual, and so is an article page whose comment form loads Turnstile. Without a redirect, only a bot challenge is recognised this way; a link may point at a sign-in page on purpose.
25. WHEN a URL is a bare origin (path `/`, no query) whose final response is 404, AND every one of its occurrences comes from code or configuration, THE Classifier SHALL record `unknown/skipped` instead of `ghost/http-404` and SHALL NOT run the re-registration check: the origin is a service endpoint. An occurrence comes from a document WHEN it is a Markdown link, image or autolink, an HTML `<a>` element, or a bare URL in a `.md`, `.markdown`, `.mdx`, `.rst`, `.txt` or `.text` file or an extensionless plain-text file such as `README` or `LICENSE`. One occurrence in a document keeps the ghost. Without occurrences (`checkUrl`, `checkUrls`) the ghost stays.
26. WHEN `https://github.com/OWNER/REPO/stargazers` or `https://github.com/OWNER/REPO/watchers` (optional trailing slash, also on `www.github.com`) answers 404, THE Classifier SHALL record `unknown/skipped` with ConfidenceScore 0: GitHub answers 404 there to anybody who is not signed in. Other GitHub 404s stay `ghost/http-404`.

---

### Requirement 6: Soft-404 and Fragment Checks

**User Story:** As a maintainer, I want the Classifier to detect pages that return 200 but are functionally dead, so that content-drift, error-page masquerades, and broken anchor links are surfaced.

#### Acceptance Criteria

1. WHEN a URL returns HTTP 200 with an HTML response body, THE Classifier SHALL fetch a probe URL formed by appending a random 20-character alphanumeric path segment to the same host and scheme; IF the probe also returns HTTP 200 AND the Shingle_Jaccard similarity of the main text of both pages is 0.9 or greater, THE Classifier SHALL record the verdict as `zombie` with reason code `soft-404`. THE Classifier SHALL NOT record `soft-404` WHEN the page is a sign-in wall (a password field, a sign-in title or a sign-in URL as in Requirement 5.22), a cookie consent page or a bot challenge (Requirement 5.24), or WHEN the probe was redirected to a sign-in or consent URL: a site that answers every path with one of these pages says nothing about the linked page.
2. WHEN a redirect chain (any redirect code) leads to a final URL with path `/` on the same registrable domain as the original, AND the original URL had a path deeper than the root that is not an index page or a bare language path (see Requirement 5.17), THE Classifier SHALL record the verdict as `zombie` with reason code `redirect-to-root` as a candidate; soft-404 and fragment checks SHALL still run on the final page. The exceptions of Requirements 5.22 to 5.24 (sign-in, consent and challenge pages, pages that moved to their own subdomain) apply.
3. WHEN a URL contains a `#fragment` identifier, THE Classifier SHALL run the fragment anchor check per occurrence against the shared already-fetched page DOM, using each occurrence's own `fragment` field; for pages served by GitHub-rendered Markdown, THE Classifier SHALL also accept an element whose `id` equals `user-content-<fragment>` or whose `id` equals the slug produced by GitHub's heading-slug rules (lowercase, non-alphanumeric replaced with hyphens, consecutive hyphens collapsed); IF no matching element is found, THE Classifier SHALL record the verdict as `zombie` with reason code `fragment-missing`; each distinct fragment value SHALL produce its own Finding.
4. FOR ALL page-text inputs, THE Shingle_Jaccard computation SHALL produce a value that is symmetric (Jaccard(A,B) = Jaccard(B,A)), within the range [0, 1], and equals 1 when both inputs are identical (including when both inputs are empty).

---

### Requirement 7: DNS and RDAP Checks

**User Story:** As a maintainer, I want the Classifier to detect vampire links using domain registration data, so that domain squatting and re-registration after the link was added are caught.

#### Acceptance Criteria

1. WHEN the DNS resolver returns NXDOMAIN for a URL's host, THE Classifier SHALL query the RDAP service for the ICANN eTLD+1 of that host (computed via `tldts` with private suffixes off, so `<name>.herokuapp.com` is looked up as `herokuapp.com`); IF the RDAP service returns an authoritative not-found result (`notFound`), THE Classifier SHALL record the verdict as `vampire` with reason code `domain-available`; IF the RDAP service returns a registration record (`registered`), THE Classifier SHALL record the verdict as `ghost` with reason code `dns-nxdomain`; IF the RDAP service returns `unsupportedTld` or `error`, THE Classifier SHALL query `resolveNs` for that ICANN eTLD+1: IF the host is not the eTLD+1 itself and the domain has nameservers, THE Classifier SHALL record the verdict as `ghost` with reason code `dns-nxdomain` (confidence 0.9); otherwise (no nameservers, a failed lookup, or a host equal to the eTLD+1) THE Classifier SHALL record the verdict as `unknown/skipped`.
2. WHEN the DNS resolver returns `error` or `nodata` for a URL's host, THE Classifier SHALL record the verdict as `unknown/skipped` and SHALL NOT proceed to the RDAP branch.
3. WHEN the host is an IP literal, THE Classifier SHALL skip DNS resolution and run the SSRF address check directly against the literal IP.
4. WHEN the RDAP lookup shows the domain was registered after the URL's LinkedAt date, the RDAP `registrationDate` is non-null, and the Séance drift score is 0.8 or greater, THE Classifier SHALL record the verdict as `vampire` with reason code `domain-reregistered` and assign a ConfidenceScore of 0.9.
5. WHEN the RDAP lookup shows the domain was registered after the URL's LinkedAt date, the RDAP `registrationDate` is non-null, and the Séance has not run, THE Classifier SHALL record the verdict as `vampire` with reason code `domain-reregistered` and assign a ConfidenceScore of 0.6, marking the finding `unverified` in reports.
6. WHEN the RDAP `registrationDate` is null, THE Classifier SHALL NOT perform the re-registration check for that URL.
7. THE Classifier SHALL check whether the eTLD+1 of a domain is parked by querying its NS records via `DnsResolver.resolveNs(etld1)` and comparing them against a known list of parking nameservers (including but not limited to Sedo, Bodis, ParkingCrew, Above, Afternic, and Dan) and by scanning the page body for signatures such as "this domain is for sale"; IF either check matches, THE Classifier SHALL record the verdict as `vampire` with reason code `parked`.
8. WHEN a redirect leads to a final URL whose eTLD+1 is different from the original URL's eTLD+1 and the destination matches parked or marketplace patterns, THE Classifier SHALL record the verdict as `vampire` with reason code `hostile-redirect`.

---

### Requirement 8: Séance (Content-Drift Check)

**User Story:** As a maintainer, I want the Classifier to compare a live page against its archived snapshot from when the link was first committed, so that content drift and silent replacements are detected.

#### Acceptance Criteria

1. THE Séance SHALL run only for URLs that return HTTP 200 and whose LinkedAt is known and when séance is enabled in the config.
2. THE Séance SHALL query the CDX API for captures with HTTP status 200 only, finding the capture nearest to LinkedAt and within 365 days of LinkedAt.
3. WHEN a suitable CDX capture is found, THE Séance SHALL fetch it using the `id_` raw-capture URL (`https://web.archive.org/web/<timestamp>id_/<url>`).
4. THE Séance SHALL extract main text from both the live page and the archived capture using `linkedom` with `@mozilla/readability`.
5. THE Séance SHALL tokenize each main text to lowercase words, build 5-word shingles, and compute Jaccard similarity J; drift is defined as 1 − J; `J(empty, empty)` is defined to be 1.
6. WHEN drift is 0.6 or greater and no higher-precedence verdict applies, THE Classifier SHALL record the verdict as `zombie` with reason code `content-drift`.
6a. WHEN the Séance compared an archived text and a live text, drift is 0.8 or greater, the live title and text strongly match one spam category (gambling, including the common Indonesian, Turkish, Thai and Vietnamese gambling terms; adult content; pharmacy spam; payday loans) and the archived copy is not about that category, THE Classifier SHALL add `vampire` with reason code `page-hijacked` and ConfidenceScore 0.9. A strong match needs at least three distinct terms of the category, at least four matches, at least one match per 200 words, and one matched term in the title or the first 1,000 characters of the text. The archived copy is about the category when it has two or more distinct terms of it or one in its title. The EvidenceTrail SHALL keep the category and at most five matched terms, taken from the term list and never copied from the page; reports explain the verdict with a fixed sentence such as "The page now shows gambling content that the archived copy did not have." This applies whether the link reached the page directly, through a same-domain redirect or through a redirect to another registrable domain.
7. THE Séance confidence SHALL be computed as `0.5 + 0.5 * drift * closeness` where `closeness = 1 - min(daysDiff, 365) / 365` (1 when snapshot is exactly on linkedAt, 0 when 365 days away).
8. THE Séance SHALL store both extracted texts and a word-level diff (produced by the `diff` package) as part of the EvidenceTrail.
9. THE Verdict_Engine SHALL allocate the séance budget at scan level, not per-URL: URLs with a re-registration signal are prioritised first, then URLs with the oldest LinkedAt, up to `seance.maxLinks`.
10. WHEN links are skipped because the budget is exhausted, THE report SHALL state how many links were skipped.
11. `seance.driftThreshold` (default 0.6) and `seance.maxLinks` (default 100 for CLI and GitHub Action surfaces, 25 for the web surface) SHALL be configurable.
12. WHEN making requests to `web.archive.org`, THE Verdict_Engine SHALL allow at most 1 concurrent connection, enforce a minimum 2-second gap between requests, and back off exponentially on 429.
13. WHEN requesting captures for a vampire pin-to-pre-takeover, THE Séance SHALL be able to query CDX for captures before a specified date (using the `before` CDX query option).

---

### Requirement 9: Re-Registration Check

**User Story:** As a maintainer, I want the Classifier to detect when a domain has been re-registered by a new owner after the link was added, so that hostile takeovers are reported with appropriate confidence.

#### Acceptance Criteria

1. THE re-registration check SHALL run only when LinkedAt is known for the URL and the RDAP result has status `registered` with a non-null `registrationDate`.
2. THE re-registration check SHALL compare the RDAP `registrationDate` for the ICANN eTLD+1 (private suffixes off) against LinkedAt.
3. WHEN the RDAP registration date is later than LinkedAt AND the RDAP `registrationDate` is non-null AND the Séance drift score is 0.8 or greater, THE Classifier SHALL record the verdict as `vampire` with reason code `domain-reregistered` and assign ConfidenceScore 0.9 (verified).
4. WHEN the RDAP registration date is later than LinkedAt AND the RDAP `registrationDate` is non-null AND the parked check matched, THE Classifier SHALL record the verdict as `vampire` with reason code `parked` (parked takes precedence over domain-reregistered by the reason-code order in Req 1.9).
5. WHEN the RDAP registration date is later than LinkedAt AND the RDAP `registrationDate` is non-null AND the Séance drift score is below 0.8 AND the parked check did not match, THE Classifier SHALL remove the vampire candidate; the URL may still receive a `zombie/content-drift` verdict if drift is 0.6 or greater.
6. WHEN the RDAP registration date is later than LinkedAt AND the RDAP `registrationDate` is non-null AND the Séance did not run (disabled, over budget, or failed) AND the parked check did not match, THE Classifier SHALL record the verdict as `vampire` with reason code `domain-reregistered`, assign ConfidenceScore 0.6, and mark the finding `unverified` in every report format.
7. WHEN LinkedAt is not known for a URL, THE Classifier SHALL NOT perform the re-registration check or the Séance for that URL.

---

### Requirement 10: Resurrection (Fix Candidates)

**User Story:** As a maintainer, I want the Resurrector to find and rank replacement URLs for broken links, so that I can apply accurate fixes with minimal manual effort.

#### Acceptance Criteria

1. THE Resurrector SHALL try fix sources in this fixed pipeline order for URLs with verdict `ghost` or `zombie`: (1) live permanent redirect, (2) archived redirect, (3) GitHub rename, (4) GitHub file move, (5) sitemap match, (6) snapshot pin; for URLs with verdict `wanderer`, THE Resurrector SHALL try only (1) live permanent redirect; the first verified candidate wins and the remaining candidates are kept as alternatives sorted by confidence descending, ties broken by pipeline source order.
2. WHEN the original URL returns a 301 or 308 redirect to a live destination on the same registrable domain, THE Resurrector SHALL propose that destination as a FixCandidate with ConfidenceScore 0.98 eligible for automatic application.
3. WHEN the CDX API has captures of the original URL with 3xx status, THE Resurrector SHALL inspect them newest-first, skipping any capture newer than a known domain takeover date (the RDAP registration date when it is after LinkedAt or LinkedAt is unknown), read the `Location` header from the raw capture response, and verify the target is live and does not carry a `vampire` verdict; WHEN the archived redirect is permanent (301 or 308) and the target is on the same registrable domain as the original URL, THE Resurrector SHALL propose it as a FixCandidate with ConfidenceScore 0.90 eligible for automatic application; otherwise, including every temporary redirect (302, 303, 307), THE Resurrector SHALL propose it only as a FixCandidate with ConfidenceScore 0.60 not eligible for automatic application.
4. WHEN the GitHub API detects a repository rename or transfer and the renamed URL is live, THE Resurrector SHALL propose the renamed URL as a FixCandidate with ConfidenceScore 0.90 eligible for automatic application.
5. WHEN the GitHub API detects that the same filename exists in the default branch tree at a new path, THE Resurrector SHALL propose the new URL as a FixCandidate with ConfidenceScore 0.75 not eligible for automatic application.
6. WHEN a sitemap entry for the host (discovered from `robots.txt` Sitemap entries or `/sitemap.xml`, crawled to index depth 2 and at most 5,000 URLs) matches the broken URL's slug tokens, THE Resurrector SHALL fetch the top 5 matching page titles, compare them with the archived snapshot title, and propose the best-matching entry as a FixCandidate with ConfidenceScore between 0.60 and 0.85 not eligible for automatic application.
7. WHEN a URL has verdict `ghost` and no live redirect or automatically applicable archived redirect is found, THE Resurrector SHALL propose the Wayback snapshot closest to LinkedAt (or the newest 200 capture if LinkedAt is unknown) as a FixCandidate with ConfidenceScore 0.90 eligible for automatic application.
8. WHEN a URL has verdict `zombie/content-drift` and `fix.pinDrift` is `true`, THE Resurrector SHALL propose a snapshot pin with ConfidenceScore 0.90 eligible for automatic application.
9. WHEN a URL has verdict `zombie/content-drift` and `fix.pinDrift` is not `true`, THE Resurrector SHALL NOT propose a snapshot pin as an automatically applicable fix.
10. WHEN a URL has verdict `vampire`, THE Resurrector SHALL pin to the last Wayback capture from before the domain changed hands (the RDAP registration date when it is after LinkedAt, otherwise LinkedAt) if one exists as a FixCandidate eligible for automatic application when `fix` runs; IF no such capture exists, THE Resurrector SHALL propose unlinking (keeping the link text, removing the URL) as a FixCandidate eligible for automatic application when `fix` runs; in both cases the fix SHALL be listed first for review in every report format and in any pull request body. FOR `vampire/page-hijacked`, THE Resurrector SHALL pin the Séance capture that was shown not to be spam, and SHALL NEVER propose the live page or the live redirect target.
11. THE Patcher SHALL NEVER rewrite any URL to point to a domain that carries a `vampire` verdict.
12. WHEN multiple FixCandidates exist, vampire fixes SHALL be listed first for review in every report format.
13. THE Resurrector SHALL rank all remaining FixCandidates in descending order of ConfidenceScore, with ties broken by pipeline source order.

---

### Requirement 11: Applying Fixes (Patching)

**User Story:** As a maintainer, I want the Patcher to replace a broken URL in a file without altering any other content, so that patches are safe to apply and review.

#### Acceptance Criteria

1. WHEN a fix is applied, THE Patcher SHALL replace only the bytes at the PatchRange (`byteRange`) of the original URL and leave every other byte in the file unchanged.
2. THE Patcher SHALL preserve CRLF line endings, UTF-8 BOM, and non-ASCII characters byte-for-byte outside the replaced URL range.
3. WHEN `fix.minConfidence` is not explicitly configured, THE Patcher SHALL use a default value of 0.9.
4. IF a FixCandidate's ConfidenceScore is below `fix.minConfidence`, THEN THE Patcher SHALL NOT apply the fix automatically, regardless of the candidate's auto-apply eligibility flag.
5. IF a FixCandidate points to a domain that carries a `vampire` verdict, THEN THE Patcher SHALL NOT apply the fix under any circumstances.
6. THE Patcher SHALL skip any occurrence whose `kind = 'bare-url'`; bare-URL occurrences SHALL NOT be proposed for automatic application; WHEN all occurrences of a finding have `kind = 'bare-url'`, the entire finding is skipped.
7. WHEN `fix.style` is `replace`, THE Patcher SHALL replace the URL bytes with the new URL only.
8. WHEN `fix.style` is `annotate` and the source file is Markdown, THE Patcher SHALL keep the original link and append ` ([archived](<snapshot>))` after `nodeRange.end` of the enclosing link syntax node.
9. WHEN the source file is HTML and the fix is a snapshot pin, THE Patcher SHALL use `nodeRange` to locate the enclosing `<a>` element and add `data-originalurl`, `data-versiondate`, and `data-versionurl` attributes (Robust Links attributes).
10. FOR unlink fixes, THE Patcher SHALL replace the full link syntax node at `nodeRange` with the link-text bytes (keeping the link text, removing the URL and enclosing syntax); for HTML unlink, `nodeRange` SHALL cover the full `<a href="...">...</a>` element (opening tag through closing tag) so no dangling `</a>` is left behind.
11. THE Patcher SHALL verify that bytes at `byteRange` equal `rawUrl` before patching; IF bytes at `byteRange` already equal the new URL, THE Patcher SHALL make no change (idempotence property).
12. FOR ALL valid file inputs with one or more PatchRanges, THE Patcher SHALL produce a result such that every byte outside the replaced URL ranges is identical to the original file (non-interference property); the bytes after the replaced range are shifted by the difference in length between `rawUrl` and the new URL.
13. WHEN a fix is applied to a file, THE Extractor SHALL be able to extract the replacement URL at the expected position within the patched file (re-extract property).

---

### Requirement 12: Politeness, Concurrency, and Caching

**User Story:** As an operator, I want the Verdict_Engine to respect host rate limits and cache results, so that it completes a full scan quickly without being blocked or causing disruption.

#### Acceptance Criteria

1. THE Verdict_Engine SHALL allow at most 16 concurrent HTTP requests across all hosts at any time.
2. THE Verdict_Engine SHALL allow at most 2 concurrent HTTP requests to any single host at any time.
3. WHEN making requests to `web.archive.org`, THE Verdict_Engine SHALL allow at most 1 concurrent connection, enforce a minimum 2-second gap between successive requests, and apply exponential backoff when a 429 response is received.
4. THE InMemoryCache SHALL be scoped to a single run and SHALL be discarded when the run completes.
5. WHEN invoked from the CLI surface, THE Verdict_Engine SHALL support a DiskCache at `.necromancer/cache/`; HTTP check results in the DiskCache SHALL be valid for 24 hours.
6. WHEN invoked from the CLI surface, THE Verdict_Engine SHALL support a DiskCache at `.necromancer/cache/`; CDX, RDAP, and DNS-NS query results in the DiskCache SHALL be valid for 7 days.
7. THE Verdict_Engine targets completing a scan of 500 links with séance disabled on a warm network in under 90 seconds.
8. WHEN séance is enabled, THE Verdict_Engine targets approximately 4 seconds of additional overhead per link that undergoes a drift check, bounded by `seance.maxLinks`.
9. WHEN invoked from the CLI surface, THE DiskCache SHALL write cache entries atomically: writing to a `.tmp` file first, then using `fs.rename`; on Windows, rename SHALL be retried up to 3 times on `EBUSY` or `EPERM` errors.
10. THE CDX cache key SHALL include the serialised query options (e.g. `cdx:<canonicalUrl>?<serialised options>`) so different query option sets are cached independently.
11. `NecroConfig` SHALL support configuring `concurrency.global` (default 16), `concurrency.perHost` (default 2), `timeoutMs` (default 10000), and `failOn` (default `'vampire'`); `failOn` SHALL be typed as `Verdict | 'none'`; the value `'none'` disables CI failure entirely; the severity order for `failOn` comparisons is (highest to lowest): `vampire` > `ghost` > `zombie` > `wanderer`.
12. THE `WaybackSlot` SHALL be a process-wide singleton shared across all `Scheduler` instances and parallel `scan()` calls, so that pacing is enforced globally.

---

### Requirement 13: Report Formatters

**User Story:** As a surface, I want the Report_Formatter to serialise findings into standard output formats, so that results can be consumed by CI tools, diff reviewers, and human readers without additional parsing.

#### Acceptance Criteria

1. THE Report_Formatter SHALL produce a JSON output format that includes, for each finding: the POSIX-relative source file path, line number, column number, original URL, canonical URL, `fragment`, verdict, reason code, confidence score, `unverified` flag, evidence trail, `fixes`, and the full `occurrences` array with POSIX paths.
2. THE Report_Formatter SHALL produce a SARIF 2.1.0 output format that emits one SARIF `result` per occurrence (not per finding), each with its own `physicalLocation` referencing the POSIX-relative source file and line number; all occurrences for a finding SHALL share the same `ruleId`; a `relatedLocations` array SHALL group all occurrences of a finding; SARIF rule IDs SHALL follow the pattern `NECRO-<VERDICT>-<REASON-CODE>` in upper-case with hyphens (e.g. `NECRO-VAMPIRE-PARKED`, `NECRO-GHOST-HTTP-404`).
3. THE Report_Formatter SHALL produce a Markdown output format that groups findings by verdict, lists vampire findings before all other verdict groups, and shows the POSIX-relative source file path and URL for each finding including the reason code and confidence score.
4. THE Report_Formatter SHALL produce a unified diff patch output format where each entry replaces only the original URL bytes with the highest-confidence FixCandidate URL using the PatchRange recorded by the Extractor; `unverified` markers SHALL appear in the diff preamble (before the first `@@` line) and NOT inside a hunk; `fileContents: Map<string, Buffer>` is REQUIRED for the patch format and SHALL include 3 context lines each side; WHEN `fileContents` is absent and format is `patch`, THE Report_Formatter SHALL throw `NecroError` with `code: 'UNSUPPORTED_FORMAT'`.
5. WHEN no FixCandidate exists for a finding, THE Report_Formatter SHALL omit that finding from the unified diff patch output.
6. WHEN a finding is marked `unverified`, THE Report_Formatter SHALL include an `unverified` marker in every output format (JSON, SARIF, Markdown, and unified diff patch preamble).
7. WHEN `failOnMinConfidence` is not explicitly configured, THE Verdict_Engine SHALL use a default value of 0.8; THE Verdict_Engine SHALL export a `shouldFail(findings, config): boolean` function that returns `true` when any finding has ConfidenceScore at or above `failOnMinConfidence` and a verdict at or above the `failOn` severity (default `'vampire'`); WHEN `failOn` is `'none'`, `shouldFail()` SHALL always return `false`.

---

### Requirement 14: Injectable Network Interfaces and Testability

**User Story:** As a contributor, I want all network calls to go through injectable interfaces, so that every test runs fully offline without live network access.

#### Acceptance Criteria

1. THE Verdict_Engine SHALL provide an HTTP client interface that can be replaced with an offline mock implementing the same contract; the `HttpRequestOptions` interface SHALL include `approvedIps: string[]` (all IPs that passed the SSRF guard) so mock implementations can assert the approved IPs.
2. THE Verdict_Engine SHALL provide a DNS resolver interface with `resolve(hostname): Promise<DnsResult>` returning a tagged result (`ok`, `nxdomain`, `nodata`, or `error`) and `resolveNs(domain): Promise<string[]>` for NS lookups; both SHALL be replaceable with offline mocks.
3. THE Verdict_Engine SHALL provide an RDAP client interface with `lookup(domain): Promise<RdapResult>` returning a tagged result (`registered`, `notFound`, `unsupportedTld`, or `error`) that can be replaced with an offline mock.
4. THE Verdict_Engine SHALL provide a Wayback / Internet Archive interface (covering CDX queries and raw capture fetches returning `CaptureResponse` with status, headers, and body) that can be replaced with an offline mock implementing the same contract.
5. THE Verdict_Engine SHALL provide a GitHub API interface covering GraphQL blame, repository tree queries, and rename history via the REST API, that can be replaced with an offline mock implementing the same contract.
6. WHEN all five network interfaces are replaced with offline mocks, THE Verdict_Engine SHALL execute its full verdict pipeline — including extraction, normalization, SSRF guard, classification, séance, resurrection, patching, and report formatting — without making any live network calls.
7. WHEN a 403 response, a Cloudflare/bot-wall challenge page (HTTP 403), HTTP 429, HTTP 999, HTTP 5xx, or a timeout after retries is injected via the HTTP client mock, THE Classifier SHALL produce `unknown` and SHALL NOT produce `ghost` or `vampire`.
8. WHEN a redirect to `169.254.169.254` is injected on any hop via the HTTP client mock, THE SSRF_Guard SHALL reject the connection before the hop is followed and SHALL NOT produce `ghost` or `vampire`.
9. THE Verdict_Engine SHALL ship integration test fixtures under `fixtures/` that record representative HTTP, CDX, RDAP, and DNS responses for use with `undici` `MockAgent` and the injectable interfaces.
10. THE Verdict_Engine SHALL include property-based tests using `fast-check` covering at minimum: URL normalization idempotence and equality; SSRF guard rejection for all blocked IP ranges (`checkIp(ip) === false`) including hex IPv4-mapped forms such as `::ffff:7f00:1`, AND acceptance for public routable IPs (`checkIp('8.8.8.8') === true`); classifier safety on bot-wall status codes; patch non-interference and idempotence as defined in R11.11–R11.12; re-extract after patch (R11.13); and Shingle_Jaccard symmetry, range, and identity (including empty inputs) properties.
11. THE Verdict_Engine SHALL export `extractUrls(content: Buffer, filePath: string, blame: BlameProvider, config: NecroConfig): Promise<Occurrence[]>` from its public API; `content` SHALL be `Buffer` (not `string`) so byte offsets are always correct regardless of encoding.
12. THE Verdict_Engine SHALL export `checkUrls(targets: CheckTarget[], options: CheckOptions, ports: Ports, runtime?: Runtime): Promise<Finding[]>` that shares a single Scheduler and Cache across all targets in the batch.
13. THE Verdict_Engine SHALL export `applySeance(finding: Finding, seanceResult: SeanceResult, config: NecroConfig): Finding` that re-applies séance evidence to a finding and re-resolves the verdict by re-running Step 10 over `Finding.candidates` with the updated drift signal; `Finding.candidates` SHALL contain all verdict candidates collected before the original precedence resolution.
14. THE Verdict_Engine SHALL export `shouldFail(findings: Finding[], config: NecroConfig): boolean` that returns `true` when any finding has ConfidenceScore at or above `failOnMinConfidence` and a verdict at or above the `failOn` severity.
15. WHEN invoked with a `lineFilter?: Set<string>` parameter on `scan()`, THE Verdict_Engine SHALL check only occurrences whose `"file:line"` key appears in the filter set.
