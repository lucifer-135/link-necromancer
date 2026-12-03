# Design Document: Core Engine (`packages/core`)

## Overview

`packages/core` is the shared verdict engine consumed by every Link Necromancer surface (CLI, GitHub Action, web app, MCP server). It extracts every `http(s)` URL from a repository, classifies each one with a verdict and reason code backed by an evidence trail, proposes or applies fixes, and serialises findings into four report formats. No surface reimplements any classification logic; they all call into `packages/core` through a small set of top-level functions. Every surface uses `packages/core`'s production `HttpClient` implementation (`src/ports/http-impl.ts`); they do not supply their own. Tests inject a `Dispatcher` (such as `undici` `MockAgent`) into the production client. Surfaces supply their own implementations of the DNS, RDAP, Wayback, GitHub, and BlameProvider ports.

## Architecture

```mermaid
graph TD
    subgraph surfaces["Calling surfaces"]
        CLI["packages/cli"]
        Action["packages/action"]
        Web["apps/web"]
        MCP["packages/mcp"]
    end

    subgraph core["packages/core"]
        PublicAPI["Public API\nscan / checkUrls / extractUrls\nresurrect / applyFixes / formatReport\nshouldFail / applySeance"]
        Extractor["Extractor\nsrc/extract/"]
        Normalizer["Normalizer\nsrc/normalize/"]
        GuardedFetch["guardedFetch + SSRF Guard\nsrc/check/ssrf.ts"]
        Scheduler["Scheduler\nsrc/scheduler/"]
        Classifier["Classifier\nsrc/check/"]
        Seance["Séance\nsrc/seance/"]
        Resurrector["Resurrector\nsrc/resurrect/"]
        Patcher["Patcher\nsrc/patch/"]
        ReportFmt["Report Formatters\nsrc/report/"]
        Cache["Cache\nsrc/cache/"]
        Ports["ports.http\nsrc/ports/http.ts"]
    end

    CLI --> PublicAPI
    Action --> PublicAPI
    Web --> PublicAPI
    MCP --> PublicAPI

    PublicAPI --> Extractor
    PublicAPI --> Normalizer
    PublicAPI --> Scheduler
    PublicAPI --> Classifier
    PublicAPI --> Seance
    PublicAPI --> Resurrector
    PublicAPI --> Patcher
    PublicAPI --> ReportFmt

    Classifier --> GuardedFetch
    Seance --> GuardedFetch
    Resurrector --> GuardedFetch

    GuardedFetch --> Cache
    GuardedFetch --> Scheduler
    GuardedFetch --> Ports
```

## Module Layout under `packages/core/src`

```
packages/core/src/
  verdicts.ts              # Verdict, ReasonCode union types; VERDICT_SARIF_LEVEL map
  index.ts                 # Re-exports public API functions and all shared types
  pure.ts                  # Browser-safe entry (@link-necromancer/core/pure)
  testing.ts               # Mock ports entry (@link-necromancer/core/testing)
  scan.ts                  # scan(): extraction and the three-phase scan
  runtime.ts               # Runtime, CheckTarget, CheckOptions, LockReference
  domain.ts                # registrableDomain / icannRegistrableDomain (the only PSL lookups)
  wildcard.ts              # ignoreUrls wildcard matcher
  history.ts               # NO_HISTORY_SENTENCE

  ports/
    index.ts               # Re-exports all port interfaces
    http.ts                # HttpClient, HttpRequestOptions, HttpResponse
    dns.ts                 # DnsResolver
    rdap.ts                # RdapClient, RdapRecord
    wayback.ts             # WaybackClient, CdxQueryOptions, CdxCapture
    github.ts              # GitHubClient, BlameRange, TreeEntry
    blame.ts               # BlameProvider

  extract/
    index.ts               # extractUrls() — dispatches to file-type handlers
    markdown.ts            # unified + remark-gfm extraction
    html.ts                # rehype + parse5 extraction
    package-json.ts        # homepage, repository.url, bugs.url, funding fields
    bare-url.ts            # regex fallback for other text files

  normalize/
    index.ts               # normalizeUrl() — canonical form, IDN, default ports
    idn.ts                 # punycode / ACE helpers

  check/
    index.ts               # createClassifier(), checkUrls(), checkUrl(), createTargetVerifier()
    ssrf.ts                # ssrfGuard() — IP range checks, reserved-name checks
    dns-rdap.ts            # DNS NXDOMAIN → RDAP branch
    http-check.ts          # HTTP GET, redirect handling, body buffering
    soft-404.ts            # probe + Shingle Jaccard comparison
    parked.ts              # NS lookup + page-signature scan
    fragment.ts            # DOM anchor check, GitHub slug rules
    re-registration.ts     # RDAP date vs linkedAt, confidence assignment

  seance/
    index.ts               # runSeance() — CDX query, raw fetch, drift computation
    cdx.ts                 # CDX API helpers
    shingle.ts             # shingling, Jaccard computation
    readability.ts         # linkedom + @mozilla/readability text extraction

  resurrect/
    index.ts               # resurrect() — tries candidates in order
    live-redirect.ts       # 301/308 on same domain
    archived-redirect.ts   # CDX 3xx inspection
    github-rename.ts       # repository rename / transfer via REST
    github-move.ts         # file path move via tree query
    sitemap.ts             # robots.txt + /sitemap.xml crawl and slug match
    snapshot-pin.ts        # Wayback nearest 200 capture

  patch/
    index.ts               # applyFixes() / applyPatch() — byte-range replacement
    robust-links.ts        # HTML data-originalurl attribute injection

  scheduler/
    index.ts               # Scheduler class — global + per-host semaphores
    semaphore.ts           # counting semaphore primitive
    wayback-slot.ts        # Wayback-specific slot with 2 s gap + backoff

  cache/
    index.ts               # Cache interface
    memory.ts              # InMemoryCache implementation
    disk.ts                # DiskCache implementation (CLI only)

  report/
    index.ts               # Re-exports all four formatters
    json.ts                # JSON formatter
    sarif.ts               # SARIF 2.1.0 formatter
    markdown.ts            # Markdown formatter
    patch.ts               # Unified diff patch formatter
```

## Verdict and Reason-Code Types (`src/verdicts.ts`)

```typescript
export type Verdict =
  | 'vampire'
  | 'ghost'
  | 'zombie'
  | 'wanderer'
  | 'alive'
  | 'unknown';

export type ReasonCode =
  // vampire
  | 'domain-available'
  | 'domain-reregistered'
  | 'parked'
  | 'hostile-redirect'
  | 'page-hijacked'
  | 'namespace-available'
  // ghost
  | 'http-404'
  | 'http-410'
  | 'dns-nxdomain'
  | 'connection-refused'
  // zombie
  | 'soft-404'
  | 'redirect-to-root'
  | 'content-drift'
  | 'fragment-missing'
  // wanderer
  | 'permanent-redirect'
  | 'https-upgrade'
  // alive
  | 'ok'
  // unknown
  | 'http-403'
  | 'http-429'
  | 'http-999'
  | 'http-5xx'
  | 'timeout'
  | 'tls-error'
  | 'skipped';

export type SarifLevel = 'error' | 'warning' | 'note' | 'none';

export const VERDICT_SARIF_LEVEL: Record<Verdict, SarifLevel> = {
  vampire:  'error',
  ghost:    'warning',
  zombie:   'warning',
  wanderer: 'note',
  alive:    'none',
  unknown:  'none',
};
```

## Injectable Network Port Interfaces (`src/ports/`)

### HttpClient (`src/ports/http.ts`)

```typescript
export interface HttpRequestOptions {
  method: 'GET' | 'HEAD';
  headers?: Record<string, string>;
  redirect: 'manual';
  signal?: AbortSignal;
  /**
   * All IP addresses that passed the SSRF guard for this hostname.
   * Required — the production client's lookup callback returns only these IPs.
   * autoSelectFamily is used so both IPv4 and IPv6 work.
   */
  approvedIps: string[];
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  /** Lazily reads and returns the full body text (up to 2 MB). */
  bodyText(): Promise<string>;
  /** Lazily reads and returns the full body as a Buffer (up to 2 MB). */
  bodyBuffer(): Promise<Buffer>;
}

export interface HttpClient {
  fetch(url: string, options: HttpRequestOptions): Promise<HttpResponse>;
}
```

### DnsResolver (`src/ports/dns.ts`)

```typescript
export type DnsResult =
  | { status: 'ok';       addresses: string[] }
  | { status: 'nxdomain' }
  | { status: 'nodata' }   // name exists but no A/AAAA records
  | { status: 'error';    message: string };

export interface DnsResolver {
  /**
   * Resolves A and AAAA records for hostname.
   * Uses dns.promises.Resolver (c-ares), not dns.lookup, so NXDOMAIN
   * and NODATA are distinguishable on all platforms including Windows.
   */
  resolve(hostname: string): Promise<DnsResult>;
  /** Resolves NS records for the eTLD+1 (used by the parked check). */
  resolveNs(domain: string): Promise<string[]>;
}
```

### RdapClient (`src/ports/rdap.ts`)

```typescript
export type RdapResult =
  | { status: 'registered'; registrationDate: Date | null; expirationDate: Date | null; nameservers: string[] }
  | { status: 'notFound' }           // authoritative RDAP 404
  | { status: 'unsupportedTld' }     // RDAP has no server for this TLD
  | { status: 'error'; message: string };  // 429 / 5xx / timeout

export interface RdapClient {
  /**
   * Looks up registration data for an eTLD+1 domain name.
   * Returns `notFound` for authoritative RDAP 404 (domain available).
   * Returns `unsupportedTld` when no RDAP server covers this TLD.
   * Returns `error` on 429, 5xx, or timeout.
   */
  lookup(domain: string): Promise<RdapResult>;
}
```

### WaybackClient (`src/ports/wayback.ts`)

```typescript
export interface CdxQueryOptions {
  /** Only include captures with these HTTP status codes. */
  statusFilter?: number[];
  /** Find captures nearest to this date. */
  nearDate?: Date;
  /** Search window in days on each side of nearDate. */
  windowDays?: number;
  /** Only include captures before this date. */
  before?: Date;
  /** Only include captures after this date. */
  after?: Date;
  /** Sort order for returned captures. */
  sort?: 'closest' | 'newest' | 'oldest';
  /** Maximum number of captures to return. */
  limit?: number;
}

export interface CdxCapture {
  timestamp: string;   // YYYYMMDDHHmmss
  status: number;
  url: string;
}

export interface CaptureResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export class RateLimitedError extends Error {
  constructor(public readonly retryAfter: number) { super('Rate limited'); }
}

export interface WaybackClient {
  /** Queries the CDX Server API for captures of the given URL. */
  cdxQuery(url: string, options: CdxQueryOptions): Promise<CdxCapture[]>;
  /**
   * Fetches the raw archived response via the id_ URL:
   * https://web.archive.org/web/<timestamp>id_/<url>
   * Returns status, headers (including Location for 3xx), and body.
   */
  fetchCapture(timestamp: string, url: string): Promise<CaptureResponse>;
}
```

### GitHubClient (`src/ports/github.ts`)

```typescript
export interface BlameRange {
  startLine: number;
  endLine: number;
  commit: {
    authoredDate: Date;
  };
}

export interface TreeEntry {
  path: string;
  type: 'blob' | 'tree';
  url: string;
}

export interface GitHubClient {
  /** Returns blame ranges for a file using the GitHub GraphQL API. */
  graphqlBlame(
    owner: string,
    repo: string,
    path: string,
    ref: string,
  ): Promise<BlameRange[]>;

  /** Lists all entries in a repository tree at the given ref. */
  repoTree(
    owner: string,
    repo: string,
    ref: string,
  ): Promise<TreeEntry[]>;

  /**
   * Follows the GitHub REST redirect to resolve the current owner and repo name
   * after a rename or transfer.
   */
  resolveRename(
    owner: string,
    repo: string,
  ): Promise<{ owner: string; repo: string }>;
}
```

### BlameProvider (`src/ports/blame.ts`)

```typescript
export interface BlameProvider {
  /**
   * Returns the date the given line in the given file was first introduced,
   * or null when blame data is unavailable (file untracked, line out of range, etc.).
   * CLI supplies a git-blame porcelain parser; web supplies a GitHubClient wrapper.
   */
  getLinkedAt(file: string, line: number): Promise<Date | null>;
}
```

### Ports Bundle

```typescript
export interface Ports {
  http:    HttpClient;
  dns:     DnsResolver;
  rdap:    RdapClient;
  wayback: WaybackClient;
  github:  GitHubClient;
  blame:   BlameProvider;
}
```

## Data Models

### PatchRange

```typescript
export interface PatchRange {
  start: number;  // byte offset of first character of the URL
  end:   number;  // byte offset one past the last character of the URL
}
```

### OccurrenceKind

```typescript
export type OccurrenceKind =
  | 'inline-link'   // Markdown [text](url)
  | 'image'         // Markdown ![alt](url)
  | 'autolink'      // Markdown <url>
  | 'bare-url'      // regex match in any text file
  | 'html-href'     // <a href>, <link href>
  | 'html-src'      // <img src>, <script src>, <source src>
  | 'pkg-field';    // package.json homepage / repository.url / bugs.url / funding
```

### Occurrence

```typescript
export interface Occurrence {
  url:          string;              // parsed, percent-decoded URL (may differ from rawUrl for escaped/entity-encoded forms)
  rawUrl:       string;              // URL exactly as written in the source file
  canonicalUrl: string;              // normalized, fragment-stripped form
  fragment:     string | undefined;  // fragment identifier, if present
  file:         string;              // POSIX-relative path from scan root (forward slashes, no leading ./)
  line:         number;
  col:          number;
  byteRange:    PatchRange;          // byte range of the URL itself
  nodeRange:    PatchRange;          // byte range of the full enclosing syntax node: whole [text](url) for Markdown; full <a ...>...</a> for HTML <a> elements
  /**
   * For HTML <a> elements only: byte offset of the closing > of the opening tag.
   * Used by robust-links.ts to inject attributes inside the opening tag.
   * Undefined for all other node kinds.
   */
  openTagEnd?:  number;
  kind:         OccurrenceKind;
  linkText:     string;
  linkedAt:     Date | undefined;    // from BlameProvider; undefined when unavailable
}
```

### Evidence

```typescript
export interface SeanceEvidence {
  snapshotTimestamp: string;   // CDX timestamp (YYYYMMDDHHmmss)
  snapshotUrl:       string;   // full web.archive.org id_ URL
  drift:             number;   // 1 − Jaccard; 0 = identical, 1 = totally different
  liveText:          string;   // main text extracted from the live page
  archiveText:       string;   // main text extracted from the archived capture
  wordDiff:          string;   // unified diff produced by the `diff` package
}

export interface Evidence {
  httpStatus?:          number;
  redirectChain?:       Array<{ url: string; status: number }>;
  finalUrl?:            string;     // set after any redirect: the last URL that answered, credentials removed
  dnsResult?:           'resolved' | 'nxdomain';
  rdapRegistrationDate?: Date;
  ssrfRejected?:        boolean;
  seance?:              SeanceEvidence;
  parkingNs?:           boolean;    // true when NS matched a known parking provider
  pageSignatureMatch?:  boolean;    // true when body contained a parking signature
  softProbeStatus?:     number;     // HTTP status of the soft-404 probe request
  softProbeSimilarity?: number;     // Jaccard similarity between page and probe
}
```

### Finding

```typescript
export interface VerdictCandidate {
  verdict:    Verdict;
  reasonCode: ReasonCode;
  confidence: number;
}

export interface Finding {
  canonicalUrl:          string;
  fragment:              string | undefined;  // key field: each distinct fragment gets its own Finding
  occurrences:           Occurrence[];
  verdict:               Verdict;
  reasonCode:            ReasonCode;
  confidence:            number;      // [0, 1]
  unverified:            boolean;     // true for domain-reregistered with confidence 0.6
  evidence:              Evidence;
  fixes:                 FixCandidate[];
  /**
   * All verdict candidates collected before precedence resolution (Step 10).
   * applySeance re-runs Step 10 over these when séance evidence updates the picture.
   */
  candidates:            VerdictCandidate[];
  /**
   * True when the re-registration check fired (RDAP registrationDate > linkedAt).
   * Carried forward so applySeance can re-resolve domain-reregistered after drift is known.
   */
  reRegistrationSignal:  boolean;
}
```

### FixSource and FixCandidate

```typescript
export type FixSource =
  | 'live-redirect'      // 301/308 on same registrable domain — confidence 0.98
  | 'archived-redirect'  // CDX 3xx inspection — confidence 0.90 (0.60 suggestion, not auto-applied)
  | 'github-rename'      // repo rename/transfer — confidence 0.90
  | 'github-move'        // file moved to new path — confidence 0.75
  | 'sitemap'            // sitemap slug match — confidence 0.60–0.85
  | 'snapshot-pin'       // Wayback nearest 200 capture — confidence 0.90
  | 'unlink';            // remove URL, keep link text (vampire fallback)

export interface FixCandidate {
  url:        string;
  confidence: number;
  source:     FixSource;
  autoApply:  boolean;
  style?:     'replace' | 'annotate';
}
```

### ScanResult

```typescript
export interface ScanResult {
  findings:            Finding[];
  skippedSeanceCount:  number;   // links over seance.maxLinks budget
  durationMs:          number;
}
```

### SeanceResult

```typescript
export interface SeanceResult {
  ran:       boolean;        // false when the séance did not compare two pages
  evidence?: SeanceEvidence;
  reason?:   SeanceNotRunReason; // only when ran is false: 'archive-unavailable' | 'no-capture' | 'page-too-short' | 'disabled'; never affects the verdict
}
```

### PatchSummary

```typescript
export interface PatchSummary {
  patchedFiles:  string[];   // files that were actually modified
  skippedFixes:  number;     // fixes below minConfidence or pointing at vampire domains
  applied?:      AppliedFix[]; // one entry per URL replacement written (or, in a dry run, that would be)
}
```

## Configuration Shape (`NecroConfig`)

```typescript
export interface SeanceConfig {
  enabled?:        boolean;    // default true
  driftThreshold?: number;     // default 0.6
  /** 100 for CLI/Action, 25 for web */
  maxLinks?:       number;     // default 100
}

export interface FixConfig {
  minConfidence?:  number;     // default 0.9
  pinDrift?:       boolean;    // default false; enables snapshot-pin for zombie/content-drift
  style?:          'replace' | 'annotate';  // default 'replace'
}

export type ReportFormat = 'json' | 'sarif' | 'markdown' | 'patch';

export interface NecroConfig {
  /**
   * Wildcard patterns (src/wildcard.ts), never regular expressions, because a
   * config file can come from a hostile repository: `*` matches any run of
   * characters, everything else is literal, and a pattern must match the whole
   * canonical URL (linear-time matching). Matching URLs are recorded as unknown/skipped.
   */
  ignoreUrls?:           string[];
  seance?:               SeanceConfig;
  fix?:                  FixConfig;
  failOnMinConfidence?:  number;       // default 0.8
  format?:               ReportFormat; // default 'json'
  concurrency?: {
    global?:   number;   // default 16
    perHost?:  number;   // default 2
  };
  timeoutMs?:            number;       // default 10000
  /**
   * Minimum verdict severity that triggers a CI failure signal.
   * Findings with confidence >= failOnMinConfidence and verdict at
   * or above failOn severity cause shouldFail() to return true.
   * Severity order (highest to lowest): vampire > ghost > zombie > wanderer.
   * 'none' disables CI failure entirely.
   * Default: 'vampire'
   */
  failOn?:               Verdict | 'none';
}
```

## Public API (`src/index.ts`)

```typescript
import type { Ports }         from './ports/index.js';
import type { NecroConfig, FixConfig, SeanceConfig, ReportFormat } from './config.js';
import type { Finding, ScanResult, FixCandidate, PatchSummary, SeanceResult, Occurrence } from './types.js';
import type { Cache }         from './cache/index.js';
import type { Scheduler }     from './scheduler/index.js';
import type { BlameProvider } from './ports/blame.js';

export class NecroError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'INVALID_CONFIG'
      | 'UNSUPPORTED_FORMAT'
      | 'PATCH_CONFLICT',
  ) {
    super(message);
    this.name = 'NecroError';
  }
}

/** Runtime dependencies that can be overridden per call (src/runtime.ts). */
export interface Runtime {
  cache?:         Cache;           // defaults to new InMemoryCache()
  scheduler?:     SchedulerLike;   // defaults to new Scheduler(config.concurrency)
  signal?:        AbortSignal;     // propagated to every fetch; see "Abort" below
  rootDir?:       string;          // Occurrence.file and lineFilter keys are relative to it; default process.cwd()
  readFile?(path: string): Promise<Buffer>; // called with the absolute path; default fs.readFile
  onFinding?(finding: Finding): void;       // once per finding, as soon as it is decided
  maxUrls?:       number;          // unique canonical URLs a scan fetches; later ones become unknown/skipped
  lockReference?: LockReference;   // links.lock fingerprints, used for drift instead of a séance
}

/** Scan a set of files and return all findings. */
export function scan(
  files:    string[],
  config:   NecroConfig,
  ports:    Ports,
  runtime?: Runtime,
  /**
   * When provided, only occurrences at these "file:line" locations are checked.
   * Used by Action PR mode and --changed-since CLI flag.
   */
  lineFilter?: Set<string>,
): Promise<ScanResult>;

/**
 * Extract all URL occurrences from a single file buffer.
 * Takes Buffer (not string) so byte offsets are always correct regardless of encoding.
 */
export function extractUrls(
  content:  Buffer,
  filePath: string,
  blame:    BlameProvider,
  config:   NecroConfig,
): Promise<Occurrence[]>;

/** Check one URL (with optional linkedAt) and return its finding. */
export interface CheckTarget {
  url:       string;
  linkedAt?: Date;
}

export interface CheckOptions {
  seance?:      SeanceConfig;
  timeoutMs?:   number;
  ignoreUrls?:  string[];                  // wildcard patterns, as in NecroConfig
  concurrency?: NecroConfig['concurrency']; // used when no runtime.scheduler is given
}

/** Check one URL and return its finding. */
export function checkUrl(
  url:     string,
  options: CheckOptions,
  ports:   Ports,
  runtime?: Runtime,
): Promise<Finding>;

/**
 * Check multiple URLs sharing a single Scheduler and Cache.
 * Avoids creating N independent Schedulers and Caches for batch calls.
 */
export function checkUrls(
  targets:  CheckTarget[],
  options:  CheckOptions,
  ports:    Ports,
  runtime?: Runtime,
): Promise<Finding[]>;

/** Run one séance for a URL known to return 200. */
export function runSeance(
  url:      string,
  linkedAt: Date,
  ports:    Ports,
  config:   SeanceConfig,
  runtime?: Runtime,
): Promise<SeanceResult>;

/**
 * Re-applies séance evidence to a finding and re-resolves the verdict by
 * re-running Step 10 over Finding.candidates with the updated drift signal.
 * The web app calls this to update a tombstone after a séance completes.
 */
export function applySeance(
  finding:      Finding,
  seanceResult: SeanceResult,
  config:       NecroConfig,
): Finding;

/**
 * Find fix candidates for a finding. Candidates are verified with the full
 * classifier (createTargetVerifier) unless options.verifyTarget is given.
 * Pass one createResurrectCache() to every call of a scan.
 */
export function resurrect(
  finding:  Finding,
  ports:    Ports,
  config:   NecroConfig,
  options?: ResurrectOptions, // verifyTarget, scheduler, signal, cache
): Promise<FixCandidate[]>;

/** Apply fixes to files; returns a summary of patched files. */
export function applyFixes(
  findings: Finding[],
  config:   FixConfig,
  dryRun:   boolean,
  ioOrOptions?: PatchIo | ApplyFixesOptions, // { rootDir?, io? }; default nodeFileIo(process.cwd())
): Promise<PatchSummary>;

/**
 * Format findings into a report string.
 * fileContents is required by the patch formatter (3 context lines each side);
 * when format is 'patch' and fileContents is absent, throws NecroError with
 * code 'UNSUPPORTED_FORMAT'. Other formatters ignore fileContents.
 */
export function formatReport(
  findings:      Finding[],
  format:        ReportFormat,
  config:        NecroConfig,
  fileContents?: Map<string, Buffer>,
): string;

/**
 * Returns true when any finding meets the CI failure threshold:
 * confidence >= failOnMinConfidence (default 0.8) and verdict is at or
 * above the failOn severity (default 'vampire').
 * Severity order: vampire > ghost > zombie > wanderer.
 * Returns false when failOn is 'none'.
 */
export function shouldFail(
  findings: Finding[],
  config:   NecroConfig,
): boolean;
```

### Call contracts

**`scan`**
- Honours every `Runtime` field. `Occurrence.file` and the keys of `lineFilter` (`"<file>:<line>"`) are POSIX paths relative to `rootDir`. Files outside `rootDir` are not read. Files are read through `readFile` when given.
- One file that cannot be read or parsed, or one URL whose check throws, never aborts the scan: the file is skipped, the URL becomes `unknown/skipped`.
- Same-page work is shared: one page check (DNS, HTTP, soft-404 probe, parked check) per canonical URL, one DNS answer per hostname, one RDAP lookup per ICANN registrable domain (at most 4 in parallel, `RDAP_CONCURRENCY`), one séance per canonical URL. Page checks that decided something are kept in `Runtime.cache` under `http:<canonicalUrl>` with the body of a final 200 HTML page.
- Every finding carries `runsCode` (sorted, possibly empty).

**`checkUrls` / `checkUrl`**
- A target URL may carry a `#fragment`; the fragment check runs and `Finding.fragment` is set.
- With `linkedAt` and the séance enabled, the séance runs for every page that answers 200 with HTML and fills `evidence.seance` whatever the drift (no `maxLinks` budget in `checkUrls`).
- `occurrences` is always empty. `evidence.httpStatus` is the final hop's status.
- `ignoreUrls`, `timeoutMs` and `concurrency` from `CheckOptions` apply as in a scan.

**Fixes.** Neither `scan` nor `checkUrls` fills `Finding.fixes`; surfaces call `resurrect` (with one `createResurrectCache()` per scan). An `unlink` candidate has `url: ''`.

**Abort.** When `Runtime.signal` aborts, every unfinished target or URL resolves as `unknown/timeout`; neither `scan` nor `checkUrls` rejects for it.

**Config.** `scan` and `checkUrls` run `validateConfig` on the config keys core knows before any file read or network activity and throw `NecroError('INVALID_CONFIG')`.

**Registrable domains.** `src/domain.ts` is the only module that asks the Public Suffix List: `registrableDomain` (private suffixes such as `github.io` count, used for same-site decisions, fix targets and vampire domains) and `icannRegistrableDomain` (ICANN suffixes only, used for RDAP, NS lookups and the Scheduler key).

### Entry points and production ports

| Entry | Contents |
|---|---|
| `@link-necromancer/core` | Everything below: the public API above, `extractUrlsWithSkipped`, `resolveConfig`, `validateConfig`, `createResurrectCache`, `createTargetVerifier`, `planFileEdits`, `InMemoryCache`, `DiskCache`, `Scheduler`, `guardedFetch`, `extractMainText`, `sanitizeTitle`, the `links.lock` and runs-code APIs, and the production port factories `createHttpClient`, `createDnsResolver`, `createRdapClient`, `createWaybackClient`, `createGitHubClient` |
| `@link-necromancer/core/pure` | Browser-safe: all types, `VERDICT_PRECEDENCE`, `compareVerdicts`, `resolveConfig`, `validateConfig`, `applySeance`, `NO_HISTORY_SENTENCE`, `parseLock`, `serializeLock`, `estimateJaccard`, the lock types, `ExecutionKind`, the wildcard matcher. A test walks its imports and fails on any Node built-in or `Buffer` |
| `@link-necromancer/core/node` | Git, file selection, containment, blame, baseline, config file, `createNodePorts` |
| `@link-necromancer/core/testing` | The mock ports from `src/ports/mocks/` |

`createNodePorts` builds every production port from one HTTP client and one scheduler (`options.scheduler`, which should be the one the scan's `Runtime` uses).
## Classification Pipeline

The classifier in `src/check/index.ts` processes one canonical URL at a time. The steps run in order; each step may short-circuit with a final verdict.

### Step 1 — Scheme Check

If the URL scheme is not `http` or `https`, record `unknown/skipped` and stop. No DNS resolution is attempted.

### Step 2 — Reserved Name Check

If the hostname is `localhost`, matches `example.*`, or ends with `.test`, `.invalid`, or `.localhost`, record `unknown/skipped` and stop. No network access is attempted.

The same applies to a GitHub URL with a placeholder owner (Requirement 4.21): `isPlaceholderUrl` in `src/check/reserved.ts` checks `PLACEHOLDER_GITHUB_OWNERS` (`yourusername`, `yourorg`, `username`, compared lower case without `-` and `_`) and `PLACEHOLDER_GITHUB_REPOS` (`user/repo`, `owner/repo`, without a trailing `.git`) on `github.com`, `www.github.com` and `raw.githubusercontent.com`. Because the page is skipped, the owner lookup for `namespace-available` never runs.

### Step 3 — SSRF Guard (pre-connection)

Resolve the hostname via `DnsResolver.resolve()`. If the hostname is an IP literal, skip DNS and run `checkIp` directly against the literal.

A `DnsResult` with status `nxdomain` advances to Step 4. A `DnsResult` with status `error` or `nodata` records `unknown/skipped` and stops (DNS errors must not be misclassified as ghost or vampire).

For a successful `DnsResult` (`status: 'ok'`), check every address in `addresses` against all blocked ranges:
- Private: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`
- Loopback: `127.0.0.0/8`, `::1`
- Link-local: `169.254.0.0/16`, `fe80::/10`
- CGNAT: `100.64.0.0/10`
- Multicast: `224.0.0.0/4`, `ff00::/8`
- Cloud metadata endpoint: `169.254.169.254`
- This-network: `0.0.0.0/8`
- Unspecified IPv6: `::`
- Unique-local IPv6: `fc00::/7`
- IPv4-mapped IPv6 equivalents of all IPv4 ranges above (including hex form e.g. `::ffff:7f00:1`)

The production `checkIp` implementation uses `node:net`'s `BlockList` class (built-in, no new dependency) which correctly handles `::ffff:` prefix forms.

If any resolved IP is in a blocked range, record `unknown/skipped` with `evidence.ssrfRejected = true` and stop.

Store all approved IPs as `approvedIps: string[]` and register them in the shared hostname→approvedIPs map before calling `ports.http.fetch()`. The `HttpClient`'s `lookup` callback reads from this map so the connection uses only the pre-approved IPs (using `autoSelectFamily: true` so both IPv4 and IPv6 work). Mock implementations in tests receive `approvedIps` and can assert it without performing real DNS.

### Step 4 — DNS NXDOMAIN Branch

If `DnsResolver.resolve()` returned `nxdomain`:

1. Call `RdapClient.lookup(etld1)`, where `etld1` is the ICANN registrable domain (`tldts` with private suffixes off; `<name>.herokuapp.com` → `herokuapp.com`). Private-suffix hosts are not registry objects, so looking them up would return `notFound` for a domain nobody can buy.
2. If RDAP returns `notFound` (authoritative 404 — domain not found): record `vampire/domain-available` with confidence 0.95.
3. If RDAP returns `registered` (domain exists but DNS is broken): record `ghost/dns-nxdomain` with confidence 0.95.
4. If RDAP returns `unsupportedTld` or `error` (many country domains have no RDAP service): call `DnsResolver.resolveNs(etld1)`. If the host is not `etld1` itself and the answer lists nameservers, the domain is registered and only the host is gone: record `ghost/dns-nxdomain` with confidence 0.9. If there are no nameservers, the lookup fails, or the missing host is `etld1` itself, record `unknown/skipped`, because a registered domain and a free one look the same then.

Stop after this branch.

### Step 5 — HTTP GET

All outbound HTTP requests go through `guardedFetch` (`src/check/ssrf.ts` or `src/check/guarded-fetch.ts`), the single entry point for every HTTP call in `packages/core` (classifier, séance, soft-404 probe, resurrector, sitemap crawler). It:
- Runs the scheme check.
- Calls `DnsResolver.resolve()` and checks all IPs against every blocked range.
- Collects the approved IPs.
- Calls `ports.http.fetch()` with `redirect: 'manual'` and the `approvedIps` list.
- If the response is a 3xx, applies the SSRF guard to the Location header URL and loops (up to 10 hops total).
- Returns the final `HttpResponse` and the full redirect chain (tracked internally by `guardedFetch`).

No module calls `ports.http.fetch` directly; all go through `guardedFetch`.

The main GET sends:
- `User-Agent: LinkNecromancer/<version>` (no URL until the project's public repository exists; a caller may pass a full `User-Agent` string instead)
- `signal`: AbortSignal with 10-second timeout
- `approvedIps`: the IPs approved by the SSRF guard for the current hop's hostname

Buffer the final response body up to 2 MB. The buffered body is reused by all subsequent checks (soft-404 probe, parked check, fragment check, séance) without issuing a second request.

**Retry policy**: On status 403, 429, 999, any 5xx, timeout, or refused connection — retry up to 2 more times with exponential backoff. If a `Retry-After` header is present, wait at most 30 seconds before the next attempt. Backoff sleeps happen outside any Scheduler permit; a fresh permit is acquired for each attempt.

### Step 6 — Status Dispatch

Dispatch on the **final hop's** status after following the full redirect chain via `guardedFetch`.

**Redirect chain classification**:
- A chain is `wanderer/permanent-redirect` only when **every** hop was 301 or 308 AND the final URL shares the same eTLD+1 as the original AND the final status is 200.
- A permanent chain whose final URL differs from the original only by a removed trailing `.git`, an added or removed trailing slash, or the letter case of the host (same scheme, port and query) is **not** a finding: no `wanderer` candidate, the link is `alive/ok` unless another check applies, and the Resurrector proposes nothing. GitHub answers every `https://github.com/owner/repo.git` (the usual `package.json` repository URL) with such a 301.
- An `http → https` upgrade on the same host (any redirect code) with a final status of 200 is `wanderer/https-upgrade`.
- 302/307 chains are judged entirely by the final response status and **never** produce `wanderer`.
- A mixed chain (e.g. a 301 followed by a 302) is judged by the final response status only; it does **not** qualify for `wanderer/permanent-redirect` because not every hop is 301/308.
- A redirect chain ending in 404 or 410 produces `ghost` with reason code `http-404` or `http-410`.
- If the redirect chain leads to a final URL with path `/` (root) on the same registrable domain (private suffixes treated as public) and the original URL had a deeper path: add `zombie/redirect-to-root` as a candidate regardless of redirect code; continue to Step 7 on the final page. Not added when the original path is an index page (`/index.<ext>`, e.g. `/index.html`, `/index.php`) or a bare language path (`/en`, `/en-us/`, `/pt-BR`, `/zh_CN/`), since those already point at the home page; and not added when the registrable domain changed (e.g. `octocat.github.io/project/` → `example.org/`), which is a move judged by the cross-domain rule below.
- Exceptions to `redirect-to-root` and `permanent-redirect` (Requirements 5.22 to 5.24, implemented in `classifyOutcome` in `src/check/http-check.ts` with `finalPageWall` and `movedToOwnSubdomain`):
  - **Sign-in and consent pages.** When a redirect ends with 200 on a sign-in or cookie consent page, neither candidate is added, Step 7 and the séance do not run on that page, and the link gets `unknown/skipped` (confidence 0): the page says nothing about the deep link, so the verdict table's `unknown` row (could not decide) applies rather than `alive/ok`. A higher-precedence candidate still wins, and `http → https` upgrades still give `wanderer/https-upgrade`. `wallUrlKind(finalUrl, originalUrl)` recognises the final URL by a sign-in or consent path segment (`login`, `signin`, `sign_in`, `sso`, `oauth`, `authorize`, `consent`, …) or by a first host label (`login`, `signin`, `auth`, `accounts`, `id`, `sso`, `consent`) on a host of at least three labels, counting only segments and labels the original URL did not have (`github.com/old-org/oauth2` → `github.com/new-org/oauth2` is a move, not a sign-in page). `documentWall` recognises the document by a password field, a sign-in title, or a consent title or first heading; these count only on a page with fewer than 150 words of body text (`CHALLENGE_TEXT_MAX_WORDS`) whose title and body text outside forms do not read as a not-found page and which has no strong spam match (`spamMatch` in `src/seance/hijack.ts`). So an article titled "Using HTTP cookies", a deleted forum topic with a header login box, and a hijacked gambling page titled "Login & Daftar" or carrying a login form are checked as usual. When the original URL is itself a sign-in or consent URL, `finalPageWall` judges the document as without a redirect (only a challenge counts). Example: `https://ollama.com/settings` → `https://signin.ollama.com/?client_id=…` is `unknown/skipped`.
  - **Pages that moved to their own subdomain.** When the redirect stays within the registrable domain, changes host, and the first label of the final host contains the original URL's last path segment (both lower-cased with `-` and `_` removed; segments under two characters ignored), `redirect-to-root` is not added. An all-301/308 chain is `wanderer/permanent-redirect` (0.9); any other chain is judged by the final status. Examples: `hexdocs.pm/nimble_options` → `nimble-options.hexdocs.pm/`, `e2b.dev/docs` → `docs.e2b.dev/`. `gitter.im/vuejs/vue` → `app.gitter.im/` stays `redirect-to-root`.
  - **Bot challenges with status 200.** A final 200 HTML page that is a bot challenge, with or without a redirect, gives `unknown/skipped` (confidence 0) and nothing else: no `redirect-to-root`, no `wanderer`, no Step 7 and no séance. Only `vampire/hostile-redirect`, decided before the wall check, still applies. Without a redirect, only a challenge is recognised; a link may point at a sign-in page on purpose. What counts as a challenge is listed under Step 7.
- Cross-domain redirect: run the parked check on the redirect destination. If the destination matches parked or marketplace patterns: `vampire/hostile-redirect` with confidence 0.85. Otherwise, if **every** hop in the chain was 301 or 308 and the final status is 200: add a `wanderer/permanent-redirect` candidate with confidence 0.60 and continue to Step 7 on the final page. If the chain is not all-301/308: judge by the final response status only (no wanderer candidate).

**Non-redirect final status table**:

| Status / Condition | Verdict | Reason code | Confidence |
|---|---|---|---|
| 404 | `ghost` | `http-404` | 1.0 |
| 410 | `ghost` | `http-410` | 1.0 |
| TCP connection refused on every attempt | `ghost` | `connection-refused` | 0.8 |
| 403 | `unknown` | `http-403` | 0 |
| 429 | `unknown` | `http-429` | 0 |
| 999 | `unknown` | `http-999` | 0 |
| 5xx | `unknown` | `http-5xx` | 0 |
| Timeout (all retries exhausted) | `unknown` | `timeout` | 0 |
| TLS error | `unknown` | `tls-error` | 0 |

Non-200/non-redirect statuses not explicitly listed above: record `unknown/skipped`.

Two 404s are not judged (`unknown/skipped`, confidence 0):
- **GitHub pages for signed-in users** (Requirement 5.26): `isSignedInOnlyGithubPage` in `src/check/http-check.ts` matches a final URL `/<owner>/<repo>/stargazers` or `/<owner>/<repo>/watchers` on `github.com` or `www.github.com`. GitHub answers 404 there to anybody not signed in. The owner lookup for `namespace-available` still runs, since it uses the API and not this page.
- **Service origins** (Requirement 5.25): decided per finding in `classify` (`src/check/index.ts`), because only the finding has occurrences. `isServiceOrigin` in `src/check/service-origin.ts` is true for a bare origin (path `/`, no query) when there is at least one occurrence and none comes from a document (`isDocumentOccurrence`: Markdown link, image or autolink; an HTML `<a>`, which is the only kind with `openTagEnd`; a bare URL in a `.md`, `.markdown`, `.mdx`, `.rst`, `.txt` or `.text` file or in an extensionless `README`, `LICENSE` and similar). The `http-404` candidate is replaced with `unknown/skipped`, and Step 8 does not run. The shared page check and its cache entry are unchanged.

For wanderer and redirect-to-root candidates: continue to Step 7 on the final page (do not short-circuit before soft-404 and fragment checks).

### Step 7 — 200 HTML Checks (run in parallel, precedence applied after)

For a 200 response with an HTML content type (including final pages reached via redirect), run these checks concurrently:

**Redirect-to-root**: already flagged as a candidate in Step 6; no further action needed here.

**Soft-404 probe** (`src/check/soft-404.ts`):
Append a random 20-character alphanumeric segment to the same scheme and host, send a GET request via `guardedFetch`, and compute Shingle Jaccard similarity between the main text of both pages. If the probe also returns 200 and similarity ≥ 0.9, flag as potential `zombie/soft-404` with confidence 0.85.

Soft-404 exceptions: no candidate when `detectWall` finds the page is a sign-in wall (password field, sign-in title or sign-in URL; the document signals with the limits of Requirement 5.22), a cookie consent page or a bot challenge, or when the probe was redirected to a sign-in or consent URL. A site that answers every path with one of these pages says nothing about the linked page. Not-found wording is matched with typographic apostrophes read as plain ones (`doesn’t exist`).

Bot challenge recognition (`documentWall` in `src/check/soft-404.ts`), used by the soft-404 exception and by Step 6:
- Always a challenge: a challenge element (`#challenge-form`, `#challenge-running`, `#challenge-stage`, `#cf-challenge-running`, `#cf-please-wait`, `.cf-browser-verification`, `#px-captcha`, `#sec-if-cpt-container`); a script or iframe source containing `/cdn-cgi/challenge-platform/` or `captcha-delivery.com`; an inline script containing `_cf_chl_opt` or `__cf_chl_`.
- A captcha widget (reCAPTCHA, hCaptcha, Turnstile, `#captcha`) is a challenge on an archive.today host, or on a page with fewer than 80 words of body text (`CAPTCHA_PAGE_MAX_WORDS`). A sign-up form with a captcha on a page with real content is not, and neither is an article whose comment form loads Turnstile from `challenges.cloudflare.com`.
- Challenge wording (`CHALLENGE_TEXT` in the title, such as "Just a moment", "Attention Required", "Client Challenge", "Security check"; `CHALLENGE_HEADING` in the first `h1` or `h2`, such as "One more step") is a challenge only on a page with fewer than 150 words of body text (`CHALLENGE_TEXT_MAX_WORDS`). Interstitials carry a few sentences at most (Imperva's "Pardon Our Interruption" is about 90 words); an article titled "How CAPTCHA works" has hundreds and is checked as usual. Khan Academy's "Client Challenge" page and Cloudflare's "Just a moment..." page have almost no other text and are found.
- Body words are counted over the first 4,000 characters of visible body text.

**Parked check** (`src/check/parked.ts`):
Call `dns.resolveNs(etld1)` and compare against the known list of parking nameservers (Sedo, Bodis, ParkingCrew, Above, Afternic, Dan, and others). Also scan the buffered page body for parking signature strings such as "this domain is for sale". If either matches, flag as potential `vampire/parked` with confidence 0.9.

**Fragment check** (`src/check/fragment.ts`):
Fragment checks run **per occurrence** (not per canonical URL), each using the occurrence's own `fragment` field against the already-fetched DOM. If the original URL contained a `#fragment`, search the buffered page DOM for an element whose `id` or `name` attribute equals the fragment value. For pages served from GitHub-rendered Markdown, also accept `id="user-content-<fragment>"` and the GitHub heading-slug form (lowercase, non-alphanumeric replaced with hyphens, consecutive hyphens collapsed). If no matching element is found, flag as potential `zombie/fragment-missing` with confidence 0.95.

### Step 8 — Re-Registration Check

Runs only when `linkedAt` is known. Retrieve the RDAP record for the ICANN eTLD+1 (private suffixes off, as in Step 4). If RDAP returns `registered` and `registrationDate` is non-null and after `linkedAt`, record a re-registration signal. If `registrationDate` is null, skip this check.

The re-registration signal is not resolved to a final verdict in the per-URL pipeline; it is carried forward for Phase C resolution (see Three-Phase Scan below).

### Step 9 — Séance

Séance budget allocation and execution happen at scan level (Phase B and C), not inside the per-URL pipeline. See the Three-Phase Scan section below.

Within the per-URL pipeline, Step 9 only marks whether the URL is **séance-eligible**: final status was 200, `linkedAt` is known, séance is enabled, and the URL has not been excluded by the budget (determined in Phase B).

If eligible and allocated, the séance procedure is:
1. Call `WaybackClient.cdxQuery()` with `statusFilter: [200]`, `nearDate: linkedAt`, `windowDays: 365`.
2. Select the capture closest in time to `linkedAt`.
3. If no suitable capture exists: mark séance as "not run".
4. Fetch the raw capture via `WaybackClient.fetchCapture()` using the `id_` URL.
5. Extract main text from both the live page body and the archived capture using `linkedom` + `@mozilla/readability`.
6. Tokenise each text to lowercase words, build 5-word shingles, compute Jaccard similarity `J`. Drift = `1 − J`. Define `J(empty, empty) = 1`.
7. Compute séance confidence: `confidence = 0.5 + 0.5 * (drift / 1.0) * closeness` where `closeness = 1 - min(daysDiff, 365) / 365`.
8. If drift ≥ `seance.driftThreshold` (default 0.6) and no higher-precedence verdict applies: flag as potential `zombie/content-drift`.
8a. Hijack check (`src/seance/hijack.ts`): when both texts are non-empty, drift ≥ 0.8, the live title and text strongly match one spam category (gambling with the common Indonesian, Turkish, Thai and Vietnamese terms, adult content, pharmacy spam, payday loans) and the archived copy is not about that category, flag `vampire/page-hijacked` with confidence 0.9 and set `evidence.hijack = { category, terms }` (at most five terms, from the term list, never copied from the page). A strong match: at least three distinct terms, at least four matches, at least one match per 200 words, and one term in the title or the first 1,000 characters of the text; longer terms are counted first and their spans blanked, so a phrase is not counted twice. The archived copy is about the category when it has two or more distinct terms of it or one in its title. The check runs in `applySeance`, so it applies to direct links and to same-domain and cross-domain redirects alike, and is rebuilt whenever séance evidence changes.
9. Store both texts and the word-level diff (from the `diff` package) in `evidence.seance`.

Séance and resurrection code calls `ports.wayback` directly. The production `WaybackClient` (`src/ports/wayback-impl.ts`) takes the process-wide `web.archive.org` slot itself (1 concurrent, 2 s gap, exponential backoff on 429); wrapping its calls in `Scheduler.run('web.archive.org', ...)` as well would wait forever for the slot it already holds.

### Three-Phase Scan

The scan-level orchestration in `scan()` runs in three phases:

**Phase A — Check pass**: Run Steps 1–8 for all URLs concurrently via the Scheduler. Collect `checkResult` per URL including any re-registration signal. Mark each URL as séance-eligible or not.

**Phase B — Séance budget allocation**: Sort séance-eligible URLs: re-registration signal first, then oldest `linkedAt`. Take up to `seance.maxLinks` (default 100). URLs over budget are marked skipped.

**Phase C — Séance and final resolution**: Run séance (Step 9) for allocated URLs. Then resolve the final verdict per URL using this table:

**Re-registration resolution table**:

| Re-registration signal | Séance drift | Parked check | Final verdict |
|---|---|---|---|
| yes | ≥ 0.8 | any | `vampire/domain-reregistered`, confidence 0.9 (verified) |
| yes | < 0.8 | no match | removes vampire candidate; URL can still be `zombie/content-drift` if drift ≥ 0.6 |
| yes | séance not run | no match | `vampire/domain-reregistered`, confidence 0.6, `unverified: true` |

### Step 10 — Precedence Resolution

Apply the first matching verdict from the candidates collected above:

1. `vampire` (any reason code)
2. `ghost`
3. `zombie`
4. `wanderer`
5. `alive`
6. `unknown`

Within the `vampire` verdict, reason codes are prioritised in this order: `domain-available` > `parked` > `hostile-redirect` > `page-hijacked` > `domain-reregistered` > `namespace-available`.

If no candidate verdict was set, the result is `alive/ok`.

## SSRF Guard and guardedFetch Implementation (`src/check/ssrf.ts`)

`guardedFetch` is the **single entry point** for every outbound HTTP request in `packages/core` — classifier, séance live-fetch, soft-404 probe, resurrection candidate verification, and sitemap crawls. No module calls `ports.http.fetch` directly.

```typescript
// src/check/ssrf.ts (excerpt)
export interface SsrfResult =
  | { ok: true; approvedIps: string[] }
  | { ok: false };

export interface RedirectHop {
  url:    string;
  status: number;
}

export function checkIp(ip: string): boolean; // true = safe, false = blocked

export async function guardedFetch(
  url:       string,
  options:   Omit<HttpRequestOptions, 'approvedIps'>,
  ports:     Pick<Ports, 'http' | 'dns'>,
  scheduler: Scheduler,
  maxHops?:  number, // default 10
): Promise<{ response: HttpResponse; redirectChain: RedirectHop[] }>;
```

Each entry in `redirectChain` records both the URL that was fetched and the HTTP status code returned by that hop. This lets the classifier determine whether every hop was 301 or 308 (required for `wanderer/permanent-redirect`) without re-examining the response after the fact.

`guardedFetch` loop:
1. Parse the current URL; if scheme is not `http`/`https`, throw.
2. If hostname is an IP literal, run `checkIp` directly; skip DNS.
3. Otherwise call `dns.resolve(hostname)`. On `nxdomain`/`nodata`/`error`, throw with appropriate code.
4. For `ok` status, filter addresses through `checkIp`. If any original address was blocked (or all were), throw SSRF rejection.
5. Call `ports.http.fetch(currentUrl, { ...options, approvedIps })` through the Scheduler.
6. If status is 3xx and `Location` header present: apply steps 1–5 to Location URL; increment hop counter; if hop count > `maxHops`, throw.
7. Return final `HttpResponse` and accumulated redirect chain.

The production `HttpClient` implementation (`src/ports/http-impl.ts`) is built on an `undici` `Agent` (not `Client`):
- The `Agent` is constructed once with a `connect` option whose `lookup` callback consults a **shared `Map<hostname, string[]>`** (hostname → approved IPs) that `guardedFetch` populates before each hop. The lookup callback reads from this map and throws if the hostname is absent (i.e. the SSRF guard has not approved it), so DNS is never re-resolved at connection time.
- `autoSelectFamily: true` is set so both IPv4 and IPv6 work.
- The origin keeps the original `scheme + host + port` so `Host`, SNI, and certificate validation stay correct (no IP-in-origin).
- Tests inject a `MockAgent` as the `undici` dispatcher; the production `Agent` is the default.

The `checkIp` function uses `node:net`'s `BlockList` class (built-in, no new dependency) which correctly handles `::ffff:` prefix forms including hex notation (e.g. `::ffff:7f00:1`).

## Scheduler Design (`src/scheduler/`)

```typescript
// waybackSlot is a process-wide singleton (module-level export)
export const waybackSlot: WaybackSlot;

export class Scheduler {
  private globalSemaphore: Semaphore;             // 16 permits (configurable)
  private hostSemaphores: Map<string, Semaphore>; // 2 permits per host (eTLD+1, configurable)

  constructor(config?: { globalConcurrency?: number; perHostConcurrency?: number }) {
    this.globalSemaphore = new Semaphore(config?.globalConcurrency ?? 16);
    this.hostSemaphores  = new Map();
    // waybackSlot is imported from module level — shared across all Scheduler instances
  }

  /**
   * Wraps exactly ONE network attempt (one ports.http.fetch, one DNS call,
   * one RDAP call, etc.) — not a whole pipeline step.
   *
   * Backoff sleeps between retries happen OUTSIDE the permit. The retry loop
   * calls run() fresh for each attempt.
   *
   * host should be the eTLD+1 for ordinary hosts.
   * For Wayback requests, pass host = 'web.archive.org'; the shared WaybackSlot
   * enforces the 2-second gap and exponential backoff on 429.
   */
  async run<T>(host: string, fn: () => Promise<T>): Promise<T>;
}
```

**Semaphore** (`src/scheduler/semaphore.ts`): a counting semaphore implemented with a Promise queue. `acquire()` waits for a permit; `release()` returns a permit.

**WaybackSlot** (`src/scheduler/wayback-slot.ts`):
- Module-level singleton, shared across all `Scheduler` instances and parallel `scan()` calls.
- 1 permit semaphore.
- Tracks `lastRequestAt: number` (timestamp in ms).
- Before releasing control to `fn()`, waits until `Date.now() - lastRequestAt >= 2000`.
- On 429 from the Wayback client, applies exponential backoff starting at 2 s, doubling on each retry, capped at 30 s. Backoff sleeps are outside the permit.

HTTP requests (through `guardedFetch`, including RDAP and sitemap fetches) and GitHub API calls go through the Scheduler; DNS lookups run outside it, and Wayback calls go straight to `ports.wayback`, whose production client takes the shared `web.archive.org` slot itself. Each call to `Scheduler.run()` wraps exactly one network attempt. The Scheduler is constructed once per `scan()` call (or passed in via `Runtime`) and shared across all concurrent pipeline steps.

## Cache Interface and Implementations (`src/cache/`)

```typescript
export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlMs: number): Promise<void>;
  has(key: string): Promise<boolean>;
}
```

**Cache keys**:

| Key pattern | TTL | Used for |
|---|---|---|
| `http:<canonicalUrl>` | 24 h (86 400 000 ms) | HTTP check result |
| `cdx:<canonicalUrl>?<serialised options>` | 7 days (604 800 000 ms) | CDX query result (keyed by URL and options) |
| `rdap:<etld1>` | 7 days (604 800 000 ms) | RDAP registration record |
| `dns-ns:<etld1>` | 7 days (604 800 000 ms) | NS records |

**InMemoryCache** (`src/cache/memory.ts`):

```typescript
export class InMemoryCache implements Cache {
  private store = new Map<string, { value: unknown; expiresAt: number }>();

  async get<T>(key: string): Promise<T | undefined> {
    const entry = this.store.get(key);
    if (!entry || Date.now() > entry.expiresAt) return undefined;
    return entry.value as T;
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== undefined;
  }
}
```

Scoped to one `scan()` call; discarded when the call completes.

**DiskCache** (`src/cache/disk.ts`): implements `Cache` backed by `.necromancer/cache/`. Each entry is stored as a JSON file named `<sha256(key)>.json` containing `{ value, expiresAt }`. `Date` fields within cached values are stored as ISO 8601 strings and **revived back to `Date` objects by the cache layer** on read (not by callers). RDAP and DNS error results (`status: 'error'`) are **never cached**; only `registered`, `notFound`, and `unsupportedTld` RDAP results and successful DNS results are stored. Writes go to a `.tmp` file first, then `fs.rename` (atomic on POSIX; on Windows, retried up to 3 times on `EBUSY`/`EPERM`). Used only by the CLI surface; the web surface uses `InMemoryCache` only.

## Components and Interfaces

Each component below maps to one or more modules under `packages/core/src/`. All cross-component communication goes through the TypeScript interfaces defined in `src/ports/` or through the typed function signatures in the public API; no component imports another's internal implementation directly.

### Extractor

**Purpose**: Find every `http(s)` URL in a repository file, record its location and kind, and obtain `linkedAt` via the `BlameProvider`.

**Interface**:
```typescript
interface Extractor {
  extractUrls(content: Buffer, file: string, blame: BlameProvider, config: NecroConfig): Promise<Occurrence[]>;
}
```

**Responsibilities**:
- Accept `content` as `Buffer` (not `string`). All parsers receive the buffer decoded to string; a single helper converts UTF-16 character indices to byte offsets (BOM-aware: the U+FEFF BOM is kept in the decoded string so parser character indices remain valid; the helper computes `Buffer.byteLength(str.slice(0, charIndex), 'utf8')` on the decoded string to get the correct byte offset regardless of BOM presence).
- Use `sourceCodeLocationInfo` from `parse5` for precise attribute byte positions in HTML files.
- Dispatch to the correct parser (unified/remark-gfm for Markdown/MDX, rehype/parse5 for HTML, field extraction for `package.json`, bare-URL regex for all other text files).
- Record `rawUrl` (the URL exactly as written, before any decoding) and `nodeRange` alongside `byteRange` (URL-only range). For Markdown inline links, `nodeRange` covers the entire `[text](url)` node. For HTML `<a>` elements, `nodeRange` covers the full element from the opening `<a` through the closing `</a>` (used by unlink to avoid a dangling close tag); a separate `openTagEnd` offset marks the end of the opening tag and serves as the insertion point for Robust Links attributes.
- Record file path as POSIX-relative from scan root (forward slashes, no leading `./`), normalised using `path.posix`.
- Record file path, line, column, `PatchRange`, `kind`, `linkText`, and `linkedAt` for every occurrence.
- Record `unknown/skipped` without network access for non-`http(s)` schemes and `ignoreUrls` matches.
- Drop, without a skipped record, every hit with template text (Requirement 2.10). `hasTemplateText` and `followedByPlaceholder` in `src/extract/template.ts` run on every handler's hits in `extractUrlsWithSkipped`, before byte offsets are computed; each kept hit's offsets come from the source text, so dropping one never moves another.
- End a bare URL and a GFM autolink literal before `][` (`cutAtReferenceBracket` in `src/extract/bare-url.ts`, Requirement 2.11).
- Skip `<link rel="preconnect">` and `rel="dns-prefetch"` (Requirement 2.12): the HTML extractor checks the parsed `rel`; the bare-URL extractor (`insideConnectionHint`) looks back for an enclosing `<link` tag in JSX, MDX and other text and reads its `rel` (quoted, unquoted or `rel={'…'}`). `<Link>` (a component) does not count.

### Normalizer

**Purpose**: Reduce URL variants to a single canonical form so that equivalent URLs are checked exactly once.

**Interface**:
```typescript
interface Normalizer {
  normalizeUrl(url: string): string;
}
```

**Responsibilities**:
- Lower-case scheme and host.
- Remove default ports (80 for `http`, 443 for `https`).
- Percent-encode per RFC 3986 and decode over-encoded sequences.
- Convert IDN hostnames to ACE (punycode) for network operations; preserve original form for display.
- Strip the `#fragment` for the canonical URL while retaining the fragment on the `Occurrence`.

### SSRF Guard

**Purpose**: Reject any outbound connection attempt that targets an internal or reserved IP address, and serve as the single gateway for all outbound HTTP requests in `packages/core`.

**Interface**:
```typescript
type SsrfResult = { ok: true; approvedIps: string[] } | { ok: false };

interface SsrfGuard {
  check(hostname: string, dns: DnsResolver): Promise<SsrfResult>;
  checkIp(ip: string): boolean;   // synchronous range check; true = safe, false = blocked
}
```

**Responsibilities**:
- Provide `guardedFetch`: the single entry point for all outbound HTTP calls across all modules (classifier, séance, soft-404 probe, resurrector, sitemap crawler). No module calls `ports.http.fetch` directly.
- If hostname is an IP literal, run `checkIp` directly; skip DNS.
- Resolve the hostname and check every returned IP against all blocked ranges.
- Return `approvedIps` (the full list of IPs that passed) on success; `guardedFetch` stores these in the shared hostname→approvedIPs map so the HTTP client's `lookup` callback can resolve the hostname without re-doing DNS.
- Re-run on every redirect hop target before the hop is followed (managed by `guardedFetch`).
- Use `node:net`'s `BlockList` for `checkIp`, which handles `::ffff:` prefix forms including hex notation.

### Classifier

**Purpose**: Execute the full 10-step classification pipeline for one canonical URL and produce a `Finding`.

**Interface**:
```typescript
interface Classifier {
  classify(
    canonicalUrl: string,
    occurrences: Occurrence[],
    ports: Ports,
    cache: Cache,
    scheduler: Scheduler,
    config: NecroConfig,
  ): Promise<Finding>;
}
```

**Responsibilities**:
- Orchestrate all pipeline steps (scheme check, reserved-name check, SSRF guard, DNS/RDAP branch, HTTP GET with retry, status dispatch, 200 HTML checks, re-registration check, séance, precedence resolution).
- Assign confidence scores per the thresholds in `requirements.md`.
- Populate `Finding.evidence` with every signal collected.

### Séance

**Purpose**: Compare a live page against its Wayback Machine snapshot from around `linkedAt` and compute content drift.

**Interface**:
```typescript
interface SeanceRunner {
  run(url: string, liveBodyText: string, linkedAt: Date, ports: Ports, config: SeanceConfig): Promise<SeanceResult>;
}
```

**Responsibilities**:
- Query CDX API for a 200-status capture within 365 days of `linkedAt`.
- Fetch the raw `id_` capture.
- Extract main text from both pages via `linkedom` + `@mozilla/readability`.
- Build 5-word shingles, compute Jaccard similarity, derive drift.
- Store both texts and the word-level diff in the result.
- Route all Wayback requests through the Scheduler's `web.archive.org` slot.

### Resurrector

**Purpose**: Find and rank `FixCandidate` values for a broken `Finding`.

**Interface**:
```typescript
interface Resurrector {
  resurrect(finding: Finding, ports: Ports, config: NecroConfig): Promise<FixCandidate[]>;
}
```

**Responsibilities**:
- Try fix sources in the fixed pipeline order: live redirect, archived redirect, GitHub rename, GitHub file move, sitemap match, snapshot pin.
- Live-redirect is also tried for `wanderer` verdicts (not just `ghost`/`zombie`), but NOT for `zombie/redirect-to-root` (the site root is not the right fix).
- Stop after the first verified candidate (first-verified-wins), but retain all subsequent candidates as alternatives.
- Sort alternatives by confidence descending; ties broken by pipeline source order (`live-redirect` first, `snapshot-pin` last).
- Verify candidate URLs with the full classifier (`createTargetVerifier` in `src/check/index.ts`: Steps 1–7 and 10, no fragment, no séance) before proposing them, so no fix points at a parked, hijacked, soft-404 or dead page; only `alive` targets are accepted.
- Never propose a URL on a `vampire` domain.
- For `vampire` findings: pin to last pre-takeover capture or propose `unlink`.
- All resurrection HTTP calls go through `guardedFetch`.

### Patcher

**Purpose**: Replace broken URL bytes in a file without altering any other content.

**Interface**:
```typescript
interface Patcher {
  applyPatch(fileBytes: Buffer, range: PatchRange, rawUrl: string, newUrl: string): Buffer;
  applyFixes(findings: Finding[], config: FixConfig, dryRun: boolean, ioOrOptions?: PatchIo | ApplyFixesOptions): Promise<PatchSummary>;
}
```

**Responsibilities**:
- Replace only the bytes within each `PatchRange`; leave all other bytes unchanged.
- Before patching: (1) if bytes at `byteRange` equal `rawUrl`, apply the replacement; (2) else if bytes at `[byteRange.start, byteRange.start + Buffer.byteLength(newUrl))` equal `newUrl`, return the buffer unchanged (already patched — idempotence); (3) else throw `NecroError` with `code: 'PATCH_CONFLICT'` (the byte range no longer matches the expected content).
- Enforce `fix.minConfidence` (default 0.9) and the vampire-domain guard before applying any fix.
- Skip any occurrence where `kind = 'bare-url'` — bare-URL occurrences are never auto-fixed; a finding is skipped entirely only when all its occurrences are bare-URL.
- Preserve CRLF, UTF-8 BOM, and non-ASCII bytes outside the replaced ranges.
- For unlink: replace the bytes at `nodeRange` with the link-text bytes. For HTML `<a>` elements, `nodeRange` covers the full element from the opening `<a href="...">` through the closing `</a>` so no dangling close tag is left. For Markdown `[text](url)`, `nodeRange` covers the entire `[text](url)` node.
- For HTML snapshot pins, use `openTagEnd` (the insertion point inside the opening `<a>` tag) to inject Robust Links attributes (`data-originalurl`, `data-versiondate`, `data-versionurl`) without touching the element's content or closing tag.
- For Markdown annotate style, append the `([archived](...))` suffix after `nodeRange.end`.
- The three-step check above guarantees idempotence: a second call finds bytes at the range already equal `newUrl` and returns the buffer unchanged.

### Scheduler

**Purpose**: Enforce global (16) and per-host (2) concurrency limits and the `web.archive.org` politeness policy.

**Interface**:
```typescript
interface IScheduler {
  run<T>(host: string, fn: () => Promise<T>): Promise<T>;
}
```

**Responsibilities**:
- Acquire a global semaphore permit and a per-host semaphore permit before invoking `fn()`.
- For `host = 'web.archive.org'`: use the dedicated 1-permit slot with a minimum 2-second inter-request gap and exponential backoff on 429.

### Cache

**Purpose**: Avoid redundant network calls within a run (in-memory) and across runs (disk, CLI only).

**Interface**:
```typescript
export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlMs: number): Promise<void>;
  has(key: string): Promise<boolean>;
}
```

**Responsibilities**:
- `InMemoryCache`: scoped to one `scan()` call, backed by a `Map`.
- `DiskCache`: backed by `.necromancer/cache/`; used only by the CLI surface.
- Enforce TTLs: HTTP check results 24 h; CDX, RDAP, DNS-NS results 7 days.

### Report Formatters

**Purpose**: Serialise `Finding[]` into one of four output formats.

**Interface**:
```typescript
interface ReportFormatter {
  format(
    findings:      Finding[],
    config:        NecroConfig,
    fileContents?: Map<string, Buffer>,
  ): string;
}
```

**Responsibilities**:
- JSON: full `Finding[]` with all fields.
- SARIF 2.1.0: rules per reason code (`NECRO-<VERDICT>-<REASON-CODE>`), severity via `VERDICT_SARIF_LEVEL`, `unverified` in properties bag.
- Markdown: grouped by verdict, vampire group first, `[unverified]` marker.
- Unified diff patch: the edits `applyFixes` would make (`planFileEdits`), as hunks.

---

## Report Formatters (`src/report/`)

All formatters receive `Finding[]`, `ReportFormat`, `NecroConfig`, and an optional `fileContents?: Map<string, Buffer>` (file path → raw bytes). They return a `string` synchronously and perform no network access. The patch formatter **requires** `fileContents`; all other formatters ignore it.

### JSON Formatter (`src/report/json.ts`)

Serialises the full `Finding[]` array. Each entry includes: source file path (POSIX-relative), line, column, original URL, canonical URL, `fragment`, verdict, reason code, confidence, `unverified` flag, evidence, `fixes`, and the full `occurrences` array with POSIX paths.

### SARIF 2.1.0 Formatter (`src/report/sarif.ts`)

Produces a valid SARIF 2.1.0 JSON document:
- One SARIF `rule` per reason code. Rule IDs follow the pattern `NECRO-<VERDICT>-<REASON-CODE>` in upper-case with hyphens (e.g. `NECRO-VAMPIRE-PARKED`, `NECRO-GHOST-HTTP-404`).
- `level` mapped via `VERDICT_SARIF_LEVEL`.
- Each `Finding` emits one SARIF `result` **per occurrence** (not per Finding), each with its own `physicalLocation` referencing the POSIX-relative source file and line. All occurrences for a finding share the same `ruleId`. A `relatedLocations` array groups all occurrences of a finding.
- `unverified` findings include a `"necro/unverified": true` property in the SARIF `result` properties bag.
- Baseline hashes are computed on the POSIX path so they are consistent across OS.

### Markdown Formatter (`src/report/markdown.ts`)

Groups findings by verdict. Vampire findings appear before all other groups. Within each group, findings are listed with POSIX-relative source file path, URL, reason code, and confidence. `unverified` findings include an `[unverified]` marker.

### Unified Diff Patch Formatter (`src/report/patch.ts`)

Produces a preview of `applyFixes`: the edits come from `planFileEdits` in `src/patch`, so the fix selection (only `autoApply` candidates at or above `fix.minConfidence`, never a vampire domain, never an unsafe URL, never a bare URL) and the edits (replace, unlink, annotate, Robust Links) are the patcher's own, and `git apply` of the report gives the bytes `applyFixes` writes. A file that no longer matches its offsets throws `NecroError('PATCH_CONFLICT')`, as in `applyFixes`. Line breaks and other control characters in URLs and file names are escaped in the preamble. `fileContents` is **required** for the patch formatter; when absent, `formatReport` throws `NecroError` with `code: 'UNSUPPORTED_FORMAT'`. When provided, the formatter includes 3 context lines each side. `unverified` markers go in the diff **preamble** (before the first `@@` line), not inside a hunk (a comment inside a hunk causes `git apply` to reject). Findings with no `FixCandidate` are omitted.

## Resurrection Pipeline (`src/resurrect/`)

The Resurrector tries fix sources in this fixed pipeline order. The first source that returns a verified live candidate wins; remaining candidates are retained as alternatives sorted by confidence descending, ties broken by pipeline source order.

| Order | Source | Module | Confidence | Auto-apply |
|---|---|---|---|---|
| 1 | Live 301/308 redirect, same registrable domain | `live-redirect.ts` | 0.98 | yes |
| 2 | CDX 3xx archived redirect, target verified live and not vampire: 301/308 on the same registrable domain / any other redirect | `archived-redirect.ts` | 0.90 / 0.60 | yes / no |
| 3 | GitHub repository rename or transfer, renamed URL is live | `github-rename.ts` | 0.90 | yes |
| 4 | GitHub file moved to new path in default branch tree | `github-move.ts` | 0.75 | no |
| 5 | Sitemap slug match (robots.txt + `/sitemap.xml`, depth 2, max 5 000 URLs) | `sitemap.ts` | 0.60–0.85 | no |
| 6 | Wayback snapshot pin (nearest 200 capture to linkedAt, or newest if unknown) | `snapshot-pin.ts` | 0.90 | yes |

The archived-redirect source (`archived-redirect.ts`) reads the `Location` header from `CaptureResponse.headers` returned by `WaybackClient.fetchCapture()`. A dead domain may have been re-registered by someone who redirected every page elsewhere, and the archive records that redirect too. So only a permanent redirect (301 or 308 in both the CDX listing and the raw capture) to the original registrable domain is auto-applied at 0.90. Every other redirect, including all temporary ones (302, 303, 307, typically login or region pages), is a suggestion at 0.60 with `autoApply: false`. Captures newer than a known takeover date (`rdapRegistrationDate` when it is after the earliest `linkedAt`, or `linkedAt` is unknown) are skipped for both tiers. The first auto-applicable target wins; otherwise the newest suggestion is returned.

For `ghost` verdicts with no live redirect or auto-applicable archived redirect found (sources 1–2 exhausted): propose snapshot pin. An archived-redirect suggestion does not suppress the pin.

`ResurrectOptions.cache` (a `ResurrectCache` from `createResurrectCache()`) shares lookups across the findings of one scan: sitemap discovery and crawl results by URL origin (robots.txt and every sitemap file), and GitHub renames and trees by repository. Entries are promises, so lookups still in progress are shared, and failed lookups stay cached rather than being retried. Without it, each `resurrect()` call uses a fresh cache.

For `zombie/content-drift` with `fix.pinDrift = true`: propose snapshot pin (auto-apply eligible). With `fix.pinDrift = false` or unset: do not propose snapshot pin.

Live-redirect is also tried for `wanderer` verdicts, but NOT for `zombie/redirect-to-root`.

For `vampire` verdicts: pin to the last Wayback capture before the domain changed hands if one exists (use CDX with `before: rdapRegistrationDate` when the registration date is after the earliest `linkedAt`, otherwise `before: linkedAt`); otherwise propose `unlink` (auto-apply eligible). For `vampire/page-hijacked`, pin the séance capture (`evidence.seance.snapshotTimestamp`), which was checked not to be spam; the live page and the live redirect target are never proposed. Vampire fixes are listed first for review in every report format and in any pull request body.

The Patcher never rewrites a URL to a domain carrying a `vampire` verdict. Remaining candidates are sorted by descending confidence, ties broken by pipeline source order.

## Patching (`src/patch/`)

`applyFixes()` iterates `findings`, skips each occurrence where `kind = 'bare-url'` (and skips the finding entirely when all its occurrences are bare-URL), then selects the highest-confidence `FixCandidate` where `autoApply = true` and `confidence >= fix.minConfidence` (default 0.9), and applies each fix by replacing the bytes in `PatchRange` with the new URL bytes.

**Guarantees**:
- Every byte outside any replaced `PatchRange` is identical to the original file.
- CRLF line endings, UTF-8 BOM, and non-ASCII characters outside the replaced ranges are preserved byte-for-byte.
- Idempotence: on a second application, bytes at `[byteRange.start, byteRange.start + Buffer.byteLength(newUrl))` already equal `newUrl`, so the patcher returns the buffer unchanged (step 2 of the three-step check). This holds even when `newUrl` has a different length than the original `rawUrl`.
- The patcher never touches a file when no applicable fix exists.
- The patcher never writes a URL whose domain carries a `vampire` verdict.

For HTML files with a snapshot-pin fix, `src/patch/robust-links.ts` uses `openTagEnd` (the offset of the closing `>` of the opening `<a>` tag, recorded by the Extractor) to inject `data-originalurl`, `data-versiondate`, and `data-versionurl` attributes inside the opening tag without touching the element content or closing tag.

For Markdown files with `fix.style = 'annotate'`, the patcher keeps the original link and appends ` ([archived](<snapshot>))` after `nodeRange.end`.

For unlink (vampire fallback), the patcher replaces the bytes at `nodeRange` with the link-text bytes. For HTML `<a>` elements, `nodeRange` covers the full `<a href="...">...</a>` element (opening tag through closing `</a>`) so no dangling close tag is left. For Markdown, `nodeRange` covers the entire `[text](url)` node.

## Confidence Reference

| Reason code | Confidence | Notes |
|---|---|---|
| `domain-available` | 0.95 | RDAP authoritative not-found |
| `domain-reregistered` | 0.9 / 0.6 | verified / unverified |
| `parked` | 0.9 | NS match or page signature |
| `hostile-redirect` (parked destination) | 0.85 | destination matched parking check |
| `page-hijacked` | 0.9 | séance drift ≥ 0.8 and the live page is spam its archived copy was not |
| `permanent-redirect` (cross-domain, all-301/308) | 0.60 | destination not parked |
| `http-404` | 1.0 | authoritative |
| `http-410` | 1.0 | authoritative |
| `dns-nxdomain` | 0.95 | domain exists, DNS broken |
| `dns-nxdomain` (nameserver fallback) | 0.9 | no RDAP answer; nameservers show the registrable domain is registered |
| `connection-refused` | 0.8 | |
| `soft-404` | 0.85 | Jaccard ≥ 0.9 |
| `redirect-to-root` | 0.75 | |
| `content-drift` | scales with drift | 0.8 at threshold (drift=0.6, closeness=1); 1.0 at drift=1 and closeness=1; formula: `0.5 + 0.5 * drift * closeness` |
| `fragment-missing` | 0.95 | |
| `permanent-redirect` | 0.9 | same domain |
| `https-upgrade` | 1.0 | |
| `ok` | 1.0 | |
| all `unknown` codes | 0 | not actionable |

Séance confidence formula: `confidence = 0.5 + 0.5 * drift * closeness` where `closeness = 1 - min(daysDiff, 365) / 365` (1 when snapshot is exactly on linkedAt, 0 when 365 days away).

## Finding Keying

Findings are keyed by `canonicalUrl + '#' + (fragment ?? '')`:
- Occurrences without a fragment share the fragment-free canonical URL key.
- Occurrences with a fragment get their own Finding key (`canonicalUrl + '#' + fragment`).
- The page fetch (HTTP GET + body buffer) is shared across all occurrences of the same canonical URL; only the fragment verdict differs.

## Error Handling

| Error type | Handling |
|---|---|
| Network error not covered by retry policy (TLS, connection refused after retries) | Caught by Classifier; recorded in `evidence`; never throws out of pipeline |
| SSRF rejection | Returns `Finding` with `unknown/skipped`; never throws |
| Extraction error on a single file | File is logged and skipped; other files continue processing |
| Séance CDX 5xx or parse failure | Séance marked "not run"; triggers `unverified` confidence if re-registration signal present; never aborts the run |
| Configuration error | Throws `NecroError` with `code: 'INVALID_CONFIG'` before any network activity begins |
| Patch conflict (overlapping ranges) | Throws `NecroError` with `code: 'PATCH_CONFLICT'`; no file is written |

All public API functions (`scan`, `checkUrl`, `runSeance`, `resurrect`, `applyFixes`, `formatReport`) propagate only `NecroError` for configuration and patch-conflict errors. All other errors are absorbed and recorded in `Finding.evidence`.

## Correctness Properties

The following properties hold for all valid inputs. They are verified by the property-based tests described in the Testing Strategy section.

### Property 1: Normalization idempotence

For all valid URL strings `u`, `normalize(normalize(u)) === normalize(u)`.

**Validates: Requirements 3.8**

### Property 2: Normalization equality

For all pairs `(u1, u2)` that represent the same resource (differing only in IDN/punycode, default port, fragment, or scheme case), `normalize(u1) === normalize(u2)`.

**Validates: Requirements 3.9**

### Property 3: SSRF guard completeness

For all IP addresses from private (`10/8`, `172.16/12`, `192.168/16`), loopback (`127/8`, `::1`), link-local (`169.254/16`, `fe80::/10`), CGNAT (`100.64/10`), multicast (`224/4`, `ff00::/8`), this-network (`0/8`), unspecified (`::`), unique-local (`fc00::/7`), and IPv4-mapped IPv6 equivalents of all IPv4 ranges (including hex form `::ffff:7f00:1`), `checkIp(ip)` returns `false`.

A sibling property: `checkIp('8.8.8.8')` returns `true` (public routable IP is accepted).

**Validates: Requirements 4.16, 14.10**

### Property 4: Classifier bot-wall safety

For all statuses in `{403, 429, 999}`, the range `[500, 599]`, and the condition `'timeout'`, the classifier never returns a verdict of `'ghost'` or `'vampire'`.

**Validates: Requirements 14.7**

### Property 5: Patcher non-interference

For all valid file buffers `f`, patch range `R` with `start < end`, original URL `r`, and replacement URL `u`, every byte of `patch(f, R, r, u)` outside the **new** range `[R.start, R.start + len(u))` is identical to the corresponding byte of `f` outside `[R.start, R.end)`.

**Validates: Requirements 11.10**

### Property 6: Patcher idempotence

For all valid inputs `(f, R, r, u)`, if `f[R.start..R.end] === bytes(r)`, then `patch(f, R, r, u)[R.start .. R.start+len(u)] === bytes(u)`. Consequently, `patch(patch(f, R, r, u), R, u, u) === patch(f, R, r, u)` (second application is a no-op).

**Validates: Requirements 11.9**

### Property 7: Shingle Jaccard symmetry

For all text inputs `A` and `B`, `J(A, B) === J(B, A)`.

**Validates: Requirements 6.4**

### Property 8: Shingle Jaccard range

For all text inputs `A` and `B`, `0 ≤ J(A, B) ≤ 1`.

**Validates: Requirements 6.4**

### Property 9: Shingle Jaccard identity

For all text inputs `A` (including empty), `J(A, A) === 1`. `J(empty, empty)` is defined to be 1.

**Validates: Requirements 6.4**

### Property 10: Verdict precedence

When multiple verdicts could apply to a URL, the classifier returns the first matching verdict in the order: `vampire`, `ghost`, `zombie`, `wanderer`, `alive`, `unknown`.

**Validates: Requirements 1.9**

### Property 11: No live-to-dead misclassification

A URL whose only signal is a 403, 429, 999, 5xx, or timeout response is never classified as `ghost` or `vampire`.

**Validates: Requirements 5.11, 5.12, 5.13**

### Property 12: Patcher vampire-domain guard

The patcher never writes a URL whose domain carries a `vampire` verdict, regardless of `autoApply` flag or confidence score.

**Validates: Requirements 11.5**

### Property 13: Re-extract after patch

After `patch(f, R, newUrl)`, calling `extractUrls` on the patched buffer finds `newUrl` at the expected position.

**Validates: Requirements 11.11**

## Testing Strategy

### Property-Based Tests (fast-check)

Each property targets a minimum requirement from `requirements.md`.

**1. Normalization idempotence** (Requirement 3.8)

```typescript
fc.assert(fc.property(validUrlArbitrary, (url) => {
  expect(normalizeUrl(normalizeUrl(url))).toBe(normalizeUrl(url));
}));
```

`∀ url: normalize(normalize(url)) === normalize(url)`

**2. Normalization equality** (Requirement 3.9)

```typescript
fc.assert(fc.property(equivalentUrlPairArbitrary, ([u1, u2]) => {
  expect(normalizeUrl(u1)).toBe(normalizeUrl(u2));
}));
```

`equivalentUrlPairArbitrary` generates pairs that differ only by: IDN vs punycode hostname, default port present vs absent, fragment present vs absent, scheme case variation.

**3. SSRF guard completeness** (Requirement 4.16)

```typescript
fc.assert(fc.property(blockedIpArbitrary, (ip) => {
  expect(checkIp(ip)).toBe(false);
}));
// sibling: public routable IP is accepted
expect(checkIp('8.8.8.8')).toBe(true);
```

`blockedIpArbitrary` generates addresses from every blocked range: private (10/8, 172.16/12, 192.168/16), loopback (127/8, ::1), link-local (169.254/16, fe80::/10), CGNAT (100.64/10), multicast (224/4, ff00::/8), this-network (0/8), unspecified (::), unique-local (fc00::/7), and IPv4-mapped IPv6 equivalents of all IPv4 ranges — including hex notation such as `::ffff:7f00:1` (loopback).

**4. Classifier bot-wall safety** (Requirement 14.7)

```typescript
fc.assert(fc.property(botWallStatusArbitrary, async (status) => {
  const finding = await classifyWithMockedStatus(status);
  expect(finding.verdict).not.toBe('ghost');
  expect(finding.verdict).not.toBe('vampire');
}));
```

`botWallStatusArbitrary` generates from `{403, 429, 999}`, the range `[500, 599]`, and the string `'timeout'`.

**5. Patcher non-interference and idempotence** (Requirements 11.9, 11.10)

```typescript
fc.assert(fc.property(patchInputArbitrary, ({ fileBytes, range, rawUrl, newUrl }) => {
  const once  = applyPatch(fileBytes, range, rawUrl, newUrl);
  const twice = applyPatch(once,      range, newUrl, newUrl);
  // idempotence: second application finds bytes already equal to newUrl, so no-op
  expect(twice).toEqual(once);
  // non-interference: bytes before the replaced range unchanged
  expect(once.slice(0, range.start)).toEqual(fileBytes.slice(0, range.start));
  // bytes after the original range are unchanged (shifted by length difference)
  expect(once.slice(range.start + Buffer.from(newUrl).length))
    .toEqual(fileBytes.slice(range.end));
}));
```

**6. Shingle Jaccard properties** (Requirement 6.4)

```typescript
// Use word arrays so 5-word shingles can actually be produced
fc.assert(fc.property(
  fc.array(fc.string({ minLength: 1 }), { minLength: 0 }),
  fc.array(fc.string({ minLength: 1 }), { minLength: 0 }),
  (a, b) => {
    const jab = shingleJaccard(a.join(' '), b.join(' '));
    const jba = shingleJaccard(b.join(' '), a.join(' '));
    // symmetry
    expect(jab).toBeCloseTo(jba);
    // range
    expect(jab).toBeGreaterThanOrEqual(0);
    expect(jab).toBeLessThanOrEqual(1);
  },
));

fc.assert(fc.property(
  fc.array(fc.string({ minLength: 1 }), { minLength: 0 }),
  (a) => {
    const text = a.join(' ');
    // identity (including empty: J('','') = 1)
    expect(shingleJaccard(text, text)).toBe(1);
  },
));
```

### Integration Test Fixture Structure

Each integration test scenario has its own sub-directory under `fixtures/`:

```
fixtures/
  ghost-404/
    http-response.json        # recorded HTTP 404 response
    README.md                 # describes scenario
  ghost-dns-nxdomain/
    dns-response.json
    rdap-response.json        # domain found (not available)
  vampire-domain-available/
    dns-response.json
    rdap-404.json             # RDAP 404 — domain available
  vampire-parked/
    http-response.json
    dns-ns-response.json      # parking nameserver
  vampire-reregistered/
    http-response.json
    rdap-response.json        # registration date after linkedAt
    cdx-response.json
    wayback-capture.json
  zombie-soft-404/
    http-response.json        # 200 for main URL
    soft-probe-response.json  # 200 with similar body
  zombie-redirect-to-root/
    http-response.json        # 200 after redirect from deep path to root
  zombie-content-drift/
    http-response.json
    cdx-response.json
    wayback-capture.json
  zombie-fragment-missing/
    http-response.json        # 200 body without the target anchor
  wanderer-permanent-redirect/
    http-response.json        # 301 to same eTLD+1
  wanderer-https-upgrade/
    http-response.json        # 301 http → https same host
  alive-ok/
    http-response.json        # 200 clean
  ssrf-blocked/
    # no network files needed; the guard rejects before any request
  seance-drift/
    http-response.json
    cdx-response.json
    wayback-capture.json
  resurrection-live-redirect/
    http-response.json        # 301 from broken URL to live destination
  resurrection-snapshot-pin/
    http-response.json        # 404 on original
    cdx-response.json
```

Each JSON file is consumed by `undici` `MockAgent` (for HTTP) and by the injectable interface mocks (for DNS, RDAP, Wayback, GitHub). No test opens a real socket.

### Offline-First Rule

Every test in `packages/core` runs fully offline. The single opt-in live smoke test is activated only by setting the environment variable `NECRO_LIVE=1` and is excluded from CI by a `skipIf` guard in the test file. CI runs `lint`, `type-check`, and `test` on every push; none of these steps requires network access.
