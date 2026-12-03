---
inclusion: fileMatch
fileMatchPattern: "packages/core/**"
---

# Verdict rules

## Verdict table

| Verdict | SARIF severity | Reason codes | Meaning |
|---|---|---|---|
| `vampire` | error | `domain-available`, `domain-reregistered`, `parked`, `hostile-redirect`, `page-hijacked`, `namespace-available` | The domain is buyable now, changed owner after the link was added, is parked, redirects to an unrelated registrable domain that looks parked or like a marketplace, the page now shows gambling, adult, pharmacy or payday-loan spam that its archived copy did not have, or the GitHub owner name is free |
| `ghost` | warning | `http-404`, `http-410`, `dns-nxdomain`, `connection-refused` | The resource is gone |
| `zombie` | warning | `soft-404`, `redirect-to-root`, `content-drift`, `fragment-missing` | Answers 200 but dead inside: error page with status 200, deep link that now redirects to the home page, content that has drifted beyond the threshold since the link was added, or a `#fragment` whose anchor no longer exists |
| `wanderer` | note | `permanent-redirect`, `https-upgrade` | Moved permanently (301/308) on the same registrable domain, or http-to-https |
| `alive` | none | `ok` | Healthy |
| `unknown` | none | `http-403`, `http-429`, `http-999`, `http-5xx`, `timeout`, `tls-error`, `skipped` | Could not decide; never counted as dead |

## Precedence

When more than one verdict could apply to a URL, use the first that matches in this order:

1. `vampire`
2. `ghost`
3. `zombie`
4. `wanderer`
5. `alive`
6. `unknown` — only when no other verdict can be decided

## Links that are always `unknown/skipped`

- Non-http(s) schemes.
- Reserved names per RFC 2606/6761: `example.*`, `.test`, `.invalid`, `.localhost`, `localhost`.
- IP literals in private, loopback, link-local, CGNAT, multicast, or metadata address ranges.
- URLs matched by the `ignoreUrls` config list.

## Anti-goals (classifier must never do these)

- Return `ghost` or `vampire` when the only signal is 403, 429, 999, 5xx, or timeout. These must be `unknown`.
- Return `alive` when a re-registration signal is confirmed and the séance shows drift ≥ 0.8.
- Auto-apply a fix with confidence below `fix.minConfidence` (default 0.9).
- Rewrite any link to point at a Vampire domain.

## Key thresholds (starting values; calibrate against labelled set)

| Parameter | Default | Notes |
|---|---|---|
| `seance.driftThreshold` | 0.6 | Jaccard drift at or above this gives `zombie/content-drift` |
| `fix.minConfidence` | 0.9 | Minimum confidence for auto-apply |
| `failOnMinConfidence` | 0.8 | Minimum confidence for a finding to trigger CI failure |
| `seance.maxLinks` | 100 (CLI/Action), 25 (web) | Links over budget are reported without a drift check |
| Soft-404 Jaccard threshold | 0.9 | Main-text similarity between the page and a sibling 404 probe |
| `domain-reregistered` verified confidence | 0.9 | When séance drift ≥ 0.8 or parked check matches |
| `domain-reregistered` unverified confidence | 0.6 | When séance did not run; marked `unverified` in reports |
| `page-hijacked` | drift ≥ 0.8, confidence 0.9 | The live page strongly matches one spam category (several distinct terms, one in the title or the start of the text) and the archived copy does not |

## Required property-based tests (minimum)

- URL normalization is idempotent and equal URLs normalize equally.
- The SSRF guard rejects every generated address in private, loopback, link-local, CGNAT, multicast, and metadata ranges (IPv4 and IPv6).
- The classifier never returns `ghost` or `vampire` for a response whose only signal is 403, 429, 999, 5xx, or timeout.
- Patching: bytes outside replaced URL ranges are unchanged; patching is idempotent; re-extracting a patched file finds the new URL at the expected position.
- Shingle Jaccard is symmetric, within [0, 1], and equals 1 for identical text.
