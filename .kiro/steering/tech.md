# Tech stack and targets

## Stack

- **Language**: TypeScript throughout (Node 24).
- **Package manager**: pnpm workspaces (enable with `corepack enable`). Never use npm or yarn to install within this repo.
- **Monorepo packages**: `packages/core`, `packages/cli`, `packages/action`, `packages/mcp`.
- **App**: `apps/web` — Next.js (App Router), Tailwind CSS, deployed on Vercel Hobby.
- **Power**: `powers/link-necromancer`.
- **Tools**: `tools/census` (private workspace package `@link-necromancer/census`).

## Approved libraries

The libraries below are approved for use. Any dependency not listed here needs the user's approval before it is added.

| Purpose | Library |
|---|---|
| Markdown/MDX parsing | `unified`, `remark`, `remark-gfm` |
| HTML parsing | `rehype`, `parse5` |
| DOM + Readability | `linkedom` + `@mozilla/readability` |
| eTLD+1 | `tldts` |
| Word diff | `diff` |
| Property-based tests | `fast-check` |
| Unit/integration tests | `vitest` |
| HTTP mocking | `undici` `MockAgent` |
| GitHub API | `@octokit/rest`, `@octokit/graphql` |
| MCP server | MCP TypeScript SDK |

**Approved dev tooling**: TypeScript, ESLint, Prettier, `esbuild` (direct dev dependency of `packages/action` only, to bundle the Action).

## Testing approach

- **Vitest** for unit and integration tests.
- **fast-check** for property-based tests (minimum properties listed in `verdict-rules.md`).
- Integration tests run entirely offline using `undici` `MockAgent` and recorded fixtures under `fixtures/`.
- Never run live network calls in CI. The one opt-in smoke test requires `NECRO_LIVE=1` and is excluded from CI.
- CI runs lint, type-check, and tests on every push.

## Politeness and performance targets

These are targets to measure against, not claims.

| Target | Value |
|---|---|
| 500 links checked (séance off, warm network) | under 90 s |
| Séance overhead per link | ~4 s (Wayback pacing) |
| False "dead" rate on labelled set | under 2% |
| Global concurrency | 16 |
| Per-host concurrency | 2 |
| `web.archive.org` concurrency | 1, minimum 2 s gap, back off on 429 |
| Response body cap | 2 MB streamed |
| Per-request timeout | 10 s |
| Redirect hops limit | 10 |
| Retry on 403/429/5xx/timeout | up to 2 times, exponential backoff, `Retry-After` capped at 30 s |

## Secrets rule

`GITHUB_TOKEN` and any other secret stays in Vercel environment variables or GitHub repository secrets. No secret ever enters the repo or any file tracked by git.
