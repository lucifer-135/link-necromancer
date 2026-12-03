# Design Document: CLI and GitHub Action

## Overview

Both surfaces are thin shells around the core public API (`scan`, `checkUrls`, `resurrect`, `applyFixes`, `formatReport`, `shouldFail`; see `.kiro/specs/core-engine/design.md`). They add four things core does not own: choosing files, talking to git, applying baselines, and presenting results (terminal for the CLI; workflow commands, comments and pull requests for the Action).

Code needed by both surfaces (git runner, globbing, file selection, diff and blame parsing, baseline, config file, the Node ports bundle) lives in core under `packages/core/src/node/` and is imported from `@link-necromancer/core/node` (C10, done). The package rules forbid the CLI and the Action from depending on each other, so neither keeps a copy.

Only Node built-ins and approved libraries are used: `node:util` (`parseArgs`, `styleText`), `node:child_process` (`execFile`), `node:crypto`, `node:fs`, `@octokit/rest`, `undici` (`MockAgent` in tests), `unified`/`remark-gfm` (in tests), `fast-check`, `vitest`. Bundling the Action needs one dev dependency that is not approved yet (see Packaging).

## Package layout

```
packages/cli/
  package.json             name @link-necromancer/cli, bin { "necro": "./dist/bin.js" }, type module
  tsconfig.json  vitest.config.ts  README.md
  src/
    bin.ts                 #!/usr/bin/env node; process.exitCode = await run(...)
    main.ts                run(argv, deps): dispatch, top-level error → exit 2
    args.ts                parseCommand(argv) with node:util parseArgs (strict)
    output.ts              writeReport(): stdout or atomic file write
    pretty.ts              sanitizeTerminal(), formatPretty(), formatCheck()
    commands/
      prepare.ts           config → files → line filter → scan → baseline (shared by scan/fix/baseline)
      scan.ts  fix.ts  check.ts  baseline.ts
  tests/

packages/action/
  action.yml               runs.using node24, runs.main dist/index.mjs
  package.json             name @link-necromancer/action, private, type module
  tsconfig.json  vitest.config.ts  README.md
  scripts/build.mjs        produces dist/ (see Packaging)
  dist/                    committed build output
  src/
    main.ts                entry: mask token, read context, dispatch mode, exit code
    runner/commands.ts     workflow commands, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY
    runner/context.ts      inputs + env + event payload → ActionContext
    render/sanitize.ts     code(), cell(): the Sanitizer
    render/pr-comment.ts   Summary_Comment body
    render/resurrection-body.ts  Resurrection_PR body
    github/api.ts          Octokit wrapper, PermissionError, identity
    github/comment.ts      upsertSummaryComment()
    github/resurrection.ts publishResurrection(): blobs, tree, commit, ref, PR
    modes/shared.ts        loadTrustedConfig(), buildPorts(), runScan()
    modes/pr.ts  modes/patrol.ts
  tests/
```

## Shared Node helpers (`@link-necromancer/core/node`)

These helpers live in `packages/core/src/node/` and are imported by the CLI, the Action and the MCP server from the `@link-necromancer/core/node` subpath export (C10). No surface keeps its own copy. Where this spec and the mcp-and-power spec differed, the stricter rule was taken; the merged rules are listed here. Tests: `packages/core/tests/node-*.test.ts`.

```typescript
// node/errors.ts
export type RepoErrorCode =
  | 'NOT_FOUND' | 'OUTSIDE_ROOT' | 'SYMLINK' | 'INVALID_PATH' | 'NOT_A_REPO'
  | 'BAD_REF' | 'MISSING_COMMIT' | 'GIT_FAILED' | 'BAD_BASELINE';
export class RepoError extends Error { constructor(message: string, readonly code: RepoErrorCode) }

// node/git.ts
export interface GitResult { code: number; stdout: Buffer; stderr: string }
export interface Git { readonly cwd: string; run(args: readonly string[], opts?: { signal?: AbortSignal }): Promise<GitResult> }
export type ExecFileLike = (file: string, args: readonly string[],
  options: ExecFileOptionsWithBufferEncoding, callback: (e: Error | null, out: Buffer, err: Buffer) => void) => unknown;
export function createGit(cwd: string, opts?: { execFile?: ExecFileLike; env?: NodeJS.ProcessEnv }): Git;
export function isWorkTree(git: Git): Promise<boolean>;                 // never throws
export function isSafeRef(ref: string): boolean;                        // ^[A-Za-z0-9._/@{}~^-]{1,200}$, no leading '-'
/** Checks isSafeRef before spawning; rev-parse --verify --quiet --end-of-options <ref>^{commit}. */
export function resolveCommit(git: Git, ref: string): Promise<string>;  // BAD_REF, MISSING_COMMIT (absent full SHA), NOT_A_REPO
```

`createGit` runs `execFile('git', [...GIT_PREFIX, ...args], { cwd, shell: false, encoding: 'buffer', windowsHide: true, timeout: 30_000, maxBuffer: 16 MiB, env, signal })`, with at most 4 git processes running at once in the process. A non-zero exit is returned as `code`; failure to start, the timeout and the output limit throw `GIT_FAILED`.

`GIT_PREFIX = ['--no-pager', '--literal-pathspecs', '-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=<os.devNull>', '-c', 'protocol.allow=never']`. This turns off the pager, fsmonitor, hooks and every transport, so a repository's config cannot start a program or reach the network. `--literal-pathspecs` stops `*`, `:` and `!` in file names from acting as pathspec magic.

The child environment is the parent's minus `GIT_EXTERNAL_DIFF`, `GIT_PAGER`, `PAGER`, `GIT_ASKPASS`, `SSH_ASKPASS`, `GIT_EDITOR`, `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GITHUB_TOKEN`, `GH_TOKEN` and `INPUT_TOKEN` (compared case-insensitively), plus `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0` and `GIT_NO_LAZY_FETCH=1`. Diff and blame calls add `--no-ext-diff` (diff) and `--no-textconv`. Refs come after `--end-of-options`, paths after `--`, and path lists are read with `-z`.

```typescript
// node/glob.ts  (no glob dependency; supports **, *, ?, {a,b} (nestable), [abc], [!a], \ escapes)
export function compileGlob(pattern: string): RegExp;   // anchored; matched against POSIX paths relative to root
export function matchesAny(path: string, patterns: readonly string[]): boolean;
```

A pattern with no `/` (such as `CHANGELOG.md`) matches only at the root, the same as minimatch without `matchBase`. Dot files are matched like any other name.

```typescript
// node/files.ts
export type SkipReason = 'outside-root' | 'symlink' | 'symlinked-directory' | 'not-regular-file'
  | 'unsupported-type' | 'too-large' | 'binary' | 'unreadable';
export const MAX_FILE_BYTES = 1024 * 1024;
export function isInside(root: string, target: string): boolean;
/** INVALID_PATH for NUL, > 4,096 chars, \\?\ or \\.\ prefixes; on win32 also device names and ':' after the drive. */
export function checkPathInput(input: string): void;
/** Canonical path of rel inside root; throws INVALID_PATH, OUTSIDE_ROOT, SYMLINK or NOT_FOUND. */
export function resolveInside(root: string, rel: string): Promise<string>;
export function resolveTarget(roots: readonly string[], input: string):
  Promise<{ root: string; target: string; rel: string; kind: 'file' | 'directory' }>;
export function readContained(root: string, file: string, opts?: { maxBytes?: number; rejectBinary?: boolean }):
  Promise<{ status: 'ok'; content: Buffer } | { status: 'skipped'; reason: SkipReason }>;
export interface Selection { include: readonly string[]; exclude: readonly string[] }
/** Returns sorted, unique POSIX paths relative to root. */
export function selectFiles(root: string, args: readonly string[], sel: Selection, git: Git | null,
  opts?: { maxBytes?: number; onSkip?: (path: string, reason: SkipReason) => void }): Promise<string[]>;
```

`resolveInside` checks the input, then rejects a lexically outside path before any file system call, so it cannot be used to probe outside the root. It then refuses any symbolic link or junction on the way down from the root (pointing inside or outside), and requires the canonical path to stay inside the canonical root. Messages never contain the canonical target.

`selectFiles` lists candidates with `git ls-files -z --cached --others --exclude-standard -- <dir>` when `git` is given, otherwise with an `fs.opendir` walk that never enters `.git`, `node_modules`, `.necromancer` or a symbolic link. Every candidate is re-checked like `resolveInside`, and files over `maxBytes` (default 1 MiB) are skipped. Arguments default to `.`. A file argument bypasses `include` but not `exclude`. Files left out for any reason other than `exclude` are reported through `onSkip`.

`readContained` opens the file (with `O_NOFOLLOW` where available), then checks that the canonical path is still inside the root and has the same device and inode as the open handle. It reads at most `maxBytes + 1` bytes and treats a NUL byte in the first 8 KiB as binary.

```typescript
// node/diff.ts
/** Added line numbers (new-file coordinates) per new POSIX path. Handles C-quoted paths, renames, /dev/null, binary. */
export function parseUnifiedDiff(patch: Buffer): Map<string, number[]>;
export function toLineFilter(added: Map<string, number[]>): Set<string>;   // "file:line"
/** head === 'worktree' compares against the working tree and also adds every line of untracked files. */
export function changedLines(git: Git, baseSha: string, head: string | 'worktree',
  opts?: { paths?: readonly string[]; signal?: AbortSignal }): Promise<Set<string>>;
```

`changedLines` requires resolved SHAs and runs `git diff --no-color --no-ext-diff --no-textconv -U0 -M --relative --src-prefix=a/ --dst-prefix=b/ --end-of-options <base> [<head>] -- [paths]`. Explicit prefixes override any `diff.noprefix` or `diff.mnemonicPrefix` the user has set. Untracked files come from `git ls-files -z --others --exclude-standard -- [paths]`. Keys are POSIX paths relative to `git.cwd`.

```typescript
// node/blame.ts
/** Line → author time; null for boundary commits and the all-zero (uncommitted) SHA. */
export function parseBlamePorcelain(out: Buffer): Map<number, Date | null>;
/** One blame per file, memoised, at most 4 running at once. */
export function createGitBlameProvider(git: Git): BlameProvider;   // core BlameProvider
export const nullBlameProvider: BlameProvider;
```

The provider runs `git blame --porcelain --no-textconv [--root] --end-of-options -- <file>`. `--end-of-options` is needed because git blame otherwise reads a path such as `-n.md` after `--` as a revision. `--root` is passed only when `rev-parse --is-shallow-repository` says `false`: git marks root commits as `boundary` without it, and in a shallow clone the history cut must stay a boundary (null).

```typescript
// node/baseline.ts
export const BASELINE_PATH = '.necromancer/baseline.json';
export function fingerprint(file: string, canonicalUrl: string, reasonCode: ReasonCode): string;
  // sha256 hex of `${file}\0${canonicalUrl}\0${reasonCode}`
export function baselineFrom(findings: readonly Finding[]): Set<string>;   // vampire|ghost|zombie|wanderer only
export function serializeBaseline(fps: Iterable<string>): string;          // {"version":1,"fingerprints":[sorted]}, 2-space indent, LF, trailing \n
export function parseBaseline(text: string): Set<string>;                  // throws BAD_BASELINE (also for unknown keys)
export function applyBaseline(findings: readonly Finding[], fps: ReadonlySet<string>):
  { visible: Finding[]; hiddenOccurrences: number };                         // returns copies; never mutates

// node/config-file.ts
export interface SurfaceConfig extends ResolvedNecroConfig { include: string[]; exclude: string[] }
export const CONFIG_FILE_NAME = 'necromancer.config.json';
export const MAX_CONFIG_BYTES = 64 * 1024;
export const DEFAULT_INCLUDE: readonly string[];  // ["**/*.{md,mdx,html,htm}", "**/package.json"]
export const DEFAULT_EXCLUDE: readonly string[];  // ["**/node_modules/**", "**/.git/**", ".necromancer/**"]
/** JSON.parse only; $schema ignored, unknown keys → warnings; throws NecroError('INVALID_CONFIG') naming the key. */
export function parseConfigText(text: string, source: string): { config: SurfaceConfig; warnings: string[] };

// node/ports.ts
export function createNodePorts(opts?: {
  githubToken?: string;            // the only token source; the environment is never read
  git?: Git | null;                // blame source; null → nullBlameProvider
  http?: HttpClientImplOptions; dns?: DnsResolverImplOptions;   // tests inject a MockAgent / resolver
  githubFetch?: typeof fetch; githubBaseUrl?: string;
}): Ports;
```

`parseConfigText` drops unknown keys (with a warning) and passes the rest to core `validateConfig` (C3), so the value rules stay in one place. Prototype keys (`__proto__`, `constructor`, `prototype`) are rejected. `failOn` is further limited to `vampire`, `ghost`, `zombie`, `wanderer` or `none`. `createNodePorts` builds the production `HttpClient`, `DnsResolver`, `RdapClient`, `WaybackClient` and `GitHubClient` from `packages/core/src/ports/*-impl.ts` plus the blame provider.

## CLI

### Interfaces

```typescript
// main.ts
export type ExitCode = 0 | 1 | 2;
export interface CliDeps {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  stdout: NodeJS.WritableStream & { isTTY?: boolean };
  stderr: NodeJS.WritableStream;
  ports?: Ports;                  // default: core/node createNodePorts({ githubToken: env.GITHUB_TOKEN, git }) (C2)
  cache?: Cache;                  // default: core DiskCache in the user cache folder <base>/link-necromancer, never inside the repository; InMemoryCache with one stderr notice when that is not possible (C2)
  git?: Git | null;               // default: createGit(cwd) when isWorkTree, else null
}
export function run(argv: readonly string[], deps: CliDeps): Promise<ExitCode>;

// args.ts
export type FailOn = 'vampire' | 'ghost' | 'zombie' | 'none';
export type Command =
  | { name: 'scan'; paths: string[]; format: 'pretty' | 'json' | 'sarif' | 'markdown';
      output?: string; changedSince?: string; seance: boolean; failOn?: FailOn; baseline: boolean }
  | { name: 'fix'; paths: string[]; dryRun: boolean; minConfidence?: number; seance: boolean; baseline: boolean }
  | { name: 'check'; url: string; linkedAt?: Date }
  | { name: 'baseline'; paths: string[]; seance: boolean }
  | { name: 'help' };
export class UsageError extends Error {}
export function parseCommand(argv: readonly string[]): Command;

// commands/prepare.ts
export interface Prepared {
  config: SurfaceConfig; files: string[]; result: ScanResult;
  visible: Finding[]; hiddenOccurrences: number;
}
export function prepare(opts: { paths: string[]; changedSince?: string; seance: boolean;
  failOn?: FailOn; baseline: boolean }, ctx: CommandContext): Promise<Prepared>;
export interface CommandContext {
  root: string; deps: CliDeps; ports: Ports; cache: Cache; git: Git | null; warn(msg: string): void;
}

// pretty.ts
export function sanitizeTerminal(s: string, multiline?: boolean): string;
export function formatPretty(findings: readonly Finding[], o: { color: boolean; hidden: number; skippedSeance: number }): string;
export function formatCheck(f: Finding, fixes: readonly FixCandidate[], o: { color: boolean }): string;

// output.ts
export function writeReport(text: string, target: { file?: string; stdout: NodeJS.WritableStream }): Promise<void>;
```

`--no-seance` is accepted by `scan`, `fix` and `baseline`. `--no-baseline` is accepted by `scan` and `fix`. `check` takes only `--linked-at`.

### Data flow

```mermaid
flowchart LR
  A[argv] --> P[parseCommand] --> C[parseConfigText]
  C --> F[selectFiles]
  F --> L{--changed-since?}
  L -- yes --> D[resolveCommit + changedLines] --> S
  L -- no --> S["core scan(files, config, ports+blame, {cache}, lineFilter)"]
  S --> B[applyBaseline]
  B --> O{command}
  O -- scan --> R["formatReport / formatPretty → writeReport"] --> X["shouldFail → exit 0/1"]
  O -- fix --> Z["resurrect (if fixes empty) → applyFixes or formatReport 'patch'"]
  O -- baseline --> W[serializeBaseline → atomic write]
```

`fix --dry-run` passes `fileContents` (a `Map` of file path to the bytes read through `resolveInside`) for every file referenced by a finding with fixes. `check` calls `checkUrls([{ url, linkedAt }], { seance }, ports, { cache })`, then `resurrect` when the verdict is neither `alive` nor `unknown`.

Pretty output strips characters matching `[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]` (line feed kept only when `multiline`). It colours with `styleText` only when `stdout.isTTY && !env.NO_COLOR`. Fetched text from séance evidence is printed as plain text and never interpreted.

## Action

### Runner protocol (no `@actions/core`)

```typescript
// runner/commands.ts
export function escapeData(s: string): string;       // % → %25, \r → %0D, \n → %0A
export function escapeProperty(s: string): string;   // escapeData + : → %3A, , → %2C
export interface AnnotationLoc { file: string; line: number; title?: string }
export interface Runner {
  debug(msg: string): void;
  info(msg: string): void;                                   // trusted text only
  untrusted(lines: readonly string[]): void;                 // ::stop-commands::<uuid> … ::<uuid>::
  notice(msg: string, loc?: AnnotationLoc): void;
  warning(msg: string, loc?: AnnotationLoc): void;
  error(msg: string, loc?: AnnotationLoc): void;
  mask(secret: string): void;                                // ::add-mask::
  setOutput(name: string, value: string): void;              // GITHUB_OUTPUT heredoc
  appendSummary(markdown: string): void;                     // GITHUB_STEP_SUMMARY
}
export function createRunner(env: Readonly<Record<string, string | undefined>>,
  io: { write(line: string): void; appendFile(path: string, data: string): void }): Runner;
```

`setOutput` writes `name<<D\nvalue\nD\n`, where `D = 'ghadelimiter_' + randomUUID()`. It throws when `name` is not `[A-Za-z0-9_-]+` or when `value` contains `D`. Annotation and command messages always go through `escapeData`, so data cannot end a command line and start a new one. The `untrusted` token is a fresh UUID per call, so scanned text cannot guess the token and resume command processing.

### Context

```typescript
// runner/context.ts
export interface ActionContext {
  mode: 'pr' | 'patrol';
  token: string;
  configPath: string;          // POSIX, relative, inside workspace
  sarifFile: string;           // POSIX, relative, inside workspace
  failOn?: FailOn;
  workspace: string;           // GITHUB_WORKSPACE (absolute)
  eventName: string;
  repository: { owner: string; repo: string };
  ref: string; sha: string;
  apiUrl: string; runUrl: string;
  pullRequest?: { number: number; baseSha: string; isFork: boolean };
}
export class ActionInputError extends Error {}
export function readContext(env: Readonly<Record<string, string | undefined>>,
  readFile: (p: string) => string): ActionContext;
```

Inputs are read as `env['INPUT_' + name.toUpperCase()]`, trimmed (for example `INPUT_FAIL-ON`). The event payload comes from `GITHUB_EVENT_PATH`. `isFork` is true when `pull_request.head.repo` is null or its `full_name` differs from `pull_request.base.repo.full_name`. SHAs must match `^[0-9a-f]{40}([0-9a-f]{24})?$`. `GITHUB_REPOSITORY` must match `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`. Branch names and titles are never read into the context.

### Sanitizer

```typescript
// render/sanitize.ts
export const MAX_CELL = 200;
export const MAX_BODY = 65_000;
/** Inline code span; for bullet lists and prose. */
export function code(value: string, max?: number): string;
/** code() plus `|` → `\|`; for GFM table cells. */
export function cell(value: string, max?: number): string;
export function confidence(n: number): string;          // "0.95"
/** Joins rows until MAX_BODY would be exceeded, then adds "…and N more — see <runUrl>". */
export function fitBody(head: string, rows: readonly string[], tail: string, runUrl: string): string;
```

`code()` removes the control and bidi characters listed above, maps CR, LF and TAB to spaces, truncates to `max` code points plus `…`, and wraps the value in a backtick fence one longer than its longest backtick run. It pads with a space when the value starts or ends with a backtick, and renders an empty value as `` ` ` ``. Code spans produce no links, mentions, issue references or HTML in GitHub Markdown, so a scanned URL (possibly a Vampire) is never clickable. The hidden markers `<!-- link-necromancer:summary -->` and `<!-- link-necromancer:resurrection -->` appear only as the first line written by the renderer. Inside a code span the same text is inert.

### GitHub API

```typescript
// github/api.ts
export class PermissionError extends Error {
  constructor(message: string, readonly status: 401 | 403, readonly permission: string);
}
export interface GitHubApi {
  identity(): Promise<string>;   // GET /user login; on 401/403 'github-actions[bot]'
  listIssueComments(issue: number): AsyncIterable<{ id: number; body: string; author: string }>;
  createIssueComment(issue: number, body: string): Promise<void>;
  updateIssueComment(id: number, body: string): Promise<void>;
  getDefaultBranch(): Promise<string>;
  getBranchSha(branch: string): Promise<string | null>;
  commitsAhead(base: string, head: string): Promise<Array<{ sha: string; message: string }>>;
  createBlob(content: Buffer): Promise<string>;
  createTree(baseTree: string, entries: Array<{ path: string; mode: '100644' | '100755'; sha: string }>): Promise<string>;
  createCommit(message: string, tree: string, parents: string[]): Promise<string>;
  setBranch(branch: string, sha: string, exists: boolean): Promise<void>;   // create, or force-update
  findOpenPull(head: string, base: string): Promise<{ number: number; url: string } | null>;
  createPull(head: string, base: string, title: string, body: string): Promise<string>;
  updatePull(n: number, title: string, body: string): Promise<void>;
}
export function createApi(ctx: ActionContext, opts?: { fetch?: typeof fetch }): GitHubApi;
```

The wrapper builds `new Octokit({ auth: ctx.token, baseUrl: ctx.apiUrl, request: { fetch } })`. Tests pass `undici`'s `fetch` bound to a `MockAgent`. Octokit's 401/403 errors become `PermissionError`, with `permission` set per call (`pull-requests: write`, `contents: write`).

```typescript
// github/comment.ts
export function upsertSummaryComment(api: GitHubApi, issue: number, body: string | null):
  Promise<'created' | 'updated' | 'unchanged' | 'skipped'>;
// body null = all clear: update an existing comment to the all-clear text, else 'skipped'.
// The match requires body.startsWith(MARKER) && author === identity; only the first match is used.

// github/resurrection.ts
export const BRANCH = 'necromancer/resurrection';
export const TRAILER = 'Link-Necromancer: patrol';
export function publishResurrection(api: GitHubApi, a: {
  headSha: string; headTree: string; defaultBranch: string;
  files: Array<{ path: string; content: Buffer; mode: '100644' | '100755' }>;
  title: string; body: string;
}): Promise<{ status: 'published'; url: string } | { status: 'branch-not-ours' }>;
```

`publishResurrection` checks the existing branch first. Every commit returned by `commitsAhead(defaultBranch, BRANCH)` must contain `TRAILER`, otherwise it returns `branch-not-ours` and writes nothing. It then creates blobs, a tree based on `headTree`, and a commit with parent `headSha`, force-sets the branch, and creates or updates the pull request. File modes come from `git ls-tree -z HEAD -- <path>`. Entries that are not `100644` or `100755` (such as symlinks or submodules) are never patched, because `selectFiles` already excludes them.

### `pr` mode

```mermaid
sequenceDiagram
  participant M as modes/pr.ts
  participant G as git
  participant C as core
  participant A as GitHub API
  M->>G: rev-list --parents -n1 HEAD → base = HEAD^1, or merge-base(pull_request.base.sha, HEAD)
  M->>G: cat-file blob base:<config>, base:.necromancer/baseline.json (missing → defaults / none)
  M->>G: changedLines(base, HEAD)
  M->>C: scan(changed ∩ Candidate_Files, config, ports+blame, {}, lineFilter)
  M->>M: applyBaseline
  M->>C: resurrect, in parallel through the shared scheduler, for at most 25 vampire/ghost/zombie/wanderer findings with empty fixes (code-running and vampire first), 90 s total; unfinished or failed searches are "not searched"
  M->>C: formatReport(visible, 'sarif') → sarif-file
  M->>M: annotations (≤10 error, ≤10 warning)
  M->>A: upsertSummaryComment (PermissionError or fork → step summary + warning)
  M->>C: shouldFail(visible, config with failOn) → exit 0/1
```

The Action reads trusted config and baseline as data from Base_Commit. Neither is ever executed. This is a second line of defence, not a guarantee. A `pull_request` run uses the workflow file from the merge commit, so a pull request that edits the workflow controls its own run (with a read-only token and no secrets when it comes from a fork). The README therefore recommends requiring approval for fork workflow runs and adding CODEOWNERS entries for `.github/workflows/` and the config file. The Action never runs `npm`, `pnpm`, hooks or scripts from the checkout. When `isFork` is true, the Action skips the comment call entirely, because a fork token is read-only. It writes the same body to the step summary instead and logs a warning. Blame in a shallow clone returns `null` for boundary lines, so the re-registration check and séance simply do not run for those lines.

The Suggested fix column says `none found` only for a finding whose fix search finished without a candidate. A finding that was not searched (over the limit of 25, cut off by the 90-second limit, or whose search threw) says `not searched`, and the comment states how many. A slow or failing search never fails the run.

### `patrol` mode

```mermaid
flowchart LR
  V["validate event + GITHUB_REF == refs/heads/default"] --> S["scan all Candidate_Files (config + baseline from working tree)"]
  S --> R["resurrect where fixes empty, all in parallel through the shared scheduler"] --> P["applyFixes(dryRun=false) → PatchSummary"]
  P --> Q{applied > 0}
  Q -- yes --> U["publishResurrection: title 'Resurrection: N links restored'"]
  Q -- no --> E["update open PR body if any; review list → step summary"]
  S --> SF[SARIF → sarif-file]
```

N is `PatchSummary.applied.length` (C4). The evidence table is built from `applied`. The review list contains `vampire` findings first, then every finding whose best fix was not applied: `autoApply` false, confidence below `fix.minConfidence`, or bare-URL occurrences only.

## Packaging the Action

`uses: <owner>/<repo>/packages/action@v1` makes the runner fetch the repository at that ref and run `node packages/action/dist/index.mjs`. Nothing is installed, so `dist/` must be self-contained and committed.

- **Recommended (needs approval): `esbuild` as a dev dependency of `packages/action`.** `scripts/build.mjs` bundles `src/main.ts` with `platform: 'node'`, `format: 'esm'`, `target: 'node24'`, `bundle: true`, `minify: false`, `sourcemap: false`, and a `createRequire` banner for CommonJS dependencies, into `dist/index.mjs`. It uses the metafile to write `dist/THIRD_PARTY_LICENSES.txt`, holding the sorted LICENSE text of every bundled package. Output is deterministic, so a rebuild on a clean tree reproduces the committed bytes.
- **Fallback without a new dependency:** `tsc --build` to `packages/action/lib/`, then `pnpm --filter @link-necromancer/action deploy --prod --config.node-linker=hoisted packages/action/dist` (with `injectWorkspacePackages` or `--legacy`, depending on the pnpm version). This yields a flat `dist/node_modules` with no symlinks, and `runs.main` becomes `dist/lib/main.js`. The cost is thousands of committed files and much larger diffs.

For either option:

- `.gitignore` gains `!packages/action/dist/` (the root rule `dist/` would otherwise hide it). `.gitattributes` gains `packages/action/dist/** linguist-generated=true`. The existing `eol=lf` keeps the bytes the same on Windows.
- Developers run `pnpm --filter @link-necromancer/action build` and commit `dist/` together with the source change. The CI job `action-dist` rebuilds and runs `git diff --exit-code -- packages/action/dist`. It then copies `action.yml` and `dist/` to an empty temporary directory and runs `node dist/index.mjs` with `INPUT_MODE=pr` and `GITHUB_EVENT_NAME=push`. It expects exit 2 and an `::error::` line, which proves the bundle loads with no `node_modules`.
- `runs.using` is `node24`, the newest runtime at the time of writing. The build task re-checks GitHub's documentation and updates both `action.yml` and the esbuild target together.
- Release tags (`v1`, `v1.x.y`) are created by the maintainer. Nothing in this spec pushes or publishes.

## Error handling

| Condition | CLI | Action |
|---|---|---|
| Bad flag or input | `UsageError` → message + usage on stderr, exit 2 | `ActionInputError` → `::error::`, exit 2 |
| Config invalid (`NecroError` `INVALID_CONFIG`) | exit 2, key named | exit 2, key named |
| Path outside root, symlink, missing | exit 2 for arguments; skipped with a warning during walks | skipped with `::warning::` |
| Not a git repo or bad ref (`RepoError`) | exit 2 | exit 2; `MISSING_COMMIT` message recommends `fetch-depth` |
| Git non-zero exit | exit 2 with sanitised stderr | exit 2 with sanitised stderr |
| `PATCH_CONFLICT` | exit 2, no file written (core guarantee) | exit 2, nothing published |
| `PermissionError` on comment | n/a | step summary + `::warning::`, continue |
| `PermissionError` on branch or PR | n/a | exit 2, message names permissions and repository setting |
| `branch-not-ours` | n/a | `::warning::`, summary written, exit 0 |
| Unexpected exception | exit 2; stack only when `NECRO_DEBUG=1` | exit 2; stack via `::debug::` (visible with `RUNNER_DEBUG=1`) |

Messages that include Untrusted_Text pass through `sanitizeTerminal` (CLI) or `untrusted()`/`escapeData` (Action). The token is masked before the context is logged, and no error path prints `env`.

## Correctness properties

1. **Exit code.** For any finding set and config, `scan` exits 1 iff `shouldFail(visible, config)` is true, and 0 otherwise. Errors always give 2. *(R1.10, R10.7)*
2. **Baseline round trip.** `parseBaseline(serializeBaseline(fps))` equals `fps`, and serialising is order-independent, so shuffled input gives identical bytes. *(R5.2)*
3. **Baseline hiding.** An occurrence is hidden iff `fingerprint(file, canonicalUrl, reasonCode)` is in the baseline. Changing any of the three un-hides it. A finding disappears iff all its occurrences are hidden. *(R5.3)*
4. **Diff line soundness.** For generated old/new texts, `parseUnifiedDiff(createTwoFilesPatch(old, new))` (`diff` package) returns exactly the new-file line numbers of inserted or changed lines, and nothing for pure deletions. *(R2.1, R2.2, R10.2)*
5. **Git path quoting.** For any file name, `parseUnifiedDiff` on git's C-quoted header returns the original name. *(R8.6)*
6. **Sanitizer inertness.** For any string `s`, a GFM table row built from `cell(s)` parses (with `unified` + `remark-gfm`) to exactly the expected number of cells. Each such cell holds a single `inlineCode` node whose value is the cleaned, truncated `s`, and the tree contains no `html`, `link` or `image` node. *(R12.2, R12.3, R12.5)*
7. **Command escaping.** For any string `s`, `escapeData(s)` contains no CR or LF, and decoding it gives back `s`. The same holds for `escapeProperty` with `:` and `,`. *(R9.7)*
8. **Output delimiter.** For any value, `setOutput` either writes a block that a heredoc parser reads back as exactly `value`, or throws. *(R9.6)*
9. **Path containment.** For any relative path string, `resolveInside(root, p)` throws or returns a path inside `root` that is not a symlink. *(R1.5, R11.5)*
10. **No shell.** Every `execFile` call recorded by the injected spy has `shell: false`, and every path argument comes after `--`. *(R8.1, R8.2)*
11. **Comment idempotence.** Running `pr` mode twice on the same pull request leaves exactly one marker comment authored by Identity. *(R10.5)*
12. **Base-commit trust.** Changing `failOn`, `failOnMinConfidence` or the baseline in the pull request head never changes the `pr` mode exit code. *(R11.1)*
13. **Terminal safety.** For any string, `sanitizeTerminal` output contains no character from the removed set. *(R7.3)*
14. **Glob agreement.** `compileGlob` agrees with a table of minimatch-style cases (`**/` matching zero directories, `*` not crossing `/`, braces). *(R1.3)*

## Test strategy

- **Unit tests (Vitest)** for each module in isolation. Fake `Git` objects return recorded stdout. Core mock ports come from `packages/core/src/ports/mocks` via the core export (C2).
- **Property tests (fast-check)** for properties 2–9 and 13. Property 6 uses `fc.fullUnicodeString()` plus a biased arbitrary built from `` ` | < > @ # [ ] ( ) ! \n \r \u202e `` and `<!-- link-necromancer:summary -->`.
- **Git integration tests** create temporary repositories with `git init` under `os.tmpdir()` (local, offline). They commit files named `a b.md`, `$(touch pwned).md`, `` `x`.md ``, `;x;.md`, `-n.md`, `"q".md`, `ü.md`, `*.md` and, on POSIX only, `new\nline.md`, on a branch named `$(touch pwned)`. They then run `selectFiles`, `changedLines`, blame, `pr` mode and the CLI, and assert that no `pwned` file exists anywhere under the temp directory.
- **Action integration tests** call `main()` in-process with a fake env (`GITHUB_*`, `INPUT_*`), temporary `GITHUB_EVENT_PATH`, `GITHUB_OUTPUT` and `GITHUB_STEP_SUMMARY` files, a `MockAgent` with `disableNetConnect()` for `api.github.com`, and core mock ports. Scenarios: same-repo PR (comment created, then updated); fork PR (no API write, summary written); 403 on comment; config weakened in the PR head (exit code unchanged); patrol with fixes (blob/tree/commit/ref/PR calls asserted); patrol with no fixes; branch not ours; 403 on PR creation.
- **CLI integration tests** call `run()` with in-memory streams on fixture trees, including `examples/haunted-docs/` once core task 20 exists. They cover every exit code, `--output`, `--changed-since`, `fix --dry-run` (no file changes; diff printed), and baseline round trip.
- **Dist smoke test** runs in the `action-dist` CI job as described under Packaging.
- No test makes a live network call. The core opt-in `NECRO_LIVE=1` smoke test is not extended.

## Core changes needed

These are requests to the core-engine spec. This spec does not edit core.

- **C1. Scan root.** `scan()` needs to know the root that `Occurrence.file` is relative to, and `applyFixes()` needs the same root to find files. Proposal: `Runtime.rootDir?: string` (default `process.cwd()`), with `applyFixes(findings, config, dryRun, runtime?)`. The patcher should also refuse to write through symlinks or outside `rootDir`.
- **C2. Exports.** `createNodePorts` is done: it is exported from `@link-necromancer/core/node` and returns a complete `Ports` (blame comes from its `git` option). Still to export from `src/index.ts`: `DiskCache`, `InMemoryCache`, the `Cache` and `Runtime` types, `Scheduler`, `CheckTarget`, `CheckOptions`, and the port mocks (via a `@link-necromancer/core/testing` subpath).
- **C3. Config.** Add `include?: string[]` and `exclude?: string[]` to `NecroConfig`. Export `validateConfig(value: unknown): NecroConfig`, which throws `NecroError('INVALID_CONFIG')` naming the key, so surfaces can fail before any network call.
- **C4. Applied fixes.** Add `applied: Array<{ file: string; line: number; oldUrl: string; newUrl: string; source: FixSource; confidence: number; verdict: Verdict; reasonCode: ReasonCode }>` to `PatchSummary`. Without it, the Action would have to repeat the patcher's selection rule to build the evidence table and count N.
- **C5. Patch preview consistency.** `formatReport(..., 'patch')` picks the highest-confidence candidate, while `applyFixes` picks the best `autoApply` candidate at or above `fix.minConfidence` and skips bare URLs. The patch formatter should use `applyFixes`' rule (from `config.fix`) so `fix --dry-run` shows exactly what `fix` writes.
- **C6. Who fills `Finding.fixes`.** State whether `scan()` calls `resurrect()`. The surfaces call `resurrect()` only when `fixes` is empty, which is correct either way but costs extra requests if `scan()` already ran it.
- **C7. `CheckOptions`.** Accept `timeoutMs`, `ignoreUrls` and `concurrency` so `necro check` honours the config file.
- **C8. SARIF details.** Give each rule a `shortDescription` and a `help` text per reason code (product decision 7.1). Add `partialFingerprints["necro/v1"]` equal to `fingerprint(file, canonicalUrl, reasonCode)` so code-scanning alerts and the baseline agree.
- **C9. Markdown escaping.** The core Markdown formatter output is often pasted into GitHub. It should apply the same inert code-span rendering as the Action's Sanitizer, or core could export that sanitizer for both.
- **C10. Shared repo helpers. Done.** The git runner, glob, file selection and containment, diff and blame parsing, baseline, config file and `createNodePorts` live in `packages/core/src/node/`, exported through the `@link-necromancer/core/node` subpath (see Shared Node helpers). The mirror fallback and its CI check are dropped.
