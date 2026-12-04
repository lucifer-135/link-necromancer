# Design: Then and Now (`apps/web`)

## Overview

`apps/web` is a Next.js App Router app on Vercel Hobby with three server routes and two pages. The server does all network work through `packages/core` and the web-owned port wiring. The browser orchestrates batches, keeps scan state, applies séance results, builds the then-and-now view model and builds exports. Fetched HTML never leaves the server: routes return `Finding`, `SeanceResult` and archive facts, whose page content is plain text.

The screen has one idea. For the selected link, the comparison shows the then side (archived text, or what `links.lock` recorded) beside the now side (live text, or a plain statement of what took its place), a date line of proven moments under it, and a compact ledger of every finding beside it.

```mermaid
sequenceDiagram
    participant B as Browser
    participant P as POST /api/plan
    participant C as POST /api/check
    participant S as GET /api/seance
    participant G as GitHub (REST, GraphQL, raw)
    participant W as Open web + RDAP + Wayback
    B->>P: { repoUrl }
    P->>G: repo, branch SHA, tree, raw files, links.lock, batched blame (date + commit)
    P-->>B: PlanResponse (targets + tags + scan token + commits)
    B->>B: ledger lists every target as pending
    par check lane: up to 4 batches deciding (≤20 targets each, ≤4 undecided per host across them); a slot frees when its last target is decided, the request stays open for fix events; ≤6 requests open per scan (10 over HTTP/2 or HTTP/3), one place kept for the row on screen
        B->>C: { scanToken, targets }
        C->>W: core checkUrls + resurrect (SSRF-guarded)
        C-->>B: NDJSON finding (+checkedAt) / fixes / unchecked / done (read to the end)
    and recall lane: 1 automatic + 1 for the row on screen (selected by the user or followed by the page)
        B->>S: ?url&date&key&scan&tag&want=both|then
        S->>W: core runSeance or then-only recall; newest capture lookup (address without #fragment)
        S-->>B: RecallResponse
        B->>B: core applySeance (both), buildComparison, re-place row
    end
```

## Module layout

```
apps/web/
  package.json  next.config.ts  tsconfig.json  vitest.config.ts  postcss.config.mjs
  proxy.ts                      CSP nonce and security headers (Next.js 16 name for middleware)
  instrumentation.ts            startup warning when scans are off
  app/
    layout.tsx  globals.css  theme.css (Tailwind @theme tokens)  fonts.ts (next/font/local)
    fonts/                      Jacquard24, AtkinsonHyperlegible, IMFellDoublePica woff2 (Latin subset) + OFL licence texts
    page.tsx                    landing: name, pitch, RepoForm, then the featured saved comparison
    scan/[owner]/[repo]/page.tsx
    api/plan/route.ts  api/check/route.ts  api/seance/route.ts   thin wiring only
  components/
    RepoForm.tsx  ScanScreen.tsx  ScanSteps.tsx  Ledger.tsx  LedgerRow.tsx  CounterBar.tsx  Filters.tsx  Progress.tsx
    Comparison.tsx  TextSide.tsx  NowStatement.tsx  DateLine.tsx  EvidenceList.tsx
    StateNotice.tsx  ExportMenu.tsx  ActionInstall.tsx  ShortcutHelp.tsx  buttons.ts
    icons/VerdictIcon.tsx
  lib/
    config.ts                   WEB_CONFIG, LIMITS
    server-config.ts            env reading, secret checks, HKDF key derivation
    api-types.ts                PlanResponse, PlanTarget, CheckEvent, RecallResponse (types only)
    repo-url.ts  wire.ts  scan-token.ts  rate-limit.ts
    http/guard.ts  http/errors.ts
    ports/api-fetch.ts  ports/raw.ts  ports/github-plan.ts  ports/blame.ts  ports/index.ts
    server/plan.ts  server/check.ts  server/seance.ts  server/then-recall.ts
    compare/align.ts  compare/now-statement.ts  compare/timeline.ts  compare/archive-facts.ts
    compare/comparison.ts  compare/unbreakable.ts  compare/excerpt.ts (landing excerpts)
    scan/batches.ts  scan/recall-queue.ts  scan/state.ts  scan/selectors.ts  scan/ndjson.ts
    scan/api-client.ts  scan/controller.ts  scan/demo.ts  scan/export.ts
    ui/safe-href.ts  ui/reasons.ts  ui/focus.ts  ui/shortcuts.ts
  demo/saved-scan.json          saved result for the demo repository
  demo/featured.json            the landing page's featured link (one real link, saved)
  scripts/save-demo.ts          regenerates the saved result (NECRO_LIVE=1 only)
  scripts/save-featured.ts      saves the featured link with the hosted code path (NECRO_LIVE=1 only)
  tests/                        mirrors lib/ and components/
fixtures/web/                   recorded GitHub, raw, RDAP, CDX, capture and page responses
```

No file, component, route or CSS class is named after tombstones, graves or graveyards. The folder name `web-graveyard` exists only under `.kiro/specs/`.

## Core API used

Names are from `.kiro/specs/core-engine/design.md` and `packages/core/src`. Items marked † are not exported from `src/index.ts` yet; see Core changes needed.

| Use | Core API |
|---|---|
| Plan: extraction | `extractUrls(content: Buffer, filePath: string, blame: BlameProvider, config: NecroConfig): Promise<Occurrence[]>` |
| Check | `checkUrls(targets: CheckTarget[], options: CheckOptions, ports: Ports, runtime?: Runtime): Promise<Finding[]>` with `{ seance: { enabled: false } }` |
| Fixes | `resurrect(finding, ports, config, options?: ResurrectOptions): Promise<FixCandidate[]>` with `{ scheduler, signal }` (source signature, `src/resurrect/index.ts`) |
| Production ports | `createHttpClient`, `createDnsResolver`, `createRdapClient`, `createWaybackClient`, `createGitHubClient` † (`src/ports/*-impl.ts`) |
| Raw reads | `guardedFetch(url, options, { http, dns }, scheduler, maxHops)` † (`src/check/ssrf.ts`) |
| Séance (both sides) | `runSeance(url, linkedAt, ports, config: SeanceConfig, runtime?): Promise<SeanceResult>` |
| Then-only recall | `ports.wayback.cdxQuery`, `ports.wayback.fetchCapture`, `extractMainText(html)` † (`src/seance/readability.ts`) |
| Apply séance (browser) | `applySeance(finding, seanceResult, config): Finding` † browser-safe entry |
| Exports (browser) | `formatReport(findings, format: ReportFormat, config, fileContents?)` † browser-safe entry |
| Config | `resolveConfig`, `NecroConfig`, `SeanceConfig`, `ReportFormat`, `NecroError` |
| Types | `Verdict`, `ReasonCode`, `VERDICT_PRECEDENCE`, `compareVerdicts`, `Finding`, `Occurrence`, `Evidence`, `SeanceEvidence`, `FixCandidate`, `FixSource`, `SeanceResult`, `Ports`, `BlameProvider`, `GitHubClient`, `TreeEntry`, `WaybackClient`, `CdxQueryOptions`, `CdxCapture`, `CaptureResponse`, `RateLimitedError`, `HttpClient` |
| Runtime | `Runtime { cache?, scheduler?, signal? }`, `Scheduler` †, `InMemoryCache` † |

`lib/ports/index.ts` builds one `Ports` per request: `http = createHttpClient()`, `dns = createDnsResolver()`, `rdap = createRdapClient({ http, dns, scheduler })`, `wayback = createWaybackClient({ http, dns })` (process-wide Wayback slot), `github = createGitHubClient({ token, fetch: apiFetch })`, and `blame` = the prefetched provider (plan) or one returning `null` (check, séance). Wayback calls are never wrapped in `scheduler.run('web.archive.org')`: the production client already takes the single Wayback slot, and wrapping it deadlocks.

```ts
// lib/config.ts
export const WEB_CONFIG: NecroConfig = { seance: { enabled: true, driftThreshold: 0.6, maxLinks: 25 } };
export const LIMITS = {
  maxFiles: 300, maxFileBytes: 1_048_576, maxTotalBytes: 31_457_280, maxTargets: 1000, maxOccurrences: 5000,
  lockMaxBytes: 2_097_152, batchSize: 20, perHostPerBatch: 4, recallAuto: 25,
  planDeadlineMs: 150_000, checkDeadlineMs: 120_000, fixDeadlineMs: 200_000,
  recallDeadlineMs: 60_000, demoRecallMs: 20_000, demoPlanMs: 10_000, demoFirstFindingMs: 20_000,
  tokenTtlMs: 1_800_000, githubReserve: 500, textCap: 20_000,
  align: { maxChars: 60_000, timeoutMs: 400, absorbSameWords: 2 },
  rate: { plan: [3, 600_000], check: [160, 600_000], seance: [90, 600_000] },
} as const;
```

Each route sets `export const runtime = 'nodejs'` and `export const maxDuration = 300`.

## Server configuration and secret (`lib/server-config.ts`)

```ts
type Missing = 'NECRO_SERVER_SECRET' | 'GITHUB_TOKEN';
export type ServerConfig =
  | { ok: true; githubToken: string; keys: { token: Buffer; tag: Buffer }; demoRepo: string }
  | { ok: false; missing: Missing[]; message: string; logMessage: string };
export const SCANS_OFF_MESSAGE = 'Scans are off on this server. You can still open the demo scan.';
export function loadServerConfig(env: Record<string, string | undefined>): ServerConfig; // memoised per process
export function deriveKeys(secret: string): { token: Buffer; tag: Buffer };
```

- `deriveKeys` uses `node:crypto` `hkdfSync('sha256', secret, 'link-necromancer/web', label, 32)` with label `scan-token/v1` for the token key and `target-tag/v1` for the tag key. Distinct labels mean a tag can never verify as a token.
- `NECRO_SERVER_SECRET` shorter than 32 characters counts as missing. The README says to generate it with `openssl rand -base64 48`, store it only in Vercel environment variables, and that rotating it ends every open scan (tokens live 30 min).
- `message` is `SCANS_OFF_MESSAGE`, "Scans are off on this server. You can still open the demo scan." It is for visitors and names no variable and no value.
- `logMessage` is `Scans are off: this server has no <names joined by " or "> set. See apps/web/README.md.` It names variables, never values, and goes to the server log only.
- The guard returns `503 misconfigured` with `message` on all three routes before any other work. Server components call `loadServerConfig(process.env)` and pass only `{ scansEnabled, message }` to `RepoForm`, which disables "Scan" and shows the message.
- `instrumentation.ts` `register()` calls `loadServerConfig` once and logs `console.warn(logMessage)` when `ok` is false.

## Wire types (`lib/wire.ts`)

JSON turns `Date` into strings. The codec revives exactly the core `Date` fields: `Occurrence.linkedAt` and `Evidence.rdapRegistrationDate`.

```ts
export type Wire<T> = T extends Date ? string
  : T extends readonly (infer U)[] ? Wire<U>[]
  : T extends object ? { [K in keyof T]: Wire<T[K]> } : T;
export type WireFinding = Wire<Finding>;
export type WireOccurrence = Wire<Occurrence>;
export type WireSeanceResult = Wire<SeanceResult>;
export function encodeFinding(f: Finding): WireFinding;
export function decodeFinding(w: WireFinding): Finding;
export function decodeOccurrence(w: WireOccurrence): Occurrence;
export function findingKey(canonicalUrl: string, fragment: string | undefined): string; // canonicalUrl + '#' + (fragment ?? '')
```

## Routes

Request, response and event types below live in `lib/api-types.ts` so the server, browser and compare modules share them. Handlers are built by factories in `lib/server/*.ts` taking `{ ports, github, raw, limiter, config, now }`, so tests inject fakes; `route.ts` files only wire production dependencies. Every handler first runs `lib/http/guard.ts`: method (405), `Content-Type: application/json` for POST (415), `Origin` equal to the app origin when present (403), body size (400), server config `ok` (503 `misconfigured`), then the rate limiter (429). Client IP is `x-real-ip` (set by Vercel), else the first `x-forwarded-for` entry, else the shared key `unknown`.

### `POST /api/plan`

```ts
interface PlanRequest  { repoUrl: string }                       // body ≤ 2 KB
interface PlanTarget   { key: string; url: string; linkedAt?: string; hostKey: string; tag: string; lock?: LockView }
interface PlanResponse {
  scanToken: string; expiresAt: string;
  repo: { owner: string; repo: string; ref: string; commitSha: string };
  files: { path: string; occurrences: number }[];
  occurrences: WireOccurrence[];
  commits: Record<string, string>;      // "file:line" → blamed commit oid, only for lines with a URL
  targets: PlanTarget[];
  lock: 'absent' | 'valid' | 'invalid' | 'unsupported';   // 'unsupported' until unbreakable-links lands
  limits: { filesOverCap: number; filesTooLarge: number; targetsOverCap: number;
            occurrencesOverCap: number; filesWithoutBlame: number; treeTruncated: boolean };
}
```

Steps, under one 150 s deadline:

1. `parseRepoUrl(repoUrl)` returns `{ owner, repo }` or throws `400 invalid-repo-url`. Owner matches `^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$`; repo matches `^[A-Za-z0-9._-]{1,100}$` and is not `.` or `..`; host is `github.com` or `www.github.com`.
2. Check the GitHub budget (`x-ratelimit-remaining` from the last response, refreshed via `GET /rate_limit` when older than 60 s). Below 500 REST requests or GraphQL points: `503 github-budget` with `Retry-After` from the reset time.
3. `repos.get`: 404 or `private: true` gives `404 repo-not-found`. Read `default_branch`.
4. `repos.getBranch` gives the commit SHA. `git.getTree(sha, recursive)` gives blobs with `size` and mode; `truncated` is reported.
5. Scannable files: extensions `.md .mdx .markdown .html .htm .txt .rst .adoc`, and any file named `package.json`; skip paths containing `node_modules/`, symlinks (mode `120000`) and submodules; skip blobs over 1 MB; order and cap per Requirement 2.4–2.5.
6. Read each file with `lib/ports/raw.ts`: `https://raw.githubusercontent.com/<owner>/<repo>/<sha>/<encoded path>`, host checked before the call, then core `guardedFetch(url, { method: 'GET', redirect: 'manual' }, { http, dns }, scheduler, 0)` so no redirect is followed; concurrency 8; stop adding files past 30 MB total.
7. Files whose bytes match `/https?:/i` need blame. `ports/blame.ts` sends one aliased GraphQL query per 5 files (`blame(path) { ranges { startingLine endingLine commit { oid authoredDate } } }`), concurrency 6 (never more than 30 files in flight, the same bound as the earlier 10 × 3), 20 s per query, 60 s overall. Blame is most of the planning time: a live plan of a 79-file repository took 24 s, of which the three REST calls took 1.6 s and the 79 raw reads 3.2 s. GitHub appears to answer the aliased fields of one query one after another, so smaller queries side by side finish sooner and stay further from the 20 s cut-off. The `links.lock` read runs beside blame. Failed files count toward `filesWithoutBlame`. The prefetched `BlameProvider.getLinkedAt` returns `authoredDate`; the plan keeps `oid` aside for `commits`.
8. For each file, `extractUrls(bytes, path, prefetchedBlame, WEB_CONFIG)`. Extraction errors skip the file.
9. Group occurrences by `findingKey`. Keep the first 1,000 keys in file order, then cap occurrences at 5,000. A target's `url` is its first occurrence's `url`; `linkedAt` is the earliest known `linkedAt`; `hostKey` is `tldts.getDomain(hostname) ?? hostname`.
10. `links.lock` handling is in the unbreakable-links section; until it lands the route sets `lock: 'unsupported'` and reads nothing.
11. Sign the scan token and one tag per target, then respond.

### `POST /api/check`

```ts
interface CheckRequest { scanToken: string; targets: { key: string; url: string; linkedAt?: string; tag: string }[] } // ≤ 32 KB, ≤ 20
type CheckEvent =
  | { type: 'finding'; key: string; finding: WireFinding; checkedAt: string }
  | { type: 'fixes'; key: string; fixes: FixCandidate[] }
  | { type: 'unchecked'; key: string; reason: 'time-limit' }
  | { type: 'fix-timeout'; key: string }
  | { type: 'done' };
```

Response: `200`, `Content-Type: application/x-ndjson`, one `CheckEvent` per line, streamed with a `ReadableStream`.

1. Verify the token (401 `bad-token`, `expired-token`) and every tag (401 `bad-tag`); validate sizes and `linkedAt` (400).
2. Build one `Runtime`: `new Scheduler()`, `new InMemoryCache()`, `signal = AbortSignal.any([request.signal, AbortSignal.timeout(fixDeadlineMs)])`. A second signal stops deciding at 120 s.
3. For each target, call `checkUrls([{ url, linkedAt }], { seance: { enabled: false } }, ports, runtime)`, so each finding streams as soon as it settles while the shared scheduler and cache keep the core politeness limits. Set `finding.occurrences = []` before streaming; the browser owns occurrences. `checkedAt` is the server's ISO time when the call settled.
4. When a finding settles with verdict `vampire`, `ghost`, `zombie` or `wanderer` and no `fixes`, run `resurrect(finding, ports, WEB_CONFIG, { scheduler, signal })` and stream a `fixes` event.
5. At 120 s, stream `unchecked` for every undecided target; at 200 s, `fix-timeout` for every pending resurrection; then `done`. A rejected `checkUrls` call also yields `unchecked`; the server never invents a verdict.

### `GET /api/seance` (recall)

Query: `url`, `date` (ISO `linkedAt`), `key`, `scan` (token), `tag`, `want` (`both` | `then`). The tag binds `key`, `url` and `date`. `want` only selects the cheaper path for pages that do not answer 200; it changes no trust decision.

```ts
type ThenRecall = { ran: false } | { ran: true; snapshotTimestamp: string; snapshotUrl: string; archiveText: string };
interface RecallResponse {
  key: string; want: 'both' | 'then';
  seance?: WireSeanceResult;                 // want=both
  then?: ThenRecall;                         // want=then
  archive: { status: 'ok'; newest?: { timestamp: string; status: number } } | { status: 'unavailable' };
  lockEstimate?: number;                     // unbreakable-links only
  reason?: 'archive-unavailable';
}
```

1. `want=both`: `runSeance(url, new Date(date), ports, WEB_CONFIG.seance, { signal })`.
2. `want=then`: `lib/server/then-recall.ts`: `ports.wayback.cdxQuery(url, { statusFilter: [200], nearDate, windowDays: 365, sort: 'closest', limit: 1 })`, then `fetchCapture(timestamp, url)` and `extractMainText(body)`. No live fetch.
3. Both modes then run `ports.wayback.cdxQuery(url, { sort: 'newest', limit: 1 })` with no status filter and no date window. Success with no rows sets `archive: { status: 'ok' }` with no `newest`; any error or `RateLimitedError` sets `status: 'unavailable'`.
4. All work shares one signal: 60 s deadline joined to `request.signal`. An abort or Wayback failure in step 1 or 2 responds `200` with `seance: { ran: false }` or `then: { ran: false }`, `archive: { status: 'unavailable' }` and `reason: 'archive-unavailable'`, so the queue keeps moving.

Steps 1–3 pass the URL without its `#fragment` (the tag still binds the URL as planned): the archive stores pages, so a query with the fragment finds nothing and a fragment link would never get a "Last archived" date.

## Scan token and target tags (`lib/scan-token.ts`)

```ts
interface TokenPayload { v: 1; sid: string; o: string; r: string; sha: string; exp: number }
export function signToken(p: TokenPayload, key: Buffer): string;          // base64url(json) + '.' + base64url(HMAC-SHA256)
export function verifyToken(t: string, key: Buffer, now: number): TokenPayload | 'bad' | 'expired';
export function tagTarget(sid: string, key: string, url: string, linkedAt: string | undefined, tagKey: Buffer): string;
export function verifyTag(sid: string, key: string, url: string, linkedAt: string | undefined, tag: string, tagKey: Buffer): boolean; // timingSafeEqual
```

Tags are the first 16 bytes of `HMAC(tagKey, 'tag\nv1\n' + sid + '\n' + key + '\n' + url + '\n' + (linkedAt ?? ''))`. Routes are stateless, so tokens and tags work across Vercel instances; only rate limits are per instance.

## Abuse controls

| Threat | Control |
|---|---|
| Using `/api/check` or `/api/seance` as an open checker or proxy | Only URLs from a plan of a public GitHub repo are accepted, proven by tags; tokens expire after 30 min |
| Scan flooding | 3 plans per IP per 10 min; check 160 and séance 90 requests per IP per 10 min; sliding-window log per key in a `Map` capped at 10,000 keys (oldest evicted) |
| Draining the GitHub token | Blame batched 10 files per query and only for files with URLs; raw files via `raw.githubusercontent.com`; 500-unit reserve gives `503 github-budget` |
| Large or slow repos | 300 files, 1 MB per file, 30 MB total, 2 MB lock, 1,000 targets, 5,000 occurrences, 150 s plan deadline |
| Hammering one host through a crafted repo | ≤ 4 targets per host per batch and ≤ 4 undecided targets per host across the (at most 4) deciding batches, core per-host concurrency 2 per request, identifying `User-Agent` |
| Hammering the Wayback Machine | At most 2 recalls per scan in flight (1 automatic, 1 for the row on screen), 25 automatic per scan, core Wayback slot per instance (1 at a time, 2 s gap, back-off on 429). Fix searches that stay open after their batch is decided go through the same slot, and a scan has at most 6 requests open (10 over HTTP/2 or HTTP/3), so freeing deciding slots early adds no Wayback traffic and no check requests; the 160 / 90 per-IP limits are unchanged |
| Oversized or malformed bodies | Size caps before parsing; hand-written guards (no schema library) |
| Cross-site use | `Origin` check on all routes |
| Information leaks | Errors are `{ code, message }` only; secrets never logged; `Cache-Control: no-store` |
| ReDoS through repo config | Repo `necromancer.config.json` is ignored in v1 |

Residual risk: rate limits are per instance, so the effective limit grows with warm instances. Accepted for v1.

## SSRF and content safety

- Link checks, soft-404 probes, resurrection and séance live fetches run inside core through `guardedFetch` and the production `HttpClient` with pinned, guard-approved IPs. RDAP and Wayback use the core production clients.
- `lib/ports/raw.ts` refuses any host but `raw.githubusercontent.com` and calls `guardedFetch` with `maxHops = 0`.
- `lib/ports/api-fetch.ts` is the `fetch` given to Octokit and `createGitHubClient`: it throws unless the URL starts with `https://api.github.com/`, applies a 20 s timeout, and records `x-ratelimit-remaining` and `x-ratelimit-reset` per resource (`core`, `graphql`).
- Rendering is React text nodes only. ESLint `no-restricted-syntax` bans `dangerouslySetInnerHTML` and assignments to `innerHTML`/`outerHTML` in `apps/web`. `safeHref(url, { verdict, hostile })` returns a string only for parsed `http:`/`https:` URLs and `null` for a `vampire` verdict or a hostile final host; components then render text plus "Copy".
- The now side never shows text of a `parked` or `hostile-redirect` page; `buildComparison` drops `liveText` for those reasons.
- `proxy.ts` sets the CSP from Requirement 11.6 with a per-request nonce, plus `Referrer-Policy`, `X-Content-Type-Options`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()`. Fonts are self-hosted, so `font-src 'self'`.

## Then-and-now model (`lib/compare/`)

All modules here are pure, run in the browser and in server components, and import only browser-safe core types.

### Alignment (`align.ts`)

```ts
export type Run = { text: string; change: 'same' | 'removed' | 'added' };
export type Alignment = { status: 'aligned'; then: Run[]; now: Run[] } | { status: 'too-different' };
export function alignTexts(thenText: string, nowText: string, limits = LIMITS.align): Alignment;
```

Uses `diffWordsWithSpace` from `diff` with `{ timeout: 400, maxEditLength }`. It returns `too-different` when either text exceeds 60,000 characters or the diff gives up. The then side gets `same` and `removed` runs; the now side gets `same` and `added` runs. A `same` run of at most 2 words between two changes is absorbed into the change on both sides, so marks read as passages rather than scattered words. Adjacent runs of one kind are merged. `SeanceEvidence.wordDiff` is not parsed; it stays in exports.

### Now statements (`now-statement.ts`)

```ts
export interface EvidenceLine { label: string; value: string; href: string | null }
export interface NowStatement { headline: string; evidence: EvidenceLine[]; showsText: boolean }
export const NOW_STATEMENTS: Record<ReasonCode, (f: Finding) => NowStatement>;
```

`Record<ReasonCode, …>` makes a missing code a compile error.

| Reason | Headline | Evidence shown | Text shown |
|---|---|---|---|
| `domain-available` | "Nothing. The domain `<host>` is not registered; anyone can buy it." | DNS result, RDAP lookup | no |
| `domain-reregistered` | "A different site. `<host>` was registered again on `<date>`, after this link was added." | RDAP date, drift | yes |
| `parked` | "A parking page. `<host>` shows a domain-parking page." | parking NS, page signature | no |
| `hostile-redirect` | "A different site. The link now sends visitors to `<final host>`." | redirect chain as text | no |
| `http-404` | "Nothing. The server answers 404 Not Found." | status, redirect chain | no |
| `http-410` | "Nothing. The server answers 410 Gone: the page was removed on purpose." | status | no |
| `dns-nxdomain` | "Nothing. The name `<host>` no longer exists in DNS." | DNS result | no |
| `connection-refused` | "Nothing. The server at `<host>` refuses connections." | — | no |
| `soft-404` | "An error page that answers 200 OK." | probe status, similarity | yes |
| `redirect-to-root` | "The home page. This deep link now lands on `<final URL>`." | redirect chain | yes |
| `content-drift` | "The page is still there, but its text has changed." | drift with 0.6 / 0.8 marks | yes |
| `fragment-missing` | "The page is there, but the section `#<fragment>` is gone." | status | yes |
| `permanent-redirect`, `https-upgrade` | "The page moved to `<final URL>`." | redirect chain | yes |
| `ok` | "The page still answers." | status | yes |
| `http-403`, `http-429`, `http-999`, `http-5xx`, `timeout`, `tls-error` | "Could not read the page now (`<cause>`). This does not mean it is gone." | status | no |
| `skipped` | "Not checked: `<private address, reserved name or unsupported scheme>`." | SSRF rejection | no |

`page-hijacked` ("A different site. The page now shows `<category in words>` that the archived copy did not have.", redirect chain and drift, no text) adds `NowStatement.quote` unless the category is `adult`: `livePageQuote(liveText)` (the recall's live text, else the finding's séance) removes `\p{Cf}`, turns `\p{Cc}` into spaces, folds white space and keeps at most 14 words and 120 characters, cut at a word; when the page goes on it ends at the last clause mark from the seventh word on (a trailing comma, colon or semicolon dropped), else with "…". `NowStatementView` renders it after the headline as one text node in “ ”, never a link.

Plain-language reason labels for the header and ledger ("domain changed hands", "page gone", …) live in `lib/ui/reasons.ts` as `Record<ReasonCode, string>`.

### Date line (`timeline.ts`)

```ts
export type MomentKind = 'linked' | 'last-archived' | 'domain-changed' | 'checked';
export interface Moment { kind: MomentKind; date: string /* YYYY-MM-DD, UTC */; label: string; source: string }
export interface MomentGroup { date: string; moments: Moment[]; offsetPct: number }
export interface TimelineInput {
  linkedAt?: Date; linkedCommit?: string; lockWrittenAt?: string;
  newestCapture?: { timestamp: string; status: number };
  finding: Finding; checkedAt?: string; provenance: Provenance;
}
export function buildTimeline(i: TimelineInput): MomentGroup[];
```

| Moment | Source value | Label / source text |
|---|---|---|
| `linked` | `linkedAt`, else `lockWrittenAt` | "Linked" / "git blame, commit `abc1234`" or "links.lock" |
| `last-archived` | `newestCapture` | "Last archived" (+ " (status 404)" when not 200) / "Wayback Machine" |
| `domain-changed` | `finding.evidence.rdapRegistrationDate`, only when `finding.reRegistrationSignal` | "Domain changed hands" / "RDAP registration date" |
| `checked` | `checkedAt` | "Today" (live) or "Checked `<date>`" (saved) / "Link Necromancer check" |

A moment whose source value is absent is omitted. Groups are sorted by date and merged by day. `offsetPct` is proportional to time between the first and last group, then spread so neighbours are at least 12% apart; with one group it is 0. Rendered as `<ol>` of `<li><time dateTime>`; the line itself is a CSS border.

### Archive facts (`archive-facts.ts`)

```ts
export function noArchiveRecord(f: Finding, archive: RecallResponse['archive'] | undefined, coreFlag?: boolean): boolean;
```

True only when the verdict is dead and either the core flag (unbreakable-links) is true or `archive.status === 'ok'` with no `newest`. False when the archive is unavailable, unknown, or the verdict is `wanderer`, `alive` or `unknown`. This mirrors the core rule; when core exports its own flag the web uses it and keeps this function as the fallback.

### Comparison (`comparison.ts`)

```ts
export type Provenance = { source: 'live' } | { source: 'saved'; savedAt: string };
export type ThenSide =
  | { kind: 'text'; capturedAt: string; snapshotUrl: string; text: string }
  | { kind: 'lock'; lock: LockView; estimate?: number }
  | { kind: 'fetching' }
  | { kind: 'missing'; why: 'no-date' | 'no-capture-near-date' | 'no-record' | 'archive-unavailable' | 'over-budget' | 'not-yet' };
export type NowSide =
  | { kind: 'text'; checkedAt: string; text: string; statement: NowStatement }
  | { kind: 'statement'; checkedAt?: string; statement: NowStatement }
  | { kind: 'fetching'; statement: NowStatement };
export interface Comparison {
  key: string;
  header: { verdict: Verdict; reason: string; confidence: number; sentence: string;
            runsCode?: string; unverified: boolean; changedFrom?: Verdict; provenance: Provenance };
  then: ThenSide; now: NowSide; alignment?: Alignment;
  timeline: MomentGroup[]; evidence: EvidenceLine[]; fixes: FixCandidate[];
}
export interface ComparisonInput {        // lib/scan/state.ts Entry satisfies this structurally
  key: string; finding: Finding; checkedAt?: string; provenance: Provenance; previousVerdict?: Verdict;
  recall?: RecallResponse; recallStatus: 'none' | 'queued' | 'running' | 'done' | 'failed'; overBudget: boolean;
}
export type PlanView = Pick<PlanResponse, 'occurrences' | 'commits' | 'targets'>;
export function buildComparison(input: ComparisonInput, plan: PlanView): Comparison;
```

- `sentence`: "`<file>` line `<line>` linked this page on `<d Month yyyy>` (commit `<oid7>`)." using the occurrence whose `linkedAt` is earliest; without a date: "`<file>` line `<line>` links this page; the date it was added is unknown."
- Then side: `seance.evidence.archiveText` or `then.archiveText` → `text`; `ran: false` → `missing`, refined to `no-record` when `noArchiveRecord` holds; lock entry with no archive text → `lock`.
- Now side: `text` when the statement's `showsText` and `seance.evidence.liveText` is present; else `statement`; `fetching` while a both-sides recall runs.
- `alignment` only when both sides are `text`.

## Browser scan flow

### State (`lib/scan/state.ts`)

```ts
type RecallState =
  | { status: 'none' | 'queued' | 'running' }
  | { status: 'done'; response: RecallResponse; provenance: Provenance }
  | { status: 'failed' };
interface Entry { key: string; finding: Finding; checkedAt: string; provenance: Provenance; recall: RecallState;
                  fixes: 'pending' | 'done' | 'timeout'; previousVerdict?: Verdict }
type Phase = 'idle' | 'planning' | 'checking' | 'recalling' | 'done' | 'cancelled' | 'error' | 'rate-limited';
interface ScanState {
  phase: Phase; plan?: PlanResponse; entries: Map<string, Entry>;
  unchecked: Map<string, 'time-limit' | 'request-failed'>; pending: Set<string>;
  selected?: string; autoSelected: boolean; selectedBy?: 'auto' | 'user'; autoRecalls: number;
  error?: { code: string; message: string; retryAfterS?: number };
  savedBanner?: { savedAt: string; commitSha: string };
}
type ScanEvent = PlanStarted | PlanReady | FindingReceived | FixesReceived | FixTimeout | Unchecked
  | RecallQueued | RecallStarted | RecallDone | RecallFailed | Selected | Cancelled | Failed | RateLimited | SavedLoaded;
export function scanReducer(s: ScanState, e: ScanEvent): ScanState;
```

Merge rules: a live finding replaces a saved one for the same key; a saved one never replaces a live one; a repeated identical event is a no-op. `RecallDone` with `want=both` and `seance.ran` calls core `applySeance(finding, seance, WEB_CONFIG)` and records `previousVerdict` when the verdict changes. Until a `Selected` event, `FindingReceived`, `RecallDone` and `SavedLoaded` set `selected` to the top ledger row whenever that row is decided and not `alive`, so the comparison follows the most severe finding; `Selected` always wins, sets `selectedBy: 'user'` and ends the following. A `RecallDone` that raises a verdict to `vampire` (with `previousVerdict`) selects that row when the user has not selected one, and the following does not move away from it. `RecallStarted` with `auto: true` counts toward `autoRecalls`, the 25-recall budget, and toward `autoGhostRecalls` when the finding is a ghost.

### Selectors (`lib/scan/selectors.ts`)

`ledgerRows(state, filters)` returns rows in the order of Requirement 4.2 (`LEDGER_ORDER = ['vampire','ghost','zombie','wanderer','unknown','alive']`, runs-code first within a verdict, confidence desc, first `file:line`; unchecked rows with `unknown`; pending rows last). `counters(state)`, `filtersFromQuery(search)` and `filtersToQuery(filters)` cover the header and query string (`v`, `file`, `link`).

### Recall queue (`lib/scan/recall-queue.ts`)

```ts
export function recallMode(f: Finding): 'both' | 'then';                // 'both' iff evidence.httpStatus === 200
export function pickRecalls(entries: Map<string, Entry>, targets: PlanTarget[], budget: number, accept?: (e: Entry) => boolean): string[];
export function nextRecall(queue: string[], selected: string | undefined, entries: Map<string, Entry>): string | undefined;
```

`pickRecalls` returns at most `budget` eligible keys (target has `linkedAt`, recall `none` or `queued`, `accept` passes) by `recallGroup` (0: zombie or `reRegistrationSignal`, not a ghost; 1: vampire; 2: ghost; 3: the rest), then ledger verdict order, runs-code, `reRegistrationSignal` desc, `linkedAt` asc, key. `acceptWhileChecking(autoGhostRecalls)` accepts groups 0 and 1, and group 2 while `autoGhostRecalls < LIMITS.recallGhostsWhileChecking` (10). `nextRecall` returns the selected key first when its recall is `none` or `queued`, outside the budget.

### Controller (`lib/scan/controller.ts`)

`runScan({ owner, repo, api, dispatch, getState, signal, demo })`:

1. Plan, with the 10 s demo timer (Requirement 13.3).
2. Two lanes run side by side until both are empty.
3. Check lane: a queue of pending targets in plan order. Up to `CHECK_CONCURRENCY = 4` batches decide at once. A batch takes targets in queue order, at most 20, skipping a target whose host key already has 4 undecided targets in flight or in the batch; a target's host slot frees when its `finding` or `unchecked` event arrives, and the batch's slot frees once every target in it has one, while the request stays open for its `fixes` and `fix-timeout` events. Check and recall requests open at once never exceed `ctx.maxOpenRequests`: `openRequestLimit(nextHopProtocol)` is `MAX_OPEN_REQUESTS = 6` (a browser's connections per origin over HTTP/1.1) or 10 over `h2`/`h3`. One place is kept for the recall of the row on screen; checks and the automatic recall share the rest. The scan is done only when every check stream has ended. A new batch waits until it can be as large as the queue allows (the sum over hosts of `min(4, queued)`, capped at 20), unless no batch runs, so requests are not split into small pieces and the request count stays near targets ÷ 20. Each batch reads NDJSON with `lib/scan/ndjson.ts` (buffers partial lines, ignores blank lines, rejects lines over 4 MB) to the end of the stream, past `done`, and dispatches events; failures per Requirement 3.7. When every target is decided, `time-limit` keys are queued once more.
4. A pending row the user selects (`selectionChanged(ctx)` wakes the controller) moves to the front of the queue and goes out in the next batch, or alone in one extra request when all 4 slots are busy, its host has a free slot and a shared place is free.
5. Recall lane: one automatic recall at a time. While checks run it takes the first decided finding `acceptWhileChecking` lets through (`pickRecalls(…, 1, acceptWhileChecking(autoGhostRecalls))`), while `autoRecalls < 25`; when the check lane ends it dispatches `recall-queued` with the rest of the budget in the same order and works through it. The row on screen (`state.selected`) is recalled first, whoever chose it: a row the page followed goes in the automatic lane when it is free (counted in the budget while budget remains, and for a ghost while checks run only while ghosts have places left) and otherwise in the second lane; a row the user selected goes in the second lane, outside the budget, and a recall still running there for a row no longer on screen moves to the automatic lane when that lane is free. Each recall has a 60 s client timeout (20 s for the demo before the saved recall).

All requests share the scan's `AbortController`; a batch failure that ends the scan (401, 429, a 4xx) aborts the other batches. Cancel, unmount, route change or a new scan calls `abort()`; the controller checks `signal.aborted` before every send. Resume reuses the plan and token and sends only keys that are neither decided nor unchecked-after-retry.

### Demo (`lib/scan/demo.ts`)

```ts
interface SavedScan { kind: 'saved-scan'; v: 2; savedAt: string; featuredKey: string;
                      plan: Omit<PlanResponse, 'scanToken' | 'expiresAt'>;
                      findings: { finding: WireFinding; checkedAt: string }[];
                      recalls: Record<string, RecallResponse> }
export function validateSavedScan(x: unknown): SavedScan;   // throws on any mismatch
export function loadFeatured(saved: SavedScan): Comparison; // server component path
```

`app/page.tsx` imports `demo/featured.json` in a server component, checks it with `validateFeatured`, calls `loadFeaturedLink`, passes the result through `forLanding` (drops `header.changedFrom` and every `Redirect` evidence line, and cuts "Text changed" to "`<n>`% of the text changed", Requirement 1.9), and renders `Comparison` with `provenance: saved`, the heading from `featuredHeading` and 60-word excerpts; only the rendered HTML reaches the client. `loadFeatured(saved)` (the demo result's `featuredKey`) stays for the scan page and tests. The scan page loads the full saved file with a dynamic `import()` only when it is needed. `scripts/save-demo.ts` runs the server handlers in-process against the live demo repository, picks `featuredKey` (first by: `vampire/domain-reregistered`, then `zombie/content-drift`, then any dead verdict, each requiring archive then text), writes the file, and refuses to run unless `NECRO_LIVE=1`.

```ts
interface FeaturedLink { kind: 'featured-link'; v: 1; savedAt: string; label: string;
                         repo: { owner: string; repo: string; commitSha: string }; key: string;
                         plan: Pick<PlanResponse, 'occurrences' | 'commits' | 'targets'>;   // this link only, tag ''
                         finding: WireFinding; checkedAt: string; previousVerdict?: Verdict; recall?: RecallResponse }
export function validateFeatured(x: unknown): FeaturedLink;
export function loadFeaturedLink(f: FeaturedLink): Comparison;
export function featuredHeading(f: FeaturedLink): string;  // "<label> linked this page on <d Month yyyy>."
export function checkedLine(f: FeaturedLink): string;      // "Checked <d Month yyyy>"
```

`scripts/save-featured.ts` (defaults: `yangshun/tech-interview-handbook`, `apps/website/experimental/topics.md` line 89, the gainlo.co system-design article, label "A popular interview guide on GitHub") shares `inProcessFetch`, `BASE` and the TypeScript resolver with `save-demo.ts`. It runs the hosted plan handler with the production GitHub REST port (tree limited to the one file and `links.lock`), raw reads through `guardedFetch`, and GraphQL blame; then the check and séance handlers with the production ports, and saves the finding after `applySeance`. It reads `GITHUB_TOKEN` from the environment and sends it only to `api.github.com`. Without a token GitHub allows 60 REST requests an hour and no GraphQL, so the date comes from the file's commit history: the oldest commit, walking back from the newest, whose copy of the file still has the linked line as it is now (the commit `git blame` names). It refuses to write a file that contains the token, and refuses to run unless `NECRO_LIVE=1`.

The demo repository named by `NEXT_PUBLIC_DEMO_REPO` is a copy of `examples/haunted-docs/` from this repository, created by the maintainer; that folder is the source of the demo.

### Exports (`lib/scan/export.ts`)

`buildExport(entries, format, plan, fetchRaw)` sorts findings in ledger order, calls core `formatReport(findings, format, WEB_CONFIG, fileContents)`, and returns `{ filename, blob }`. For `patch` it fetches only files with a finding that has fixes, from `raw.githubusercontent.com` at `commitSha`, concurrency 4. Unchecked targets are not findings; the menu states how many are missing.

## links.lock, runs-code and missing history (unbreakable-links)

`.kiro/specs/unbreakable-links/` does not exist yet. The web side is built against its own view types, so the UI and tests do not wait; a thin adapter (`lib/compare/unbreakable.ts`) maps core data into them once the core exports exist.

```ts
export interface LockView { writtenAt?: string; title?: string; finalUrl?: string; snapshotUrl?: string; hasFingerprint: boolean }
export function lockViewFrom(entry: unknown): LockView | undefined;       // adapter; strings capped at 300 chars
export function runsCodeLabel(o: Occurrence): string | undefined;        // e.g. "curl | sh", "git clone", "uses:"
export function coreNoRecord(f: Finding): boolean | undefined;
```

Behaviour once the core exports exist (names to be reconciled with that spec; see Core changes needed, item 8):

- Plan step 10: if the tree has `links.lock` at the root and it is at most 2 MB, read it with `raw.ts`, validate it with the core validator, and attach `lockViewFrom(entry)` to each matching target. Invalid gives `lock: 'invalid'` and a partial cause; nothing from it is used.
- Séance route: for a target with a lock entry whose then recall found no capture, re-read the lock at the token's `sha` (cached per `sid`, 50 entries max), read the live page once through core `guardedFetch` (200 with HTML or plain text only, 10 s), fingerprint its main text with core `sketchText`, and set `lockEstimate = 1 − estimateJaccard(recorded, live)`. Core `observePage` is not used for this: it keeps no fingerprint for a page it does not verify, so parked, soft-404 and replaced pages, where the estimate matters most, would get none.
- `ThenSide.lock` renders recorded fields as text, the snapshot link only when `safeHref` accepts it and its host is `web.archive.org`, the sentence "links.lock kept a fingerprint of this page, not its text.", and "About N% of the text changed (estimate from the fingerprint)" when `estimate` is set. It never renders passages.
- `runsCodeLabel` feeds the ledger order and the "Runs code" label.

## Error handling

| Condition | Route response | Page behaviour |
|---|---|---|
| Invalid repo URL | 400 `invalid-repo-url` | Inline field error; on the scan page, link back to `/` with the value |
| Private or missing repo | 404 `repo-not-found` | "Repository not found or not public" + edit URL |
| GitHub 5xx or timeout during plan | 502 `github-unavailable` | Retry; demo shows saved result |
| GitHub budget low | 503 `github-budget` + `Retry-After` | Rate-limited state |
| Our rate limit | 429 `rate-limited` + `Retry-After` | Rate-limited state with countdown |
| Bad or expired token | 401 `bad-token` / `expired-token` | "This scan expired. Start again" (counts as a new scan, stated) |
| Bad tag | 401 `bad-tag` | Treated as a bug: error state, decided findings kept |
| Secret or token missing | 503 `misconfigured` | The message from `loadServerConfig`; Scan disabled; saved comparison stays |
| Check batch network error or 5xx | n/a | Retry policy, then `request-failed` unchecked |
| Recall failure | 200, `reason: 'archive-unavailable'` | "Not compared: the archive was slow or unavailable" + "Try again" |
| Invalid `links.lock` | 200, `lock: 'invalid'` | Partial notice "links.lock is not valid and was ignored" |
| Browser offline | n/a | "You are offline"; Resume when back online |

## Visual design

### Principles

The visitor stands in the dark in front of a wall. The wall is covered with the last words of dead pages; the pointer is a lantern; on the landing page something stands between the visitor and the wall and is seen only because words are missing where it stands. Everything the tool says sits on solid ground in front of that wall, so every fact reads without the light. The page as it was is white paper in the serif face, black text and browser-blue links: the brightest thing in the app, because it came back. What is there now is the dark ground in the sans face. Typography carries the facts: sans is the tool speaking, serif is only for words a page said (the archived text, the wall's lines, the inscription). Each page has one light source, the lantern's light, and nothing else glows. There are no coffins, crosses or cemetery scenery, no shadows, blur, floating cards or textures, no all-caps labels, no italic and no coloured single word in a heading, and no arrow in a button's text. Every styled element has a function:

| Element | Function |
|---|---|
| The wall (`components/lantern/Wall.tsx`) | Decoration: what dead pages said; hidden from assistive technology |
| The dark layer with one hole of warm light (`app/lantern.css`) | The visitor's lantern; on the scan page, a still, soft light |
| The figure (landing, `components/lantern/Figure.tsx`) | Something comes closer while you look elsewhere; a near-black shape with two lamp-coloured eyes, seen where the light falls and as missing words |
| `ground` plates with soft edges behind text after the landing's first screen | Text stays readable wherever the light falls, and no rectangle is cut out of the wall |
| White paper side (`paper`, serif, `on-paper`) | The page as it was when it was linked (comparison) |
| Dark side (`ground`, sans) | What is there now (comparison) |
| Fading text (`then` → `gone` on the dark ground, `paper-ink` → `paper-muted` on paper; dashed underline) | Text that is no longer on the page |
| Cold text on `new-bg` (solid underline) | Text that took its place |
| Inscription of years (IM Fell Double Pica) | When a dead link was linked and last seen or checked |
| Date line | Proven moments in the link's life |
| Verdict icon + word, in the verdict colour | Verdict |
| Skull beside "Runs code" | The link runs code |
| Six equal counters with large numbers | How many links have each verdict |
| The one filled `lamp` button (Scan on the landing page, Export on the scan page) | The one thing to do on this screen; every other button is an outline |
| Lantern mark in the header, flame flickering while a scan runs | The product; a scan is running |
| Thin progress bar in the header | Share of targets decided |
| Steps list with a state word | What a starting scan is doing, from state the page has |
| White paper layer (landing) | The archived page as it was |
| Dark layer (landing) | The same address today |
| `lamp` handle and date scale (landing) | Where then ends and now begins; the moments it spans |
| Headline underline in `lamp` (landing) | The pitch reads as a link |

### Fonts (`app/fonts.ts`)

Bundled with `next/font/local` (part of Next.js) from woff2 files in `app/fonts/`, Latin subset, `display: 'swap'`, with the SIL Open Font License texts committed beside them:

- **Jacquard 24** (OFL 1.1), 400: the logo name, the headline, section headings, the big numbers and verdict names at 24 px and above. Only at `text-px24`, `text-px48`, `text-px72` or `text-px96`, and for the landing headline `text-px120` and `text-px168`, all multiples of 24 px, never bold, never letter-spaced (`tests/fonts.test.ts` checks every `font-display` class list).
- **Atkinson Hyperlegible** (OFL 1.1), 400, 700: all other text of the tool, including the comparison sentence.
- **IM Fell Double Pica** (OFL 1.1), 400: only the wall and the inscription (`font-fell`).
- The archived page (the then side and the landing's white layer) uses `font-serif`, the browser's default `"Times New Roman", Times, serif`, like a page without a style sheet.
- System monospace stack `ui-monospace, "SF Mono", Menlo, Consolas, monospace` for URLs, `file:line`, reason codes and commit ids.

Total font payload stays under 200 KB. Numbers use `tabular-nums`; URLs use `overflow-wrap: anywhere`.

### Colour tokens (`app/theme.css`)

WCAG 2.x contrast ratios computed for this spec; `tests/theme.test.ts` recomputes them from `theme.css`. The surfaces are a warm near-black.

| Token | Hex | Use | on `ground` | on `panel` | on `raised` | on `gone-bg` | on `new-bg` |
|---|---|---|---|---|---|---|---|
| `ground` | `#100B09` | Page background, the wall's ground, text plates, the landing's now layer | — | — | — | — | — |
| `panel` | `#1B130E` | The field: disabled controls, panels | — | — | — | — | — |
| `raised` | `#2A1E16` | Menus, sheets, selected row | — | — | — | — | — |
| `gone-bg` | `#2E1D15` | Background of text no longer on the page | — | — | — | — | — |
| `new-bg` | `#132034` | Background of new text | — | — | — | — | — |
| `ink` | `#F5ECDC` | Tool text, unchanged now text | 16.68 | 15.63 | 13.83 | 13.75 | 13.95 |
| `muted` | `#C9B79C` | Secondary text, sources, dates | 10.00 | 9.37 | 8.29 | 8.24 | 8.36 |
| `then` | `#E8D5AE` | Then text (warm); fade start | 13.56 | 12.70 | 11.24 | 11.18 | 11.34 |
| `gone` | `#BFA884` | Fade end for text no longer there | 8.52 | 7.98 | 7.06 | 7.02 | 7.13 |
| `cold` | `#A3C6EA` | New text, now-side headline | 11.01 | 10.32 | 9.12 | 9.08 | 9.21 |
| `rule` | `#7F6A4C` | Borders, date line, underlines (non-text, ≥ 3:1) | 3.79 | 3.55 | 3.14 | 3.12 | 3.17 |
| `lamp` | `#F6B948` | The filled button, the headline underline, the wipe handle, the flame, 2 px focus outline with a 2 px offset | 11.13 | 10.43 | 9.22 | 9.17 | 9.31 |
| `link-night` | `#B3BEFF` | Links on the dark ground | 10.92 | 10.23 | 9.05 | 9.00 | 9.13 |
| `wall` | `#D9A75F` | The wall's lines (decoration, not text to read), faint under text through the mask | — | — | — | — | — |
| `vampire` | `#FF6B4E` | Vampire icon and word | 6.95 | 6.51 | 5.76 | 5.73 | 5.81 |
| `ghost` | `#EDE3D0` | Ghost | 15.36 | 14.40 | 12.73 | 12.67 | 12.85 |
| `zombie` | `#A8CC5A` | Zombie | 10.66 | 9.99 | 8.84 | 8.79 | 8.92 |
| `wanderer` | `#9FC0E8` | Wanderer | 10.41 | 9.75 | 8.63 | 8.58 | 8.71 |
| `alive` | `#F2C14E` | Alive | 11.65 | 10.92 | 9.66 | 9.61 | 9.75 |
| `unknown` | `#A89880` | Unknown and unchecked | 6.95 | 6.52 | 5.76 | 5.73 | 5.82 |

The wall is bright, as in the approved prototype. Under the landing's first screen it stands at 28% (the mask); its brightest spot there is a `wall` line at 28% over `ground` under the centre of the light, where the light's warm stop (`rgb(255 176 64 / 0.2)`) and the flicker tint (`/ 0.06`) lie over it. `ink` keeps at least 4.5:1 and the `lamp` focus ring at least 3:1 against it. Elsewhere text sits on a plate. `tests/theme.test.ts` recomputes this from `theme.css` and `lantern.css`.

The white page (the landing wipe and the then side of every comparison) has its own tokens, measured on `paper`:

| Token | Hex | Use | on `paper` | on `paper-gone-bg` |
|---|---|---|---|---|
| `paper` | `#FFFFFF` | The archived page | — | — |
| `paper-gone-bg` | `#F4EAD5` | Background of passages no longer on the archived page | — | — |
| `paper-ink` | `#14121A` | Its text; the grip's border while focused; the focus outline inside `.on-paper` | 18.56 | 15.54 |
| `paper-muted` | `#5B5866` | Its archive line, large date, secondary text; the end of the fade on paper | 6.92 | 5.80 |
| `link` | `#0000EE` | The browser's link blue: links on paper | 9.40 | 7.87 |

`tests/theme.test.ts` recomputes the `paper-gone-bg` ratios and requires 4.5:1 for text and 3:1 for the focus outline. The `lamp` outline is too light on white, so `.on-paper :focus-visible` uses `paper-ink`.

The marked passages take their colours from four custom properties, `--run-from`, `--run-to`, `--run-bg` and `--run-line`. On the dark ground they are `then`, `gone`, `gone-bg` and `rule`; inside `.on-paper` they are `paper-ink`, `paper-muted`, `paper-gone-bg` and `paper-muted`. One `fade-to-gone` keyframe animates from `--run-from` to `--run-to`.

Every foreground token passes 4.5:1 on every surface it is used on, and both ends of the fade pass, so every frame between them passes. The one filled button per screen uses `ground` text on `lamp` (11.13); every other button is an outline in `ink` on the surface. Verdict colours are used only for their verdict; `unknown` is a neutral warm grey so undecided links never look dead.

### The wall, the light and the figure

- **Wall** (`components/lantern/Wall.tsx`, lines in `lib/lantern/wall-lines.ts`, rows from `wallRows(seed)` in `lib/lantern/wall.ts`): about 70 lines in plain words, repeated and shuffled with a seeded generator (`WALL_SEED`), so the server and the browser render the same markup. As in the prototype, each row is IM Fell Double Pica at 19 to 53 px (`19 + r·r·34`), set 1.16 sizes below the last, shifted 0 to 89 px left, turned at most 0.45°, at 55 to 100% strength, with about 3.5% of its words struck through, and long enough to cross a 2560 px screen. It is a `fixed` layer in `wall` on `ground`, `aria-hidden`, `inert`, not selectable and not hit by the pointer, behind the page. On the landing page (`data-mode="landing"`) a mask makes it faint under the first screen's text: `linear-gradient(to right, 28% 0, 28% 45%, 100% 72%)`; below 1024 px the whole wall is at 28% opacity.
- **Light** (`components/lantern/LanternScene.tsx`, styles in `app/lantern.css`, the only file allowed a gradient): one `fixed` dark layer, `360vmax` square and centred on the light point, with the prototype's stops: `radial-gradient(circle closest-side, rgb(255 176 64 / 0.2) 0, rgb(150 84 24 / 0.16) 4.2%, rgb(40 22 12 / 0.6) 9.5%, rgb(16 11 9 / 0.93) 15%, rgb(16 11 9 / 0.965) 22%, rgb(16 11 9 / 0.97) 100%)` (landing), or a still `ground` at 72% to 98.5% (scan page). A child carries a faint warm tint and the flicker (an `opacity` keyframe). The point is set only through `transform: translate3d(x, y, 0)`. Its rest point is the prototype's, right of the headline at 72% of the width and 42% of the height. On the landing page a mouse or pen pointer moves the target; each animation frame moves the light a share of the way (`follow` in `lib/lantern/motion.ts`) and stops when it is there; a touch tap moves the target to the tap. With reduced motion the light rests and the flicker does not run. On the scan page (`mode="reading"`) the light is still, wider and softer, and has no flicker.
- **Figure** (`components/lantern/Figure.tsx`, from 1024 px, landing only): the prototype's hooded shape (360 × 900 viewBox) filled `#050302` with two `lamp` eyes, between the wall and the dark layer, in the page's own box so it scrolls away with the first screen. Its four places are the prototype's: centre at 80%, 74%, 83% and 70% of the width at scale 0.30, 0.46, 0.70 and 1.05, feet 40 px below the first view (`top: calc(100svh + 40px - height)`). It may stand behind the row of verdict icons. Only the current one is visible (`opacity`); the others are transparent. `figureAfter(state, distance, radius)` in `lib/lantern/motion.ts` marks it seen once the light's centre comes within the radius (330 px) and advances it to the next position once the light has moved beyond 1.6 radii; the last position stays. Positions are measured on load and on resize, never on pointer move. It never catches the pointer. A form submit on the landing page hides it.
- **Plates**: the landing's first screen has none. Every later block of text on the landing page and every panel with text on the scan page has a solid `ground` (or `panel`, `raised`, `paper`) background; `.plate` adds soft edges, `box-shadow: 0 0 64px 40px var(--color-ground)`, the one shadow in the app, in `lantern.css`.
- **Scan page**: the wall stands behind the gutters between the header, the ledger and the comparison (from 1024 px). The header lantern's flame flickers while the scan runs (`lantern-flicker`, inside `prefers-reduced-motion: no-preference`).

### Inscription (`components/Inscription.tsx`, `inscriptionFor` in `lib/ui/inscription.ts`)

For a `vampire`, `ghost` or `zombie` comparison the header shows the years in IM Fell Double Pica: the year of the `linked` moment, and the year of the latest `last-archived` moment ("Last seen") when it is not older than the link, or else of the `checked` moment ("Checked"). Each year carries its word; a year the date line does not have is left out, and with neither nothing is shown.

### Type scale

16 px root, `rem` units.

| Token | Size / line height | Font | Use |
|---|---|---|---|
| `text-xs` | 13 px / 1.4 | sans | Sources, meta |
| `text-sm` | 14 px / 1.5 | mono / sans | URLs, `file:line`; ledger rows |
| `text-base` | 16 px / 1.5 | sans | Tool text |
| `text-quote` | 18 px / 1.65 | serif | Then page text (browser serif), max 68 characters per line |
| `text-lg` | 20 px / 1.4 | sans 700 | Comparison sentence |
| `text-px24` to `text-px96` | 24, 48, 72, 96 px / 1.1 or 1 | Jacquard 24 | Logo name, section headings (48), big numbers (48), verdict names (24), large dates (48, 72 from 1536 px) |
| `text-xl` | 25 px / 1.3 | sans 600 | Scan page title, landing section headings |
| `text-title` | 26 px / 1.25 | browser serif 600 | Landing: the archived page's title |
| `text-2xl` | 32 px / 1.2 | sans 600 | Landing: the hijacker's quote, census totals |
| `text-display-sm` | 44 px / 1.1 | sans 600 | Landing: the headline below 768 px, the large dates |
| `text-display` | 72 px / 1.05 | sans 600 | Landing: the headline |

Spacing uses Tailwind steps `1 2 3 4 6 8 12 16`. Radius 4 px on controls, 0 on panels. Panels are separated by `rule` borders, never shadows.

### Scan screen (≥ 1024 px)

```
[lantern] Link Necromancer  owner/repo @ abc1234   (one baseline)  [Cancel scan] [Export]
[icon] 2 | [icon] 5 | [icon] 3 | [icon] 4 | [icon] 1 | [icon] 40   Pending 12   [Files]
Vampire  | Ghost    | Zombie   | Wanderer | Unknown  | Alive
Scans are off on this server. ... Saved result from ..., commit abc1234. ... [Try live again]
┌ Ledger 360 px ───────────────┐┌ Comparison ─────────────────────────────────────────────┐
│▌[icon] Vampire       90%     ││ [icon] Vampire  domain changed hands  90%  Runs code     │
│ old-docs.example.io/guide    ││ README.md line 14 linked this page on 12 March 2019      │
│ README.md:14                 ││ (commit abc1234).                                        │
│ Proposed fix                 ││┌ white paper ────────────────┬ dark ─────────────────────┐│
│ web.archive.org/web/2019…    │││ Then, archived 4 Mar 2019   │ Now, today                ││
│                              │││ serif text; passages no     │ sans text; new passages   ││
│ [icon] Ghost         98%     │││ longer there fade, dashed   │ cold, solid line          ││
│ old.example.io/gone          ││└─────────────────────────────┴───────────────────────────┘│
│ docs/api.md:3 +2 more        ││ Linked ────── Last archived ── Domain changed ── Today   │
└──────────────────────────────┘│ Evidence (dl) and Fixes (source, confidence, auto-apply)  │
                                └──────────────────────────────────────────────────────────┘
```

- DOM and Tab order: skip link, header, counters, filters, ledger, comparison.
- "Cancel scan" appears once, in the header. While a scan starts, a steps notice (below) takes its place; it has no button. The GitHub Action instructions appear once the scan has a result.
- **Steps while a scan starts** (`components/ScanSteps.tsx`, `scanSteps(state)`): the notice "Scanning owner/repo" lists "Read the repository", "Find the links" and "Check the links", each with a state word (`Waiting`, `Working`, `Done`) and a detail, and the seconds since the scan began. It shows while the phase is `planning` or `checking` and shows only state the code has. The plan is one request that reads the files and finds the links, so while it is open the first two steps both say `Working` and the third says `Waiting`; the note says so. When the plan arrives the first two say `Done` with the file count and link count from the plan, and the third says `Working` with "decided of total" until the check pass ends (`Done` in the `recalling` and `done` phases). There is no spinner and no motion.
- **Counters**: six equal counters in one row (`flex-1 basis-0`), one per verdict: the 48 px icon and the number in Jacquard 24 at 48 px in the verdict colour, the verdict word under them. Unchecked follows as a small toggle while it has links or its filter is on. Pending is plain small text at the end of the row, only while a scan runs. The counters are `<button aria-pressed>` filters at least 44 px high, reached by Tab and toggled with Enter or Space.
- **One filled button**: the Export button is the only filled button on the scan page (`PRIMARY_BUTTON` in `components/buttons.ts`). Cancel scan, Back to all links, every notice button, Copy and Try again are outlines (`QUIET_BUTTON`). The text of no button carries an arrow.
- The File select has a fixed maximum width (`max-w-52`) so long file names never squeeze the verdict filters onto more rows. The Unchecked chip is left out while its count is 0 and its filter is off, so at 1280 px the counters and the File select fit on one row.
- With saved data on screen, the saved banner, the reason the live scan stopped (error message, or limit and countdown) and one quiet action ("Try live again", or "Scan another repository" for `repo-not-found` and `invalid-repo-url`) are one slim line of text with the button at its end (`NoticeLine`). The scans-off message joins the same line; other notices stay boxes.
- Now-statement headlines and evidence values wrap long addresses (`overflow-wrap: anywhere`).
- **Ledger rows** are `<li><button aria-current>` with `py-5` and no border between rows, so the air between rows separates them. The first line holds the verdict icon and word in the verdict colour (`text-base`), "Runs code" with its kind as plain text, and the confidence at the right. The address is below it in monospace at `text-base` in `ink`; the `file:line` below that is monospace `text-sm` in `muted`. The proposed fix or its state follows under a "Proposed fix" label; an `unlink` fix reads "Remove the link, keep its text". The selected row uses `raised` and a 3 px left bar in the verdict colour. Nothing inside a row has a border, radius or fill of its own. Vampire old URLs are text only.
- **Comparison pair**: the then side sets `bg-paper text-paper-ink on-paper` with the serif for the archived words and `text-link` for its links; the now side sets `bg-ground text-ink` with the sans for everything. Both sides use the landing wipe's padding (`px-5 py-5`, `md:px-10 md:py-9`) and sit in one bordered grid. From 768 px the grid has `md:grid-rows-[minmax(0,1fr)]` and `md:max-h-[70vh]`, so both sides are as high as the taller one and a side with more text scrolls inside that height; each side keeps a tab stop for keyboard scrolling. The side headings are plain `Then` and `Now` with the date in a line under them.
- Comparison landmark: `<section aria-labelledby>` whose heading is the comparison sentence. No heading holds a styled or coloured word.

### Phone and tablet (< 1024 px)

- The ledger fills the screen. Selecting a row pushes `?link=<key>` and shows the comparison in place of the ledger, with "Back to all links" first; browser back does the same. Focus goes to the comparison heading and returns to the row on close (`lib/ui/focus.ts`).
- 768–1023 px: then and now side by side. Below 768 px: stacked, then above now, marks kept.
- Below 640 px: counter chips scroll horizontally with `scroll-snap` and no visible scrollbar (the `scrollbar-none` utility in `globals.css`; touch, trackpad and Tab still scroll); "Filters" opens a sheet (modal dialog). Touch targets ≥ 44 × 44 px.

### Landing (`/`)

```
[lantern] Link Necromancer                         Open the demo scan   Source on GitHub
Links die                               (Jacquard 24, 168 / 120 / 72 px, 7 px lamp underline)
Link Necromancer shows what the page said when you linked it, and brings it back.
[ https://github.com/owner/repo            ] [Scan]          (Scan is the one filled button)
Try it on [kirodotdev/Kiro] or the demo scan      (scans off: "Try it on the demo scan" only)
A popular interview guide on GitHub linked this page on 20 September 2017.
http://blog.example.com/…                (monospace, plain text)
┌ white paper (then) ──────────────┃──────────── dark (now) ───────────────┐
│ Archived title (serif 600)       ┃  The page now shows …  (cold, sans)   │
│ about 60 words (serif) …         ●  “Hijacker's quote” (32 px sans 600)  │
│ Archived by the Wayback Machine  ┃                                       │
└──────────────────────────────────┃───────────────────────────────────────┘
──────────────────────────────────┼────────────────────────────────────────
Linked 20 September 2017   Archived 11 August 2018       Checked 3 December 2026
What happened to the page   (four rows: 48 px glyph, word, one plain sentence)
It writes the repair        (two-line diff, "Nothing else in the file changes.")
Use it where your links are (command line, GitHub Action, MCP server and Kiro Power)
[census totals, only when demo/census.json holds a published census]
footer
```

The form line (`components/RepoForm.tsx`): under the field, "Try it on" is followed by one button with the repository `kirodotdev/Kiro` (`TRY_REPO` in `app/page.tsx`) and "or" and one link, "the demo scan", to the saved demo scan. The button sets the field to `https://github.com/kirodotdev/Kiro` (`repoUrlFor`) and starts the scan through `submitRepoUrl`, as "Scan" does. While scans are off the line shows only "Try it on" and the link, and the form shows `SCANS_OFF_MESSAGE` beside the disabled Scan button, which is then an outline. The button and the link are 44 px high. "Scan" is the page's one filled button when scans are on.

The verdict guide (`components/landing/VerdictGuide.tsx`) uses plain sentences that need no status code: Vampire, "Somebody else controls this address now, or could buy it today."; Ghost, "The page is gone."; Zombie, "The address still answers, but the page you linked is not there."; Wanderer, "The page moved to a new address."

`components/landing/TimeWipe.tsx` is the page's one object. The frame (`h-[27rem]` from 768 px, `h-[34rem]` below) holds two absolutely placed layers of the same size: the then layer (`paper`, `paper-ink`, the archived title from the séance's `archiveTitle`, about 60 words through `lib/compare/excerpt.ts`, and "Archived by the Wayback Machine on `<date>`"), and the now layer (`ground`, the now statement's headline in `cold`, the quote of at most 14 words in `text-2xl` sans 600). The CSS variable `--cut` is the share of the frame that shows then; the then layer is clipped with `clip-path: inset(0 calc(100% - var(--cut)) 0 0)` and the now layer with `inset(0 0 0 var(--cut))`. Then text sits in the left half and now text in the right half, so both read with the cut in the middle; the free half of each layer carries its date in `text-display-sm`, `aria-hidden`. Below 768 px the cut runs across (`inset(0 0 calc(100% - var(--cut)) 0)` and `inset(var(--cut) 0 0 0)`), then above now, and the then text is clamped to five lines.

The control is one `<input type="range" min="0" max="100">` labelled "Drag through time" (visually hidden label), transparent over the frame and the scale from 768 px and over the scale only below, with `touch-action: pan-y` so vertical swipes still scroll the page. `aria-valuetext` comes from `wipeValueText` (`lib/landing/story.ts`): "The page as archived on …", "The address as checked on …", or "Left n%: the page on …. Right m%: the address on …". `aria-describedby` points at the date scale, an `<ol>` of `<time>` items built by `wipeStory` from the saved data (the target's `linkedAt`, the then side's capture, `checkedAt`). The drawn handle is a 2 px `lamp` line through the frame and a 44 px `lamp` grip with a `ground` border; while the input has keyboard focus the grip's border turns `paper-ink` and it gets the 2 px `lamp` outline, so the indicator shows on white and on the dark ground.

Until script runs, `--cut` comes from `globals.css`: 50% by default, 0% for `.time-wipe[data-intro="pending"]` inside `@media (scripting: enabled) and (prefers-reduced-motion: no-preference)`. The server HTML has no inline `--cut`, so without JavaScript, or with reduced motion, the handle stands in the middle. All text is in the server HTML and the accessibility tree in the order then, now.

The repair (`components/landing/RepairDiff.tsx`) comes from `featuredRepair`: the finding's own first replacing fix, or for `page-hijacked` the snapshot pin core's resurrection gives (the séance capture, `https://web.archive.org/web/<timestamp>/<url>`, confidence at most 0.9, `source: "snapshot-pin"`). The removed line uses `gone` on `gone-bg` and the added line `cold` on `new-bg`, as in the runs. The census section (`components/landing/CensusTotals.tsx`) renders only when `loadCensus(join(process.cwd(), "demo/census.json"))` returns a value: version 1, a real date, whole non-negative counts, at least one repository scanned and one link checked, and no part larger than its whole. It shows links checked, dead, vampire and repositories with a dead link, with the census date and "`<scanned>` of `<repos>`" repositories. The sections are left aligned with different shapes: a ruled list, a diff panel, an indented list, a row of totals. No all-caps labels, no small label above a heading, no arrows in button text, no middle dots joining facts, no emoji. Nothing else is on the page apart from the one-line footer with the source link and licence.

### Icons (`lib/ui/pixel-icons.ts`, `components/icons/`)

Eight approved pixel drawings on a 24 × 24 grid, read from `lib/ui/pixel-icons.json`: vampire, ghost, zombie, wanderer, alive, unknown, skull (links that run code) and lantern (logo, header mark, favicon). The file has `tones` (one letter per material, four colours from dark to light) and `icons` (24 rows of 24 letters; `.` is empty); `MAPS` and `TONES` are its two parts. The shading rule (`shade`) for a pixel with the letter c: `run(dx, dy)` counts the steps in that direction until the letter is not c or the grid ends, from 1 up to 5; lit is the smaller of `run(-1, 0)` and `run(0, -1)`, shade the smaller of `run(1, 0)` and `run(0, 1)`. The tone is 2; it is 3 when lit is 1 and shade is more than 1; otherwise, when shade is 1, it is 0 if lit is more than 2 and else 1; otherwise, when shade is 2 and lit is more than 2, it is 1. The colour is `tones[c][tone]`. `toPaths` merges each row's runs into rectangles and groups them into one path per colour; `ICON_PATHS` is computed once when the module loads. `PixelIcon` renders inline SVG with `shape-rendering="crispEdges"`, only at 24, 48, 72 or 96 px. Icons keep their own colours; the word beside them carries the verdict colour token. Beside a word an icon is `aria-hidden="true"`; standalone it is `role="img"` with `<title>`. `app/icon.svg` is `lanternSvg()`: the lantern on a `ground` square. While a scan runs, the lantern's flame colours on the scan page carry `lantern-flicker`.

| Icon | Shape | Silhouette cue |
|---|---|---|
| `vampire` | Red upper lip, white teeth, two long fangs, a drop | Wide top, two points down |
| `ghost` | Sheet with a dome head, hollow eyes and mouth, scalloped hem | Round top, ragged bottom |
| `zombie` | Green hand with four fingers and a thumb rising from the soil | Fingers up over a mound |
| `wanderer` | Blue board pointing right on a wooden pole | Arrow head to the right on a stick |
| `alive` | Candle: flame with a light heart, wick, wax, brass foot | Small drop over a column |
| `unknown` | Iron disc with a keyhole | Round, hole in the middle |
| `skull` | Skull with hollow eyes and nose, jaw with two gaps | Round top, narrow jaw |
| `lantern` | Brass ring, cap, frame and foot, lit glass with a flame | Logo |

### Motion

The motions are the fade on the scan page, the landing wipe's one handle movement, the light following the pointer with its faint flicker, the figure changing position in the dark (no transition), and the header flame's flicker while a scan runs. With `prefers-reduced-motion: reduce` none of them runs.

The fade: in `TextSide`, `removed` runs get `class="run-gone"` and `added` runs get `class="run-new"` (`cold` on `new-bg`, solid `rule` underline, no animation). Each marked run starts with a visually hidden prefix, "no longer on the page:" or "new:", and the comparison shows a one-line legend ("dashed underline: no longer on the page · solid underline: new"). The then side carries `on-paper`, which switches the colours of the removed runs to paper tokens. The CSS lives in `app/theme.css`:

```css
:root { --run-from: var(--color-then); --run-to: var(--color-gone); --run-bg: var(--color-gone-bg); --run-line: var(--color-rule); }
.on-paper { --run-from: var(--color-paper-ink); --run-to: var(--color-paper-muted); --run-bg: var(--color-paper-gone-bg); --run-line: var(--color-paper-muted); }
.on-paper :focus-visible { outline-color: var(--color-paper-ink); }
.run-gone { color: var(--run-to); background: var(--run-bg); text-decoration: underline dashed var(--run-line); }
@media (prefers-reduced-motion: no-preference) {
  .run-gone { animation: fade-to-gone 500ms ease-out 1 both; }
}
@keyframes fade-to-gone { from { color: var(--run-from); } to { color: var(--run-to); } }
```

`Comparison` is keyed by `key + ':' + openCount`, so the fade plays once each time a comparison opens and not when the same comparison re-renders. There are no transitions on rows, panels, sheets, counters or the progress bar. Rows inserted above the viewport rely on `overflow-anchor: auto` so the reading position holds.

The handle movement (`lib/landing/intro.ts`, driven by `TimeWipe`): 400 ms after load, `--cut` goes once from 0% (all now, dark) to 50% in 900 ms with an ease-out cubic, set inline on each animation frame, so the white page comes back over the dark one. A `pointerdown`, `keydown`, `wheel` or `touchstart` anywhere, or a change of the input, stops it where it is (at 50% when it had not started). With `prefers-reduced-motion: reduce` it does not run and the cut stays at 50%; without JavaScript the CSS default of 50% holds. It uses no CSS animation or transition, so `theme.css` and `globals.css` still hold only the fade; the flicker keyframes live in `lantern.css` and animate `opacity` only.

### Keyboard

| Key | Context | Action |
|---|---|---|
| Tab / Shift+Tab | Anywhere | Visual order |
| Up / Down, Home / End | Ledger | Move focus between rows (roving `tabindex`) |
| Enter / Space | Ledger row | Select; on phone, open the comparison |
| `[` / `]` | Not in a text field | Select previous / next row |
| `/` | Not in a text field | Focus the file filter |
| Escape | Sheet, shortcut list, phone comparison | Close, return focus to the opener |
| `?` | Not in a text field | Shortcut list dialog |

`lib/ui/focus.ts` exports `nextRowIndex(current, key, count)`, `rowAfterFilter(selected, rows)` and `restoreTarget(openerKey, rows)`; `lib/ui/shortcuts.ts` exports `shortcutFor(event, targetIsTextField)`. Both are pure and unit-tested. The live region announces at most every 5 s ("Checked 340 of 1,000 links. 2 vampires, 12 ghosts, 4 zombies."), plus completion, cancellation, errors and keyboard selection changes ("Showing: Vampire, README.md line 14").

## Correctness properties

1. **Batch partition**: `makeBatches` puts every target in exactly one batch, keeps plan order, and no batch has more than 20 targets or more than 4 sharing a `hostKey`; the controller sends every pending target exactly once per pass, keeps at most 4 batches deciding (plus one for a selected row), at most `maxOpenRequests` check and recall requests open, and never more than 4 undecided targets of one host across them. Validates 3.1, 3.10.
2. **Merge order independence**: any permutation of the same live `FindingReceived` and `FixesReceived` events gives the same `ScanState` (ignoring `selected`); applying an event twice equals applying it once. Validates 3.3, 4.3.
3. **Live beats saved**: after any interleaving of saved and live findings for a key, the entry is live if any live event arrived. Validates 13.3–13.6.
4. **Saved is labelled**: every rendered ledger row and comparison whose provenance is saved contains "Saved" and the saved date, and its date line says "Checked", never "Today". Validates 6.1, 13.7.
5. **Ledger order and counts**: rows follow Requirement 4.2; each entry appears once; counters equal row counts per verdict; decided + unchecked + pending = target count. Validates 4.2, 4.5.
6. **Never dead by default**: `unknown` entries and unchecked targets are never counted in, coloured as, or given the icon of a dead verdict, and their now statement never says "Nothing". Validates 4.7, 5.6.
7. **Selection follows the top row**: for any event sequence without a `Selected` event, after each event `selected` is the top ledger row when that row is decided and not `alive`, and is unset otherwise. Validates 4.4.
8. **Recall selection**: `pickRecalls` returns at most `budget` keys, only eligible ones, in the stated group order; `recallMode` is `both` iff `httpStatus === 200`; `nextRecall` returns the selected key first when it needs a recall; the row on screen starts its recall before any other waiting recall; at most one automatic and one on-screen recall are in flight. Validates 7.1–7.3.
9. **Alignment fidelity**: for any two strings, if `alignTexts` returns `aligned`, joining the then runs gives the then text exactly, joining the now runs gives the now text exactly, the then side has no `added` runs, the now side has no `removed` runs, and the sequences of `same` runs are equal on both sides. Validates 5.3, 5.4.
10. **Date line honesty**: every moment comes from a present input value with its exact date; removing an input removes only its moment; groups are in date order with no two groups on one day; `domain-changed` appears only when `reRegistrationSignal` is true and `rdapRegistrationDate` is present. Validates 6.1–6.4.
11. **No record, only with proof**: `noArchiveRecord` is false whenever the archive status is `unavailable`, a capture exists, or the verdict is not dead. Validates 8.5.
12. **Lock never invents text**: a comparison whose then side is `lock` renders no run of page text on the then side. Validates 8.1.
13. **Now statement completeness**: every `ReasonCode` maps to a statement; `showsText` is false for `parked`, `hostile-redirect`, `domain-available`, every ghost code and every unknown code. Validates 5.5, 11.7.
14. **Token and key integrity**: `verifyToken(signToken(p, k), k)` returns `p` before expiry and `'expired'` after; changing any byte of a token or tag fails; a token signed with keys from one secret fails under another; the token and tag keys differ for every secret. Validates 10.3, 19.1.
15. **Scans off without a secret**: `loadServerConfig` returns `ok: false` naming exactly the missing variables when `NECRO_SERVER_SECRET` is absent or shorter than 32 characters or `GITHUB_TOKEN` is absent, and its `message` contains no variable name or value; only its `logMessage` names the missing variables. Validates 19.2, 19.4.
16. **Rate limit bound**: the limiter accepts at most N requests per key in any window, and `retryAfterS` is positive when it rejects. Validates 10.1, 10.2.
17. **Repo URL parsing**: `parseRepoUrl` either throws or returns owner and repo matching the regexes, never accepts another host, and format-then-parse returns the same value. Validates 1.4, 1.5, 2.1.
18. **Safe href**: `safeHref` returns `null` or a string whose parsed protocol is `http:`/`https:`, and `null` for every `vampire` verdict and hostile final host; a rendered comparison of any `vampire` reason links only to `web.archive.org`. Validates 11.4.
19. **Text-only rendering**: for any string, including HTML markup, rendering `LedgerRow`, `Comparison`, `TextSide`, `NowStatement`, `DateLine` and `EvidenceList` with it as page text, link text, lock field, file path or URL produces markup where it appears only escaped. Validates 11.3.
20. **Wire round trip**: `decodeFinding(JSON.parse(JSON.stringify(encodeFinding(f))))` deep-equals `f`. Validates 3.3, 7.4.
21. **NDJSON framing**: for any event list and any split of its bytes into chunks, the parser yields exactly the original events. Validates 3.3.
22. **No sends after cancel**: once the scan signal is aborted, the controller issues no further API calls. Validates 12.2.
23. **Contrast floor**: every foreground token meets 4.5:1 and `rule`/`lamp` meet 3:1 on every surface token, the `lamp` focus ring also against the brightest lit wall,, including `then` and `gone` on `gone-bg`. Validates 15.5.
24. **No cemetery vocabulary**: no file under `apps/web/app`, `apps/web/components` or `apps/web/lib` contains, case-insensitively, `tombstone`, `gravestone`, `headstone`, `graveyard`, `cemetery`, `epitaph`, `coffin` or `R.I.P`, and no rendered string contains `grave`. Validates 15.1.

## Test strategy

- **Unit and property tests** (Vitest + fast-check, Node environment) for `lib/`: properties 1–3, 5, 7–11, 13–18, 20–23. Property 24 is a plain test that reads the source tree.
- **Route integration tests** call handler factories with real core functions, the core production ports from `createWebPorts` with the `HttpClient` on an `undici` `MockAgent` dispatcher, an injected DNS resolver, and recorded fixtures in `fixtures/web/` (GitHub REST/GraphQL JSON, raw files, RDAP, CDX and capture bodies, link pages). Cases: happy path, private repo, caps, missing blame, commit oids, budget low, bad and expired tokens, bad tag, oversize body, wrong method/content type/origin, rate limit, `misconfigured` with each variable missing, deadlines yield `unchecked` and `fix-timeout`, aborted request stops outbound calls, internal-address link yields `unknown/skipped` with no connection, redirect to `169.254.169.254` rejected, `raw.ts` refuses another host and a host resolving to a private IP, `api-fetch.ts` refuses any host but `api.github.com`, recall `want=then` makes no live request, newest-capture query error gives `unavailable`.
- **Render tests** use `react-dom/server` `renderToStaticMarkup` for properties 4, 6, 12 and 19, the vampire no-`href` rule, icon accessibility, statement copy, the landing page's featured comparison and the disabled Scan state.
- **Lint rule test**: a fixture using `dangerouslySetInnerHTML` must fail ESLint.
- **Layout and contrast in a real browser**: render tests cannot see layout, so the restyle is measured in headless Chrome over the DevTools protocol at 360, 768, 1280 and 1920 px on the landing page and on the scan page (list and open comparison): no horizontal overflow, no interactive element under 44 px outside running text, no overlapping text rectangles once scroll and overflow clipping are applied, text contrast at least 4.5:1 (3:1 for large text), and equal heights of the then and now sides from 768 px. The screenshots are kept in `apps/web/.next/look3/`. `tests/style-rules.test.ts` reads the sources and fails on gradients and glows outside `app/lantern.css`, and everywhere on shadows, blur, all-caps classes, italic, letter spacing and arrows.
- **No DOM test environment** is added. Focus and keyboard logic is covered through `lib/ui/focus.ts` and `lib/ui/shortcuts.ts`. Everything else is checked by hand in a real browser with the checklist in `apps/web/README.md`: Tab order, ledger arrows, phone focus return, `/`, `[`, `]`, `?`, screen-reader announcements, the fade playing once and not at all with reduced motion, 320 px, 200% zoom, the five-second test (show the landing page to someone new for five seconds and ask what the tool does), and first-row timing (Requirement 3.9).
- No test touches the network. `scripts/save-demo.ts` is the only live path and needs `NECRO_LIVE=1`.

## Dependencies

Stack (tech.md): `next`, `react`, `react-dom`, `tailwindcss` with `@tailwindcss/postcss`, TypeScript, ESLint, Prettier.
Approved libraries: `@link-necromancer/core` (workspace), `@octokit/rest`, `@octokit/graphql`, `tldts`, `diff`, `undici` (MockAgent in tests), `vitest`, `fast-check`.
Built-ins: `node:crypto`, `node:dns/promises`.
Assets: Jacquard 24, Atkinson Hyperlegible and IM Fell Double Pica woff2 files under SIL OFL 1.1, committed with their licence texts. They are font files, not packages. Fallback if bundling them is not accepted: system stacks `ui-serif, Georgia, serif` and `ui-sans-serif, system-ui, sans-serif`, with the same tokens.

No dependency needs approval.

## Core changes needed

`packages/core/src/index.ts` is a placeholder today; the web app depends on the core public API being implemented as designed. Beyond that:

1. **Exports for surfaces**: export from `src/index.ts` the production port factories in `src/ports/*-impl.ts`, `guardedFetch`, `Scheduler`, `InMemoryCache`, `Runtime`, `CheckTarget`, `CheckOptions`, `ResurrectOptions`, `extractMainText`, and all port and data types. No fallback: copying the SSRF guard into the web app would break the rule that it lives in core.
2. **Browser-safe entry**: a subpath export such as `@link-necromancer/core/pure` with no Node built-in imports, exporting the types, `VERDICT_PRECEDENCE`, `compareVerdicts`, `resolveConfig`, `applySeance` and `formatReport`; and widen `formatReport`'s `fileContents` to `Map<string, Uint8Array>` (`Buffer` still fits). Fallback: add `POST /api/resolve` (runs `applySeance`) and `POST /api/report` (runs `formatReport`, reading raw files server-side), rate limited, body ≤ 4 MB.
3. **Design doc drift**: `.kiro/specs/core-engine/design.md` shows `resurrect(finding, ports, config)`, while `src/resurrect/index.ts` adds `options?: ResurrectOptions`. This spec uses the source signature; the core design should match and should list the production port factories.
4. **`checkUrls` contract**, to be stated in the core design: (a) a target URL may include a `#fragment` and the returned `Finding.fragment` is set; (b) what happens when `runtime.signal` aborts (reject, or resolve `unknown/timeout`); (c) whether `fixes` are filled (web assumes not); (d) `occurrences` content (web replaces it); (e) `evidence.httpStatus` is the final-hop status.
5. **Then-only recall**: `runSeance` is defined for pages that answer 200. The comparison needs the archived text for gone pages too. Preferred: `recallThen(url, linkedAt, ports, runtime): Promise<ThenRecall>` in core (closest 200 capture within 365 days, main text). Fallback: `lib/server/then-recall.ts` composes `ports.wayback` and `extractMainText` (item 1).
6. **Scannable-file rule**: export `isScannableFile(path)` so the CLI and web scan the same files. Fallback: the extension list in this design.
7. **Test mocks** (optional): export `src/ports/mocks` from a `@link-necromancer/core/testing` subpath. Fallback: web fakes in `apps/web/tests/fakes/`.
8. **Unbreakable-links exports** (provisional, names to match that spec when it exists): a `links.lock` validator over bytes that returns entries or an error without throwing; the entry fields the screen shows (written-at date, final URL, title, snapshot URL, fingerprint present); a fingerprint comparison that returns an estimated drift for an entry and a live text; a runs-code field on `Occurrence` with its kind; and a no-archive-record flag in `Evidence`. Fallback: until they exist, `lock` stays `'unsupported'`, no runs-code label shows, and `noArchiveRecord` uses the web's own newest-capture query.
9. **Blame commit** (optional): `BlameRange.commit` has only `authoredDate`. The web reads `oid` in its own GraphQL query, so it needs nothing; adding `oid` to core would let the CLI show the same sentence.
