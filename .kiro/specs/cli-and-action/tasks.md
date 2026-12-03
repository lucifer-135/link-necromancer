# Implementation Tasks: CLI and GitHub Action

Every task is test-first: write the listed tests, see them fail, then implement until they pass. All tests run offline (R15.1). `(Cn)` marks a task that is blocked until core change Cn from design.md lands. Tasks in the same group touch different files and can run in parallel once their dependencies are done.

| Group | Tasks | Depends on |
|---|---|---|
| A | 1 | none |
| B | 2–8 (done in core, C10) | none |
| C | 9, 10, 11 | 1 |
| D | 12 → 13, 14, 15, 16 → 17 → 18 | B, C |
| E | 20, 21, 22, 23 | 1 |
| F | 24, 25, 26, 27 | 22, 23 |
| G | 28 → 29, 30 → 31 → 32 | E, F |
| H | 33, 34 | 31 (34 can start any time) |

## Task List

- [ ] 0. Confirm core changes
  - Raise C1–C10 from design.md "Core changes needed" against `.kiro/specs/core-engine/`. Do not edit core from this spec.
  - C10 is done: tasks 2–8 were implemented in `packages/core/src/node/` and are imported from `@link-necromancer/core/node`. Task 19 (the Action mirror) is dropped. No surface keeps its own copy of these helpers.
  - Requirements: none (tracking only)

- [ ] 1. Scaffold `packages/cli` and `packages/action`
  - Tests first: `packages/cli/tests/smoke.test.ts` imports `src/main.ts`. `packages/action/tests/action-yml.test.ts` asserts `action.yml` declares the inputs and outputs from R9.5 and R9.6 with their defaults, `runs.using: node24` and `runs.main`; it uses string matching, since no YAML parser is approved.
  - Create `packages/cli/{package.json,tsconfig.json,vitest.config.ts}`, `src/bin.ts` and `src/main.ts` stubs. `package.json` has name `@link-necromancer/cli`, `bin.necro`, and depends on `@link-necromancer/core` via `workspace:*`.
  - Create `packages/action/{package.json,tsconfig.json,vitest.config.ts,action.yml}` and a `src/main.ts` stub. The package depends on `@link-necromancer/core` and `@octokit/rest`.
  - Update the root `package.json` `typecheck` script to build `packages/cli` and `packages/action` too. Root `vitest.config.ts` already picks up `packages/*/vitest.config.ts`.
  - Requirements: 9.1, 9.5, 9.6

- [x] 2. Hardened git runner (`packages/core/src/node/git.ts`, `packages/core/src/node/errors.ts`) (C10)
  - Tests (`packages/core/tests/node-git.test.ts`): an injected `execFile` spy sees `shell: false`, the fixed prefix (`--literal-pathspecs`, `core.quotePath=false`, `core.fsmonitor=false`), `GIT_TERMINAL_PROMPT=0`, and no `GIT_EXTERNAL_DIFF`, `GIT_PAGER` or `GIT_ASKPASS` in the child env. `resolveCommit` rejects `-x` and `--output=x` without spawning git, resolves a real ref in a temp repo, and throws `BAD_REF` for an unknown ref and `NOT_A_REPO` outside a work tree. `isWorkTree` returns true and false correctly.
  - Implement `RepoError`, `createGit`, `isWorkTree`, `resolveCommit`.
  - Requirements: 2.3, 8.1, 8.2, 8.3

- [x] 3. Glob matcher (`packages/core/src/node/glob.ts`) (C10)
  - Tests (`packages/core/tests/node-glob.test.ts`): a case table for property 14: `**/` matches zero or more directories, `*` and `?` never cross `/`, `{md,mdx}`, `[ab]`, root-only patterns without `/`, and regex metacharacters in literal parts such as `a+b(1).md`.
  - Implement `compileGlob` and `matchesAny`.
  - Requirements: 1.3

- [x] 4. Diff parser and changed lines (`packages/core/src/node/diff.ts`) (C10)
  - Tests (`packages/core/tests/node-diff.test.ts`):
    - Property 4, using `diff.createTwoFilesPatch` to generate patches.
    - Property 5, with C-quoted headers (`"a/\303\274.md"`, `\"`, `\t`, `\n`).
    - Renames, `/dev/null` adds and deletes, binary files.
    - A temp-repo test with the hostile names from R8.6, covering staged, unstaged and untracked files and `--relative` from a subdirectory.
  - Implement `parseUnifiedDiff`, `toLineFilter`, `changedLines`.
  - Requirements: 2.1, 2.2, 8.2, 8.6, 10.2

- [x] 5. Blame provider (`packages/core/src/node/blame.ts`) (C10)
  - Tests (`packages/core/tests/node-blame.test.ts`):
    - Porcelain fixtures: repeated SHAs with headers given only once, `boundary` returns null, the all-zero SHA returns null, `author-time` becomes a `Date`.
    - At most 4 concurrent `git blame` processes, and one process per file (memoised).
    - A temp-repo test with a shallow clone (`--depth 1` from a local path).
  - Implement `parseBlamePorcelain` and `createGitBlameProvider`.
  - Requirements: 8.3, 8.5

- [x] 6. Baseline (`packages/core/src/node/baseline.ts`) (C10)
  - Tests (`packages/core/tests/node-baseline.test.ts`):
    - Properties 2 and 3 with fast-check.
    - A known-answer fingerprint vector.
    - `alive` and `unknown` findings are excluded.
    - `parseBaseline` throws `BAD_BASELINE` for wrong `version`, a non-hex entry, or invalid JSON.
    - `applyBaseline` does not mutate its input.
  - Implement the functions listed in design.md `node/baseline.ts`.
  - Requirements: 5.1, 5.2, 5.3, 5.5

- [x] 7. Config file parser (`packages/core/src/node/config-file.ts`) (C3, C10)
  - Tests (`packages/core/tests/node-config-file.test.ts`):
    - An empty object gets the defaults, including `DEFAULT_INCLUDE` and `DEFAULT_EXCLUDE`.
    - `$schema` is ignored and an unknown key gives a warning.
    - A wrong type for `include`, `failOn` or `seance.driftThreshold` throws `INVALID_CONFIG` naming the key.
    - Invalid JSON throws.
    - A source check asserts the module contains no `import()`, `require`, `createRequire` or `eval`.
  - Implement `parseConfigText`, delegating value checks to core `validateConfig`.
  - Requirements: 6.1, 6.2, 6.3

- [x] 8. File selection and containment (`packages/core/src/node/files.ts`) (C10)
  - Tests (`packages/core/tests/node-files.test.ts`):
    - Property 9 for `resolveInside` with generated `..`, absolute, drive-letter and NUL-containing paths.
    - Symlinked files and directories are skipped, including a symlink to a file outside root (POSIX only, plus Windows where symlink creation is allowed).
    - Git mode respects `.gitignore` and the walk mode result is sorted.
    - An explicit file bypasses `include` but not `exclude`.
    - A missing argument throws `NOT_FOUND`.
    - Lexically outside paths throw `OUTSIDE_ROOT` with no file system call; `readContained` skip reasons.
  - Implement `selectFiles` and `resolveInside`, plus `isInside`, `checkPathInput`, `resolveTarget` and `readContained` for the MCP server.
  - Requirements: 1.2, 1.3, 1.4, 1.5, 11.5

- [ ] 9. Argument parsing (`packages/cli/src/args.ts`)
  - Tests (`tests/args.test.ts`):
    - Each command with every flag, and that `pretty` is the default format.
    - `UsageError` for: an unknown flag, `--fail-on wanderer`, `--format patch`, `--min-confidence 1.5` or `abc`, `--linked-at 2020-13-01`, a missing URL for `check`, and `--no-baseline` on `check`.
    - Positional values after `--` are treated as paths.
  - Implement `parseCommand` with `node:util` `parseArgs({ strict: true, allowPositionals: true })`.
  - Requirements: 1.6, 1.8, 1.9, 3.2, 4.2

- [ ] 10. Pretty formatter (`packages/cli/src/pretty.ts`)
  - Tests (`tests/pretty.test.ts`):
    - Property 13 for `sanitizeTerminal`.
    - Vampire group first, `alive` hidden, `unknown` in a "could not decide" group.
    - The `[unverified]` marker and the best fix line.
    - ESC sequences in a URL and link text are stripped.
    - No colour unless both TTY and no `NO_COLOR`.
    - `formatCheck` prints every `Evidence` field present, plus the séance snapshot URL, drift and word diff.
  - Implement `sanitizeTerminal`, `formatPretty`, `formatCheck` using `util.styleText`.
  - Requirements: 4.1, 7.1, 7.2, 7.3, 7.4

- [ ] 11. Report writer (`packages/cli/src/output.ts`)
  - Tests (`tests/output.test.ts`): stdout by default; a file target is written via a temp file then renamed, leaving no partial file when the write fails; an existing file is replaced.
  - Implement `writeReport`.
  - Requirements: 1.7

- [ ] 12. Shared command preparation (`packages/cli/src/commands/prepare.ts`) (C1, C2)
  - Tests (`tests/commands/prepare.test.ts`):
    - Uses core mock ports.
    - The config file is loaded from root, and flags override config values.
    - `--changed-since` passes the expected `lineFilter`, and `--no-seance` sets `seance.enabled=false`.
    - The baseline is applied unless `--no-baseline`, and the hidden count is returned.
    - `DiskCache` is rooted at `.necromancer/cache`.
    - `GITHUB_TOKEN` is passed to `createNodePorts` and appears in no output.
  - Implement `prepare` and `CommandContext` construction.
  - Requirements: 1.1, 1.2, 1.8, 1.11, 1.12, 2.1, 5.3, 5.4, 6.4

- [ ] 13. `scan` command (`packages/cli/src/commands/scan.ts`)
  - Tests (`tests/commands/scan.test.ts`): each format goes through `formatReport` or `formatPretty`; `--output` writes a file without colour; the hidden count goes to stderr; exit 1 or 0 follows `shouldFail` on the visible findings.
  - Implement `scanCommand`.
  - Requirements: 1.6, 1.7, 1.10, 5.4

- [ ] 14. `fix` command (`packages/cli/src/commands/fix.ts`) (C1, C5, C6)
  - Tests (`tests/commands/fix.test.ts`):
    - `resurrect` is called only for actionable findings with empty `fixes`.
    - `--dry-run` writes no file (checked by hashing the tree before and after) and prints the patch, or prints nothing when there are no fixes.
    - `--min-confidence 0.5` warns on stderr.
    - A non-dry run prints the patched files and skipped count.
    - `PATCH_CONFLICT` gives exit 2.
    - Baselined findings are not fixed.
  - Implement `fixCommand`.
  - Requirements: 3.1, 3.2, 3.3, 3.4, 3.5

- [ ] 15. `check` command (`packages/cli/src/commands/check.ts`) (C7)
  - Tests (`tests/commands/check.test.ts`):
    - `checkUrls` receives `linkedAt`.
    - `resurrect` is skipped for `alive` and `unknown`.
    - A non-http URL prints `unknown/skipped`.
    - The exit code follows `shouldFail([finding])`.
  - Implement `checkCommand`.
  - Requirements: 4.1, 4.2, 4.3

- [ ] 16. `baseline` command (`packages/cli/src/commands/baseline.ts`)
  - Tests (`tests/commands/baseline.test.ts`):
    - Writes `.necromancer/baseline.json`, creating the directory if needed.
    - The output is byte-identical across two runs with shuffled findings.
    - The existing baseline is ignored while scanning.
    - A following `scan` hides exactly the baselined occurrences.
  - Implement `baselineCommand`.
  - Requirements: 5.1, 5.2, 5.3

- [ ] 17. Entry point (`packages/cli/src/main.ts`, `packages/cli/src/bin.ts`)
  - Tests (`tests/main.test.ts`):
    - Property 1 with generated findings and `failOn` values.
    - `UsageError`, `NecroError` and `RepoError` give exit 2 with a sanitised message.
    - Stack traces appear only with `NECRO_DEBUG=1`.
    - `help` exits 0.
  - Implement dispatch and top-level error handling. `bin.ts` sets `process.exitCode` and never calls `process.exit` before the streams flush.
  - Requirements: 1.10, 7.4

- [ ] 18. CLI integration tests (`packages/cli/tests/integration/cli.test.ts`)
  - Tests:
    - A temp repo with the hostile names and branch from R8.6 and R15.2. Run `scan`, `scan --changed-since HEAD~1`, `fix --dry-run`, `baseline` and `check`, and assert the exit codes, the `file:line` keys in the JSON output, and that no `pwned` file exists.
    - A test on `examples/haunted-docs/` with fixture-backed mock ports once core task 20 exists.
  - Requirements: 8.6, 15.1, 15.2

- [ ] 20. Workflow commands (`packages/action/src/runner/commands.ts`)
  - Tests (`tests/runner/commands.test.ts`):
    - Properties 7 and 8; property 8 uses a heredoc reader written in the test.
    - An invalid output name throws.
    - `untrusted()` uses a new token on each call.
    - Annotations carry escaped `file`, `line` and `title`.
    - `mask` emits `::add-mask::`.
    - The summary is appended to `GITHUB_STEP_SUMMARY`.
  - Implement `escapeData`, `escapeProperty`, `createRunner`.
  - Requirements: 9.4, 9.6, 9.7

- [ ] 21. Action context (`packages/action/src/runner/context.ts`)
  - Tests (`tests/runner/context.test.ts`):
    - Input defaults, and the `INPUT_FAIL-ON` name form.
    - Invalid `mode` or `fail-on`, and `config` or `sarif-file` set to `../x` or `/etc/x`, give `ActionInputError`.
    - SHA, PR-number and `GITHUB_REPOSITORY` validation.
    - Fork detection, including a deleted head repository.
    - `pr` mode with a `push` event and `patrol` mode with a `pull_request` event both fail.
    - A head branch named `$(touch pwned)` in the payload is never read.
  - Implement `readContext`.
  - Requirements: 9.5, 10.1, 11.3, 11.4, 13.1

- [ ] 22. Sanitizer (`packages/action/src/render/sanitize.ts`)
  - Tests (`tests/render/sanitize.test.ts`):
    - Property 6, parsing with `unified` + `remark-parse` + `remark-gfm` (dev dependencies).
    - Fixed cases: `@octocat`, `#1`, `https://evil.example/`, `<img src=x>`, `` ` `` runs, `|`, U+202E, and the marker strings.
    - Truncation at 200 code points without splitting a surrogate pair.
    - `fitBody` never exceeds `MAX_BODY` and reports the omitted count.
  - Implement `code`, `cell`, `confidence`, `fitBody`.
  - Requirements: 12.1, 12.2, 12.3, 12.4, 12.5

- [ ] 23. GitHub API wrapper (`packages/action/src/github/api.ts`)
  - Tests (`tests/github/api.test.ts`), using `MockAgent` with `disableNetConnect()`:
    - `baseUrl` comes from `GITHUB_API_URL`.
    - `identity()` falls back to `github-actions[bot]` on 403.
    - Comment listing paginates.
    - 401 and 403 become `PermissionError` with the right `permission`.
    - `setBranch` creates or force-updates.
    - `createBlob` sends base64.
  - Implement `createApi` and `PermissionError`.
  - Requirements: 11.2, 11.5, 13.9

- [ ] 24. PR comment renderer (`packages/action/src/render/pr-comment.ts`)
  - Tests (`tests/render/pr-comment.test.ts`):
    - The marker is on the first line.
    - Counts by verdict, and table columns verdict, location, URL, reason, confidence, suggested fix.
    - `unknown` appears in a separate "could not decide" list.
    - The annotation overflow note and the baseline hidden count are shown.
    - The all-clear text.
    - Every Untrusted_Text value passes through `cell` or `code` (checked with sentinel inputs).
  - Implement the renderer.
  - Requirements: 10.5, 10.6, 12.1, 12.4

- [ ] 25. Resurrection body renderer (`packages/action/src/render/resurrection-body.ts`) (C4)
  - Tests (`tests/render/resurrection-body.test.ts`):
    - The evidence table columns from R13.6.
    - The review list puts vampires first, then suggestions that were not applied.
    - The title has the form `Resurrection: N links restored`.
    - The body is capped by `fitBody`.
  - Implement the renderer.
  - Requirements: 13.5, 13.6, 12.1, 12.4

- [ ] 26. Summary comment upsert (`packages/action/src/github/comment.ts`)
  - Tests (`tests/github/comment.test.ts`):
    - Property 11 over a sequence of runs.
    - A marker comment written by another user is ignored and a new one is created.
    - An identical body gives `unchanged`.
    - A `null` body with no existing comment gives `skipped`, and with an existing comment gives `updated` to all-clear.
  - Implement `upsertSummaryComment`.
  - Requirements: 10.5

- [ ] 27. Resurrection publisher (`packages/action/src/github/resurrection.ts`)
  - Tests (`tests/github/resurrection.test.ts`), using `MockAgent`:
    - The call order blob → tree → commit → ref → PR.
    - The commit message has the title and trailer.
    - The parent is `headSha`, and only the given files are in the tree, with their modes.
    - A branch with a commit lacking the trailer gives `branch-not-ours` and makes no write calls.
    - An existing open PR is updated, not duplicated.
    - A 403 on PR creation becomes `PermissionError`.
  - Implement `publishResurrection`.
  - Requirements: 13.3, 13.4, 13.5, 13.9

- [ ] 28. Mode helpers (`packages/action/src/modes/shared.ts`) (C1, C2, C3)
  - Tests (`tests/modes/shared.test.ts`):
    - `loadTrustedConfig` reads from the working tree or via `git cat-file blob <sha>:<path>` from a temp repo, and returns defaults when the file is missing at that commit.
    - The baseline is loaded the same way.
    - `buildPorts` passes the token to the core GitHub port.
    - `runScan` uses `GITHUB_WORKSPACE` as `rootDir`.
  - Implement the helpers.
  - Requirements: 6.5, 11.1, 11.5

- [ ] 29. `pr` mode (`packages/action/src/modes/pr.ts`)
  - Tests (`tests/modes/pr.test.ts`):
    - Base selection for a merge `HEAD` versus a head checkout.
    - `MISSING_COMMIT` gives exit 2 with the `fetch-depth` hint.
    - Only changed lines are scanned.
    - SARIF is written even when there are no findings.
    - Annotations are capped at 10 per level.
    - A fork PR makes no API write and writes the summary.
    - A 403 on the comment gives a warning and the run continues.
    - Property 12: weakening `failOn` in the PR head config does not change the exit code.
    - The `fail-on` input wins over the config.
  - Implement `runPrMode`.
  - Requirements: 10.1–10.7, 11.1, 11.2

- [ ] 30. `patrol` mode (`packages/action/src/modes/patrol.ts`) (C1, C4)
  - Tests (`tests/modes/patrol.test.ts`):
    - A ref other than the default branch gives exit 2.
    - Fixes applied lead to `publishResurrection` with the `patchedFiles` contents and modes, and `resurrection-pr` is set.
    - With no fixes, no branch write happens, an open PR body is updated, and the step summary gets the review list.
    - `branch-not-ours` gives a warning and exit 0.
    - SARIF is written.
    - `fail-on` is ignored.
  - Implement `runPatrolMode`.
  - Requirements: 13.1–13.9

- [ ] 31. Action entry point (`packages/action/src/main.ts`)
  - Tests (`tests/main.test.ts`):
    - `::add-mask::<token>` is the first stdout line.
    - Outputs `sarif-file`, `findings`, `failed` and `resurrection-pr` are set.
    - Exit codes are 0, 1 and 2.
    - An unexpected throw gives `::error::` and exit 2, with the stack only in `::debug::`.
    - No `@actions/*` import exists in `src/` (checked by a grep over the source).
  - Implement `main()` and the top-level `process.exitCode` assignment.
  - Requirements: 9.4, 9.6, 9.7, 9.8

- [ ] 32. Action integration tests (`packages/action/tests/integration/action.test.ts`)
  - Tests: run `main()` end to end against temp repos (merge-commit checkout, hostile file and branch names) with `MockAgent` and core mock ports, for `pr` same-repo, `pr` fork, and `patrol`. Assert no `pwned` file, no unexpected network call, and that the `GITHUB_OUTPUT` contents parse.
  - Requirements: 8.6, 11.3, 15.1, 15.2

- [ ] 33. Build and commit `dist/` (`packages/action/scripts/build.mjs`, `packages/action/dist/`, `packages/action/action.yml`, `.gitignore`, `.gitattributes`, `.github/workflows/ci.yml`)
  - Needs approval: `esbuild` as a dev dependency. If it is refused, use the `pnpm deploy` fallback from design.md and set `runs.main` to match.
  - Check GitHub's documentation for the newest supported `runs.using` Node version, and set `action.yml` and the build target to it.
  - Tests first: add the `action-dist` CI job: build, `git diff --exit-code -- packages/action/dist`, then the clean-directory smoke run expecting exit 2 and `::error::`.
  - Implement `build.mjs`, including `THIRD_PARTY_LICENSES.txt`. Add `!packages/action/dist/` to `.gitignore` and `packages/action/dist/** linguist-generated=true` to `.gitattributes`. Commit the built `dist/`.
  - Requirements: 9.1, 9.2, 9.3

- [ ] 34. Documentation (`packages/cli/README.md`, `packages/action/README.md`)
  - The CLI README covers commands, flags, exit codes, config keys and defaults, the baseline workflow and `--changed-since`.
  - The Action README covers:
    - The `uses: <owner>/<repo>/packages/action@v1` reference, inputs and outputs.
    - Permissions per mode: `pr` needs `pull-requests: write` and `security-events: write`; `patrol` needs `contents: write` and `pull-requests: write`.
    - Fork behaviour, and that base-commit config is defence in depth (CODEOWNERS, approval for fork runs).
    - The `GITHUB_TOKEN` no-checks limitation, the fine-grained PAT alternative, and the `NECROMANCER_TOKEN` secret for the demo.
    - The "Allow GitHub Actions to create and approve pull requests" setting.
    - Example `pull_request` and `schedule`/`workflow_dispatch` workflows that use `env:` instead of `${{ }}` inside `run:`, set `fetch-depth` (2 for `pr`, 0 for `patrol`), and include `github/codeql-action/upload-sarif`.
  - Test: `packages/action/tests/readme.test.ts` asserts that no example `run:` block contains `${{` and that no example workflow triggers on `pull_request_target`.
  - Requirements: 14.1, 14.2, 14.3, 14.4
