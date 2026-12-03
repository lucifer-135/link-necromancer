---
inclusion: fileMatch
fileMatchPattern: "packages/core/**"
---

# Security rules

## SSRF guard

Every outbound connection — before the initial request and before following each redirect hop — must pass the SSRF guard:

1. Resolve the hostname to its IP address(es).
2. Reject the connection if any resolved address falls in:
   - Private ranges: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`.
   - Loopback: `127.0.0.0/8`, `::1`.
   - Link-local: `169.254.0.0/16`, `fe80::/10`.
   - CGNAT: `100.64.0.0/10`.
   - Multicast: `224.0.0.0/4`, `ff00::/8`.
   - Metadata endpoint: `169.254.169.254` (also reject any hostname that resolves to it).
   - Reserved/experimental: `240.0.0.0/4`, `255.255.255.255`.
   - NAT64: `64:ff9b::/96` (RFC 6052 IPv4-embedded addresses — the lower 32 bits are an IPv4 address).
   - 6to4: `2002::/16` (RFC 3056 — the upper 32 bits after the prefix encode an IPv4 address).
   - IPv4-mapped IPv6 equivalents of the above (e.g. `::ffff:10.0.0.1`).
3. Reject non-http(s) schemes before any DNS resolution.
4. Limit redirect hops to 10; re-run the guard on the target of every hop.

The guard must be enforced in `packages/core` and inherited by all surfaces (CLI, Action, web API routes, MCP server). It is not optional and must not be bypassed in any code path.

## Never render fetched HTML

Fetched HTML is processed only as text or a parsed DOM inside the server. It is never sent to the browser as HTML to render. The séance drawer displays extracted plain text and a word-level diff — not raw page HTML.

This applies everywhere: web API routes, the séance drawer, MCP tool responses, CLI output.

## Secrets

- `GITHUB_TOKEN` and any other credential lives in Vercel environment variables or GitHub repository secrets.
- No secret, token, or key is ever written to a file tracked by git.
- The `.kiro/` directory is committed; it must never contain credentials.
- `.kiro/` must never appear in `.gitignore`.

## Supply chain

- Never add `minimumReleaseAgeExclude` entries or turn off other supply-chain checks; choose an older version of the package instead.
