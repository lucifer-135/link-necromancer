# Design: Unbreakable Links

## Overview

Five additions, each built on the core engine described in `.kiro/specs/core-engine/design.md`:

| Addition | Where it lives | Requirements |
|---|---|---|
| `links.lock` | new `packages/core/src/lock/`; `necro lock` in `packages/cli`; base-branch lock in `packages/action` | R1–R6 |
| Links that run code | new `packages/core/src/exec/`; wired into the extractor and reports (core changes) | R7–R9 |
| Missing history | core evidence (core change); MCP `check_link`; Power skill | R10 |
| Census | new `tools/census/` workspace package | R11, R12 |
| Then and now | data contract only; the web spec owns the screen | R13 |

**Boundary.** This spec adds new files only: `packages/core/src/lock/**`, `packages/core/src/exec/**`, the new CLI, Action and MCP files named below, and `tools/census/**`. Every change to an existing core file (types, reason codes, extractor, classifier, scan phases, report formatters, `index.ts` exports) is listed under Core changes needed and belongs to the core-engine spec. Changes to existing CLI, Action and MCP files are tasks in this spec.

## Module layout

```
packages/core/src/
  lock/
    types.ts         LockFile, LockEntry, Fingerprint, LockObservation, LockProblem
    minhash.ts       sketchText, sketchShingles, estimateJaccard, encode/decodeSketch   (browser-safe)
    serialize.ts     serializeLock (canonical bytes)                                    (browser-safe)
    validate.ts      parseLock, LockError                                               (browser-safe)
    merge.ts         mergeLock, updateLock (pure)
    check.ts         checkLock (pure, offline)
    observe.ts       observePage (guardedFetch + readability + minhash; CDX for snapshot)
    reference.ts     LockReference: canonicalUrl → LockEntry lookup used by scan (C7)
  exec/
    types.ts         ExecutionKind, CodeRunMatch
    shell.ts         findCodeRuns(text, context)
    workflow.ts      findWorkflowUses(text)
    github-owner.ts  githubOwnerOf(url), isValidOwner(name), GITHUB_ROUTE_NAMES
packages/cli/src/commands/lock.ts
packages/action/src/modes/lock.ts
tools/census/
  package.json  tsconfig.json  vitest.config.ts  repos.json
  src/  main.ts  input.ts  clone.ts  sample.ts  run.ts  state.ts  aggregate.ts  publish.ts
  out/  census.json  census.md         (committed; totals only)
  .census/                             (git-ignored; clones, per-repo results, state)
```

## Lock file

### Example

```json
{
  "links": {
    "https://docs.example.org/guide/install": {
      "finalUrl": "https://docs.example.org/guide/install",
      "fingerprint": {
        "algorithm": "minhash-v1",
        "hashes": 128,
        "shingleCount": 412,
        "shingleSize": 5,
        "sketch": "<684 base64 characters>"
      },
      "linkedAt": "2021-03-04T10:22:31.000Z",
      "recordedAt": "2025-06-01",
      "snapshot": {
        "timestamp": "20210305080012",
        "url": "https://web.archive.org/web/20210305080012/https://docs.example.org/guide/install"
      },
      "title": "Installing the toolkit"
    }
  },
  "lockfileVersion": 1
}
```

(`example.org` is a reserved name and would be Statically_Skipped in a real scan; it is used here only for illustration.)

### Types (`lock/types.ts`)

```typescript
export interface Fingerprint {
  algorithm: 'minhash-v1';
  shingleSize: 5;
  hashes: 128;
  shingleCount: number;      // integer, 0..10_000_000
  sketch: string;            // base64 of 128 big-endian uint32 (684 chars); '' iff shingleCount = 0
}
export interface LockSnapshot { timestamp: string; url: string }   // 14-digit CDX timestamp
export interface LockEntry {
  linkedAt: string | null;    // ISO 8601 UTC, ms precision
  recordedAt: string | null;  // YYYY-MM-DD; null iff fingerprint is null
  finalUrl: string | null;
  title: string | null;
  fingerprint: Fingerprint | null;
  snapshot: LockSnapshot | null;
}
export interface LockFile { lockfileVersion: 1; links: Map<string, LockEntry> }

/** One fresh observation of a URL, produced by observePage. */
export interface LockObservation {
  canonicalUrl: string;
  linkedAt: Date | null;
  ok: boolean;                  // final 200, text/html or text/plain, verdict alive or wanderer (R1.4)
  finalUrl: string | null;
  title: string | null;
  fingerprint: Fingerprint | null;
  snapshot: LockSnapshot | null | 'not-queried';
  verdict?: Verdict;            // verdict of the check; absent when no check ran
  reasonCode?: ReasonCode;
  notVerified?: boolean;        // answered 200 but not recorded under R1.4 (R1.9)
}
export type LockProblem =
  | { kind: 'missing'; canonicalUrl: string; occurrences: Array<{ file: string; line: number }> }
  | { kind: 'unused'; canonicalUrl: string }
  | { kind: 'not-canonical' };
```

### MinHash (`lock/minhash.ts`)

```typescript
export const SKETCH_HASHES = 128;
export function sketchShingles(shingles: ReadonlySet<string>): Uint32Array | null;  // null for the empty set
export function sketchText(mainText: string): Fingerprint;  // uses core shingles(text, 5) from seance/shingle.ts
export function estimateJaccard(a: Fingerprint, b: Fingerprint): number;            // in [0, 1]
export function encodeSketch(s: Uint32Array): string;
export function decodeSketch(b64: string): Uint32Array;     // throws LockError on wrong length
```

For each shingle (UTF-8 bytes): `h1 = fnv1a32(bytes, 0x811c9dc5)`, `h2 = fnv1a32(bytes, 0x01000193) | 1`. For `i` in `0..127`: `v = fmix32((h1 + Math.imul(i, h2)) >>> 0)`, where `fmix32` is the MurmurHash3 finaliser; `sketch[i] = min(sketch[i], v)`. The estimate is the share of positions where both sketches are equal. Two empty sketches give 1; one empty sketch gives 0, matching `shingleJaccard`. The standard error is at most √(0.25/128) ≈ 0.044. Encoding uses `Uint8Array` with the global `btoa`/`atob`, so the module has no Node imports.

### Serialization (`lock/serialize.ts`)

```typescript
export function serializeLock(lock: LockFile): string;
```

It builds plain objects with keys inserted in sorted order (`a < b` on UTF-16 code units, never `localeCompare`), then calls `JSON.stringify(value, null, 2)` and appends `\n`. Dates are already strings, and the only numbers are integers. The output is a pure function of the entry values (R2.3).

### Validation (`lock/validate.ts`)

```typescript
export class LockError extends Error { constructor(message: string, readonly path: string, readonly rule: string) }
export const LOCK_LIMITS = { maxBytes: 16 * 1024 * 1024, maxEntries: 10_000, maxUrl: 2048, maxTitle: 300 } as const;
export function parseLock(bytes: Uint8Array, now: Date): LockFile;   // throws LockError
export function isCanonical(bytes: Uint8Array, lock: LockFile): boolean;   // bytes === serializeLock(lock)
```

The order of checks: size, then UTF-8 decoding in fatal mode, then `JSON.parse`, then the root shape. After that it checks `lockfileVersion`, the entry count, and then each key and field against R6.2 and R6.3. The key check calls core `normalizeUrl` and requires `normalizeUrl(key) === key`. Unknown fields are rejected at every level. Entries go into a `Map` (R6.4). `JSON.parse` keeps the last of duplicate keys. `isCanonical` catches duplicates, reordering and whitespace edits, because the canonical bytes would differ, and `--check` reports `not-canonical`.

### Merge, update, check (`lock/merge.ts`, `lock/check.ts`)

```typescript
export function mergeLock(lock: LockFile, observed: readonly LockObservation[],
  opts: { prune: ReadonlySet<string> | null }): LockFile;   // R1.5, R1.6; prune = set of URLs in Selection, or null
export function updateLock(lock: LockFile, observed: readonly LockObservation[], today: string):
  { lock: LockFile; failed: string[] };                      // R4.4–R4.6
export function checkLock(lock: LockFile | null, bytes: Uint8Array | null,
  inSelection: ReadonlyMap<string, Array<{ file: string; line: number }>>,
  opts: { reportUnused: boolean }): LockProblem[];           // R4.1–R4.3
```

`mergeLock` never changes a non-null field. When it fills `fingerprint`, it also fills `recordedAt`, `finalUrl` and `title` from the same observation. `mergeLock` and `updateLock` return new objects and never mutate their inputs.

### Observation (`lock/observe.ts`)

```typescript
export function observePage(target: { canonicalUrl: string; linkedAt: Date | null },
  ports: Ports, runtime: Required<Pick<Runtime, 'cache' | 'scheduler'>> & { signal?: AbortSignal },
  opts: { archive: boolean; timeoutMs: number; seance?: SeanceConfig; acceptContentDrift?: boolean }): Promise<LockObservation>;
```

1. It runs the core classifier (`createClassifier`: Steps 1–8, then Phase C) on the URL with `linkedAt`, so the re-registration check applies. With `opts.archive` and a known `linkedAt` it also runs the séance for a final 200 HTML page; `opts.seance` supplies `driftThreshold`. A séance that does not run (no archive access, no date, or an archive failure) leaves the other checks to decide, so an unverified re-registration stays `vampire`. No History_Check runs. The observation carries the verdict and reason code.
2. The result is `ok` (R1.4) only for `alive` or `wanderer`; with `acceptContentDrift` (`--update <url>`, R4.5) also for `zombie/content-drift` when no other dead candidate is present. A 200 answer that is not `ok` sets `notVerified` and leaves the page fields null. When `ok`, it reads the checked body (or one `guardedFetch` of the final URL), extracts main text with `seance/readability.ts`, and computes `sketchText`. The title is Readability's title (or `<title>`) with control and bidi characters removed, whitespace collapsed, and the length capped at 300.
3. If `opts.archive` is set, it calls `wayback.cdxQuery(url, { statusFilter: [200], nearDate: linkedAt, sort: 'closest', limit: 1 })`, or `{ statusFilter: [200], sort: 'newest', limit: 1 }` when `linkedAt` is null, through the `web.archive.org` slot. On error the snapshot is `'not-queried'`, and `mergeLock` treats that as "leave as is".

### Scan with a lock (C7)

```mermaid
flowchart LR
  F[files] --> S["scan(files, config, ports, { ...runtime, lockReference })"]
  L["links.lock bytes"] --> P[parseLock] --> R[LockReference]
  R --> S
  S --> A{final 200 and entry.fingerprint?}
  A -- yes --> D["drift = 1 - estimateJaccard(sketchText(liveMain), entry.fingerprint)"] --> E["evidence.reference"]
  A -- no --> W["Wayback séance (Phase B/C, budgeted)"]
```

`LockReference` is `{ get(canonicalUrl: string): LockEntry | undefined }`. The scan never iterates over it, so lock URLs that are not in the files are never fetched (R6.6).

### CLI (`packages/cli/src/commands/lock.ts`)

`args.ts` gains:

```typescript
| { name: 'lock'; paths: string[]; check: boolean; update: boolean; updateUrl?: string; archive: boolean }
```

`--check` and `--update` are mutually exclusive (UsageError, exit 2). Flow: config → `selectFiles` → `extractUrls` per file → group by canonical URL, dropping Statically_Skipped URLs → then:

- `--check`: read the lock bytes (missing → `null`), `parseLock`, `checkLock`. Exit 1 when there are problems, else 0. No network.
- default: `observePage` for URLs with no entry or with null fields (with `archive` whenever a page may be recorded, unless `--no-archive`), then `mergeLock`, `serializeLock`, and an atomic write (`writeReport`). The file is not rewritten when its bytes are unchanged. Each `notVerified` page that needed recording is named on stderr with its verdict and reason (R1.9).
- `--update [url]`: `observePage` for the targets (`acceptContentDrift` only when a URL is named), then `updateLock` and an atomic write. Exit 1 when `failed` is non-empty.

`scan`, `fix` and `check` load `links.lock` from the scan root when it is present, and pass a `LockReference`. A `LockError` exits 2 (R6.5).

### Action (`packages/action/src/modes/lock.ts`)

```typescript
export function readBaseLock(git: Git, baseSha: string, now: Date): Promise<LockFile | null>;
  // cat-file -e base:links.lock → absent: null; cat-file -s > 16 MiB → LockError; cat-file blob → parseLock
export function changedEntries(base: LockFile, head: LockFile | null): string[];  // sorted; changed or removed
```

`pr` mode passes `readBaseLock` as the reference (R5.1). It lists `changedEntries` in the comment through the Sanitizer (R5.2). With `lock-check: true`, it runs `checkLock` on the head bytes and the head files (R5.3). `action.yml` gains the input `lock-check` (default `false`).

## Links that run code

### Detector (`exec/`)

```typescript
export type ExecutionKind = 'pipe-to-shell' | 'git-clone' | 'package-install' | 'script-src' | 'workflow-uses';
export interface CodeRunMatch {
  url: string;          // URL to check (synthesised for uses:, go module paths, github: specs)
  rawUrl: string;       // text as written
  start: number;        // UTF-16 offsets into the text passed in
  end: number;
  execution: ExecutionKind;
}
export function findCodeRuns(text: string, context: 'shell-block' | 'inline-code'): CodeRunMatch[];
export function findWorkflowUses(text: string): CodeRunMatch[];
export function githubOwnerOf(url: string): string | undefined;
export function isValidOwner(name: string): boolean;   // ^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$
export const GITHUB_ROUTE_NAMES: ReadonlySet<string>;
```

`findCodeRuns` joins continuation lines with an offset map so match positions map back to the original text. It then splits commands on `;`, `&&`, `||` and newlines, keeping pipes. Patterns (case-insensitive command names):

| Kind | Matches |
|---|---|
| `pipe-to-shell` | `curl`/`wget`/`iwr`/`irm`/`Invoke-WebRequest`/`Invoke-RestMethod` with a URL, piped to `[sudo] sh|bash|zsh|dash|ksh|fish|python[3]|node|perl|ruby|iex|Invoke-Expression`; `sh|bash -c "$(curl… URL)"`; `bash <(curl… URL)`; `iex (iwr URL)` |
| `git-clone` | `git clone [opts] URL`, `git submodule add URL` |
| `package-install` | `npm|pnpm|yarn|bun (install|i|add)` with `https://…`, `git+https://…` or `github:owner/repo`; `pip|pip3|pipx|uv pip install` with `https://…` or `git+https://…`; `cargo install --git URL`; `go install|get github.com/owner/repo[/…][@v]` |
| `script-src` | set by the HTML extractor for `<script src>` (C2) |

Shell info strings: `sh`, `bash`, `shell`, `zsh`, `console`, `terminal`, `powershell`, `pwsh`, `ps1`, `bat`, `cmd`, or empty. `findWorkflowUses` scans lines matching `^\s*-?\s*uses:\s*['"]?([^'"\s#]+)` and builds `https://github.com/<owner>/<repo>`. It skips `./…`, `docker://…`, and values whose owner fails `isValidOwner`.

### namespace-available (C1, C4, C5)

After Step 6, for a URL with `githubOwnerOf(url) = o` (not in `GITHUB_ROUTE_NAMES`) whose final status is 404, or whose chain ends under another owner, the classifier calls `github.ownerStatus(o)` through the Scheduler, memoised per scan. `'missing'` adds `{ verdict: 'vampire', reasonCode: 'namespace-available', confidence: 0.6 }`, `Finding.unverified = true` and `evidence.githubOwner = { name: o, status: 'missing' }`. A 404 repository with a missing owner therefore resolves to `vampire`, by precedence. A renamed owner whose old URL still redirects is also caught, which is the repository-hijack case. The summary template reads: "The GitHub owner name `<o>` no longer exists and may be open to registration. GitHub blocks reuse of some names; this was not verified."

### Reporting and fixes (C3, C9)

`Finding.runsCode: ExecutionKind[]` holds the sorted, unique kinds across occurrences (empty when none). Every formatter sorts with `byRunsCodeThenPrecedence` = (`runsCode.length > 0` first, then `compareVerdicts`, then canonical URL). SARIF adds `properties["necro/runsCode"]` and the tag `runs-code`. Markdown and pretty output print `Runs code: <kinds>` on the finding line. `resurrect` sets `autoApply: false` on every candidate for such findings. `applyFixes` skips Code_Running_Occurrences, like bare URLs. The patch formatter follows the `applyFixes` rule (cli-and-action C5), so it omits them.

## Missing history (C6)

In `scan` Phase C, and in `checkUrls` after classification, for Dead findings in order (Code_Running first, then file order), up to `seance.maxLinks`, when `seance.enabled !== false`:

```typescript
wayback.cdxQuery(canonicalUrl, { limit: 1 })   // no status or date filter; CDX matches scheme and www variants
```

The query runs through the `web.archive.org` slot. A resolved `[]` sets `evidence.archiveHistory = 'never-captured'`, and a non-empty result sets `'captured'`. A throw (`RateLimitedError`, 5xx, timeout, abort, parse error) leaves the field unset (R10.3). The fixed display string is exported as `NO_HISTORY_SENTENCE = 'No record that this page ever existed.'`. MCP `LinkReport` gains `archiveHistory?: 'captured' | 'never-captured'`. When the value is `never-captured`, `EvidenceSummary.summary` ends with the sentence. The `verify-sources` skill gains this rule: "If `archiveHistory` is `never-captured`, do not write the link. Tell the user: No record that this page ever existed. Do not call the link invented or fake; real pages can go unarchived."

## Census (`tools/census`)

`tools/census` is a private workspace package (`@link-necromancer/census`) that depends on `@link-necromancer/core` only. Adding it needs `tools/*` in `pnpm-workspace.yaml`.

```typescript
// input.ts
export interface CensusInput { selectedAt: string; method: string; repos: string[] }   // slug "owner/name"
export function parseInput(bytes: Uint8Array): CensusInput;   // ≤ 1 MiB, ≤ 2000 repos, owner isValidOwner, name ^[A-Za-z0-9_.-]{1,100}$ not starting with '.' or '-', no duplicates
export function inputDigest(input: CensusInput): string;      // sha256 of the canonical JSON

// clone.ts
export function cloneArgs(slug: string, dest: string, base?: string): string[];   // base defaults to 'https://github.com/'; tests only
//   ['-c','credential.helper=','-c','core.symlinks=false','-c','core.longpaths=true','-c','protocol.allow=never','-c','protocol.https.allow=always',
//    'clone','--depth=1','--single-branch','--no-tags','--no-recurse-submodules','--filter=blob:limit=1m','--',
//    `${base}${slug}.git`, dest]
//   env: GIT_TERMINAL_PROMPT=0, GIT_LFS_SKIP_SMUDGE=1, GIT_CONFIG_NOSYSTEM=1, GIT_CONFIG_GLOBAL=<empty temp file>, no GITHUB_TOKEN/GH_TOKEN
//   execFile('git', args, { shell: false, timeout: 600_000 }); a clone over 1 GiB is killed and removed

// sample.ts
export function sampleUrls(slug: string, urls: readonly string[], max = 100): string[];   // ascending sha256(`${slug}\n${url}`)

// state.ts
export interface RepoResult {             // stored in .census/results/<sha256(slug)>.json; never published
  slug: string; status: 'ok' | 'failed'; failure?: 'clone' | 'timeout' | 'scan';
  uniqueUrls: number; checked: number; findings: Array<{ verdict: Verdict; reasonCode: ReasonCode;
    runsCode: ExecutionKind[]; archiveHistory?: 'captured' | 'never-captured';
    ownerLookupFailed?: true;   // GitHub 404/410 whose owner lookup failed (rate limit, 5xx, network): namespace-available not decided
    canonicalUrl: string }>;
}
export function loadDone(dir: string, digest: string, engine: string): Set<string>;
export function saveResult(dir: string, digest: string, engine: string, r: RepoResult): Promise<void>; // tmp + rename
// engine = core version, plus '+<last commit of packages/core>' when git can name it, plus '.dirty' when
// packages/core has uncommitted changes; results count only for the same engine string

// aggregate.ts / publish.ts
export interface CensusTotals { /* numbers only; see below */ }
export function aggregate(results: readonly RepoResult[]): CensusTotals;
export function publish(totals: CensusTotals, meta: { date: string; engine: string; input: CensusInput }): { json: string; markdown: string };
```

The scan uses a fixed census config with no repository config read (R11.3), the Markdown/MDX/HTML/`package.json`/workflow file set, `seance.enabled: true` (for the History_Check only), and `NecroConfig.concurrency` defaults. Shallow clones have no history, so `linkedAt` is null and séance drift and re-registration do not run. This is stated in the limits. `BlameProvider.getLinkedAt` returns `null`.

A few repositories run at once (3 by default, `--concurrency` up to 8), all through one `Scheduler`. `census run` passes `GITHUB_TOKEN` from the environment to `createNodePorts` when it is set, and an empty token otherwise (GitHub then allows 60 owner lookups an hour, and the run says so). The token goes to the GitHub client only; clones never get it, and it is never printed, stored or written to a result. Core's findings do not mark a GitHub 404 whose owner lookup failed, so the census wraps `ports.github.ownerStatus` per repository and sets `ownerLookupFailed` on such findings.

Published `out/census.json` (sorted keys, 2-space indent, LF, written by `publish.ts`):

```
{ censusVersion: 1, date, engineVersion,
  sample: { method, selectedAt, repos, scanned, failed },
  methodology: { maxUrlsPerRepo: 100, sampling: "lowest SHA-256 of repo and URL", driftMeasured: false, historyChecked: true },
  totals: { uniqueUrlsSeen, checked, dead, byVerdict: {vampire, ghost, zombie, wanderer, alive, unknown},
            byReason: {<ReasonCode>: n}, runsCode: { checked, dead, byKind: {<ExecutionKind>: n} },
            neverCaptured, ownerLookupFailed, reposWithDead, reposWithVampire },
  limits: [ fixed strings ] }
```

`publish` builds the object from `CensusTotals`, which holds numbers only, and from fixed strings plus `date`, `engineVersion`, `method` and `selectedAt` from the committed input. No field carries a value derived from a repository or URL (R12.1). `method` is the maintainer's own text, and `parseInput` rejects text that contains a slug from `repos`. The fixed `limits` strings say:

- Shallow clones: drift and re-registration are not measured.
- At most 100 links per repository were checked.
- Unknown means the site blocked or did not answer, and is not counted as dead.
- A missing Wayback capture does not prove a page never existed.
- One network location and one date were used.
- Popular GitHub repositories are not representative of all repositories.
- `namespace-available` is unverified.

## Then-and-now data (R13)

What the web screen needs, per finding. Items marked (C) need a core change.

| Field | Source |
|---|---|
| `canonicalUrl`, `fragment`, `verdict`, `reasonCode`, `confidence`, `unverified` | `Finding` |
| occurrences: `file`, `line`, `linkText`, `linkedAt`, `execution` (C2) | `Finding.occurrences` |
| `runsCode` kinds (C3) | `Finding.runsCode` |
| Now: final URL, status, redirect chain | `Evidence.httpStatus`, `Evidence.redirectChain` |
| Now: main text, title (C8) | `SeanceEvidence.liveText`, `SeanceEvidence.liveTitle` |
| Then, from Wayback: snapshot timestamp and URL, main text, title (C8) | `SeanceEvidence.snapshotTimestamp`, `snapshotUrl`, `archiveText`, `archiveTitle` |
| Then, from the lock: `recordedAt`, `linkedAt`, `title`, `finalUrl`, `snapshot`, fingerprint present (no text) | `LockEntry` via `parseLock` (browser-safe, C9) |
| Drift value and source (`wayback` or `links.lock`) (C7) | `SeanceEvidence.drift` or `Evidence.reference` |
| Word diff (only when both texts exist) | `SeanceEvidence.wordDiff` |
| No history (C6) | `Evidence.archiveHistory`, `NO_HISTORY_SENTENCE` |
| GitHub owner status (C5) | `Evidence.githubOwner` |
| Fixes | `FixCandidate[]` with `autoApply` |

When only the lock covers a page, the "then" side has a title, dates and a drift value, and no text, because the lock stores none. The web spec should fetch `links.lock` at the scanned commit, cap it at 16 MiB, and pass it through `parseLock` before use.

## Error handling

| Condition | Behaviour |
|---|---|
| Lock invalid (`LockError`) | Every surface exits 2 (Action `::error::`), naming `path` and `rule`, before network (R6.5) |
| Lock missing | Scan: Wayback séance. `--check`: exit 1, all URLs missing |
| Lock not canonical | `--check` exit 1 `not-canonical`. `necro lock` rewrites it canonically |
| Page unknown or non-200 during `necro lock` | Entry kept or created with nulls; no error |
| Page answers 200 but is not verified (R1.4) during `necro lock` | Entry kept or created with null page fields, so scans use the Wayback séance; URL, verdict and reason named on stderr; exit 0 |
| Same during `--update` | Previous values kept, URL named, exit 1 |
| CDX error while locking | Snapshot left as is |
| Owner lookup fails | No `namespace-available` candidate |
| History_Check fails | `archiveHistory` unset |
| Census clone timeout or failure | Repo recorded `failed`, clone directory removed, run continues |
| Census interrupted | Completed repos keep atomically written results, and the next run resumes |
| Census input invalid | Exit 2 before any clone |

## Correctness properties

1. **Lock round trip.** For any valid `LockFile` `L`, `parseLock(serializeLock(L))` equals `L`, and `isCanonical` is true. *(R2.1, R6)*
2. **Order independence.** For any entry list and any two permutations of it, `serializeLock` gives identical bytes. *(R2.3)*
3. **Merge idempotence.** For any `L` and observation set `O`, `mergeLock(mergeLock(L, O), O)` serialises identically to `mergeLock(L, O)`. *(R2.2)*
4. **Merge stability.** For any `L`, `O`, and every entry, non-null fields of `L` are unchanged in `mergeLock(L, O)`. *(R1.5)*
5. **Fingerprint accuracy.** For generated shingle sets `A`, `B` (sizes 0–400, overlap 0–100%), `|estimateJaccard(sketch A, sketch B) − |A∩B|/|A∪B|| ≤ 0.15`. The estimate is symmetric, lies in [0, 1], and equals 1 for `A = B`. *(R3.1)*
6. **Validator totality.** For any byte string up to 64 KiB (random and mutated valid locks), `parseLock` returns a `LockFile` or throws `LockError`. It never throws another error, and never returns an entry that breaks R6.2 or R6.3. *(R6)*
7. **No lock-driven fetch.** For any lock and file set, the URLs requested by `scan` are a subset of the URLs extracted from the files, plus redirect targets and probes. *(R6.6)*
8. **Detector offsets.** For any generated command with continuations, every match satisfies `text.slice(start, end) === rawUrl`. *(R7.3)*
9. **Code-running first.** For any finding set, every formatter's output lists all Code_Running_Findings before any other finding. *(R9.1)*
10. **No auto-fix of code.** For any finding set, `applyFixes` never changes the bytes of a Code_Running_Occurrence. *(R9.3)*
11. **History only on success.** For any CDX outcome, `archiveHistory === 'never-captured'` iff the query resolved to `[]`. *(R10.2, R10.3)*
12. **Census privacy.** For any generated `RepoResult[]`, the published JSON and Markdown contain no slug, owner, canonical URL or hostname from the results. All their strings come from the fixed allowlist, the date, the engine version, or the input `method`/`selectedAt`. *(R12.1)*
13. **Unknown is not dead.** For any results, `totals.dead = vampire + ghost + zombie`, and `unknown` is counted only in `byVerdict.unknown`. *(R12.4)*

## Test strategy

- **Vitest** unit tests per module. All network goes through core port mocks and `undici` `MockAgent`. No live calls.
- **fast-check** for properties 1–6, 8, 9 and 11–13. Property 5 uses a fixed seed and `numRuns: 300`. Hashing is deterministic, so the run is reproducible.
- **CLI integration**: a temp git repo with fixture docs runs `necro lock` twice and asserts identical bytes. It also covers `--check` exit codes (missing, unused, not canonical, absent file), `--update <url>`, and a hostile lock (oversize, `__proto__` key, bad sketch, unknown field) giving exit 2 with no requests made (MockAgent `disableNetConnect`).
- **Action integration**: the base lock differs from the head lock. Drift evidence uses the base fingerprint, the comment lists changed entries, and `lock-check` fails on a missing entry.
- **Detector table tests**: one positive and one near-miss case per pattern, including PowerShell, continuations, inline code and a reusable workflow `uses:`.
- **Census**: `cloneArgs` asserted exactly. A fake `execFile` records `shell: false`, the env has no token, and no repository file is executed. The resume test kills the run after repo 2 of 4 and asserts that repos 1–2 are not rescanned. Integration clones come from local `file://` bare repos created in the test through the `base` argument; only that test allows the `file` protocol.
- **Fixtures**: `fixtures/unbreakable-links/` holds recorded CDX `[]` and error responses, GitHub owner 404/200/403 responses, and lock files (valid, hostile). `examples/haunted-docs/` gains one `curl | sh` link to a real, maintained project's installer; the `namespace-available` case stays in offline fixtures with mocked ports, since the demo is published and must name no account anyone could register.
- **Wording test**: a scan over all reason codes and summary templates asserts that no output contains `invented`, `fabricated`, `hallucinat` or `fake`.

## Dependencies

No new dependencies. MinHash, base64 and SHA-256 (`node:crypto`, census and Node-only code) are built in or written by hand. YAML workflows are scanned line by line for `uses:` without a YAML parser. Git runs through `execFile`.

## Core changes needed

Requests to the core-engine spec. This spec does not edit existing core files.

- **C1. Reason code.** Add `namespace-available` to `ReasonCode` under `vampire`. Within-vampire order: `domain-available > parked > hostile-redirect > domain-reregistered > namespace-available`. Update the verdict table in `verdict-rules.md` and the confidence reference (0.6, always `unverified`).
- **C2. Occurrences that run code.** Add `OccurrenceKind` values `'code-command'` and `'workflow-uses'`, and `Occurrence.execution?: ExecutionKind`. The Markdown extractor runs `findCodeRuns` on `code` nodes with a shell or empty info string and on `inlineCode` nodes. The HTML extractor sets `execution: 'script-src'` on `<script src>`. A new workflow handler calls `findWorkflowUses` for `.github/workflows/*.{yml,yaml}`. Offsets go through the existing char-to-byte helper.
- **C3. Finding field and ordering.** Add `Finding.runsCode: ExecutionKind[]`. All four core formatters sort code-running findings first and print the `Runs code` label. SARIF adds `properties["necro/runsCode"]` and the tag `runs-code`.
- **C4. GitHub port.** Add `GitHubClient.ownerStatus(owner: string): Promise<'exists' | 'missing' | 'unknown'>` (REST `GET /users/{owner}`: 200 → exists, 404 → missing, anything else → unknown), with a mock.
- **C5. Classifier step.** After Step 6, add the owner check described above. Add `Evidence.githubOwner?: { name: string; status: 'missing' }`.
- **C6. History check.** Add `Evidence.archiveHistory?: 'captured' | 'never-captured'`, the History_Check in `scan` Phase C and in `checkUrls`, and the export `NO_HISTORY_SENTENCE`.
- **C7. Lock reference.** Add `Runtime.lockReference?: { get(canonicalUrl: string): LockEntry | undefined }`. In Phase A/B, a URL with a fingerprinted entry gets lock drift and is not séance-allocated. Add `Evidence.reference?: { source: 'links.lock'; recordedAt: string; drift: number; titleThen: string | null; titleNow: string | null }`. The Phase C re-registration table treats `reference.drift` like séance drift. Formatters print the drift source (R3.6).
- **C8. Titles.** Add `SeanceEvidence.liveTitle` and `SeanceEvidence.archiveTitle` (`string | null`, sanitised, at most 300 characters). Export `extractMainText` and a title helper for `lock/observe.ts`.
- **C9. Exports.** From `src/index.ts`: the `lock/` and `exec/` APIs and types, and `NO_HISTORY_SENTENCE`. Add `parseLock`, `serializeLock`, `estimateJaccard`, the lock types and `ExecutionKind` to the browser-safe subpath requested by web-graveyard (its change 2).
- **C10. Fix rules.** `resurrect` sets `autoApply: false` for candidates of findings with non-empty `runsCode` and for `namespace-available`. `applyFixes` skips occurrences with `execution` set.
- **C11. `checkUrls` evidence.** Confirm that `checkUrls` returns the final URL (last `redirectChain` entry or the input) and leaves the response body in `Runtime.cache` under `http:<canonicalUrl>`, so `observePage` does not fetch twice. Fallback: `observePage` does one extra `guardedFetch` of the final URL.
