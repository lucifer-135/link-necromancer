# Requirements Document: CLI and GitHub Action

## Introduction

This spec covers two surfaces that wrap `packages/core`:

- `packages/cli`: the `necro` binary with the `scan`, `fix`, `check` and `baseline` commands.
- `packages/action`: a JavaScript GitHub Action with a `pr` mode (checks changed lines of a pull request) and a `patrol` mode (scheduled full scan that opens one Resurrection pull request).

Neither surface classifies links. Verdicts, confidence, fixes, patching, SARIF/JSON/Markdown/patch output and `shouldFail()` come from `packages/core` (see `.kiro/specs/core-engine/design.md`). The Action runs on untrusted pull requests, so this spec also sets rules for forks, hostile file and branch names, Markdown injection and code execution.

## Glossary

- **CLI**: the `necro` binary in `packages/cli`.
- **Action**: the GitHub Action in `packages/action`.
- **Scan_Root**: the directory that `Occurrence.file` paths are relative to. For the CLI it is the current working directory; for the Action it is `GITHUB_WORKSPACE`.
- **Candidate_Files**: files under Scan_Root that pass the include and exclude globs.
- **Visible_Findings**: findings left after baseline filtering.
- **Fingerprint**: SHA-256 of an occurrence's POSIX file path, the finding's canonical URL and its reason code.
- **Baseline_File**: `.necromancer/baseline.json`.
- **Line_Filter**: the `Set<string>` of `"file:line"` keys passed to core `scan()`.
- **Base_Commit**: in `pr` mode, the commit the pull request is compared against.
- **Identity**: the GitHub login that owns the `token` input.
- **Summary_Comment**: the single pull request comment the Action keeps up to date in `pr` mode.
- **Resurrection_Branch**: the branch `necromancer/resurrection`.
- **Resurrection_PR**: the single open pull request from Resurrection_Branch to the default branch.
- **Untrusted_Text**: any string that comes from scanned files, fetched pages, file paths, branch names, the event payload or error messages derived from them.
- **Sanitizer**: the Action module that turns Untrusted_Text into inert GitHub Markdown.

---

## Requirements

### Requirement 1: `necro scan`

**User Story:** As a maintainer, I want to scan my docs from the terminal or CI, so that I see every link problem with its evidence and CI fails only on confident, serious findings.

#### Acceptance Criteria

1. WHEN `necro scan [paths...]` runs, THE CLI SHALL use the current working directory as Scan_Root and scan the given paths, defaulting to `.`.
2. WHEN a path argument is a directory, THE CLI SHALL collect Candidate_Files from it: from `git ls-files --cached --others --exclude-standard` when Scan_Root is inside a git work tree, otherwise from a recursive directory walk.
3. THE CLI SHALL match `include` and `exclude` globs against POSIX paths relative to Scan_Root; WHEN a path argument names a file directly, THE CLI SHALL scan it even if it matches no `include` glob, unless it matches an `exclude` glob.
4. IF a path argument does not exist or resolves outside Scan_Root, THEN THE CLI SHALL exit with code 2 and name the path on stderr.
5. THE CLI SHALL skip symbolic links and any file whose real path lies outside Scan_Root.
6. THE CLI SHALL accept `--format pretty|json|sarif|markdown`; THE CLI SHALL produce `json`, `sarif` and `markdown` with core `formatReport()` and `pretty` with its own formatter (Requirement 7). The default is `pretty`; the config `format` key does not apply to the CLI.
7. WHEN `--output <file>` is given, THE CLI SHALL write the report to that file (replacing it atomically, without colour) instead of stdout.
8. WHEN `--no-seance` is given, THE CLI SHALL call core with `seance.enabled = false`.
9. WHEN `--fail-on vampire|ghost|zombie|none` is given, THE CLI SHALL use it as `failOn`, overriding the config; IF the value is anything else, THEN THE CLI SHALL exit with code 2.
10. THE CLI SHALL exit with code 1 WHEN core `shouldFail(Visible_Findings, config)` returns true, code 0 WHEN it returns false, and code 2 on any argument, config, git, file system or `NecroError` failure. THE CLI SHALL NOT apply a confidence threshold of its own.
11. THE CLI SHALL pass core a `DiskCache` rooted at the user cache folder named `link-necromancer` (`%LOCALAPPDATA%` on Windows, `~/Library/Caches` on macOS, `$XDG_CACHE_HOME` or `~/.cache` elsewhere) and SHALL NOT read or write `<Scan_Root>/.necromancer/cache/`. IF that folder would lie inside Scan_Root, or cannot be created, THEN THE CLI SHALL pass an `InMemoryCache` and say so once on stderr.
12. WHERE the `GITHUB_TOKEN` environment variable is set, THE CLI SHALL pass it to the core GitHub port and SHALL NOT print it.

### Requirement 2: `--changed-since`

**User Story:** As a contributor, I want to check only the links I touched, so that local runs and CI stay fast.

#### Acceptance Criteria

1. WHEN `--changed-since <git-ref>` is given, THE CLI SHALL build a Line_Filter of every line added or modified between that ref and the working tree (staged and unstaged), plus every line of untracked files that are not ignored, and pass it to core `scan()`.
2. THE CLI SHALL key Line_Filter entries by line numbers in the current file, use the new path for renamed files, and add nothing for deleted lines.
3. THE CLI SHALL resolve the ref once with `git rev-parse --verify --end-of-options <ref>^{commit}` and use only the resulting SHA afterwards; IF the ref starts with `-`, does not resolve, or Scan_Root is not inside a git work tree, THEN THE CLI SHALL exit with code 2.

### Requirement 3: `necro fix`

**User Story:** As a maintainer, I want confident fixes applied for me and the rest previewed as a diff, so that I can restore links without hand-editing.

#### Acceptance Criteria

1. WHEN `necro fix [paths...]` runs, THE CLI SHALL scan as in Requirement 1, get fix candidates from core for each Visible_Finding whose verdict is `vampire`, `ghost`, `zombie` or `wanderer`, and call core `applyFixes()`.
2. WHEN `--min-confidence <n>` is given, THE CLI SHALL use it as `fix.minConfidence`; IF `n` is not a number in [0, 1], THEN THE CLI SHALL exit with code 2; WHEN `n` is below 0.9, THE CLI SHALL print a warning to stderr.
3. WHEN `--dry-run` is given, THE CLI SHALL write no file and SHALL print the unified diff from core `formatReport(..., 'patch', ...)` to stdout, printing nothing when no fix applies.
4. WHEN `--dry-run` is not given, THE CLI SHALL print the patched files and the skipped-fix count from `PatchSummary`.
5. THE CLI SHALL exit with code 0 when `fix` completes and code 2 on any error, including `NecroError` `PATCH_CONFLICT`.

### Requirement 4: `necro check`

**User Story:** As a maintainer or agent, I want the full evidence for one URL, so that I can understand a verdict before acting.

#### Acceptance Criteria

1. WHEN `necro check <url> [--linked-at <date>]` runs, THE CLI SHALL check the URL with core `checkUrls()` (passing `linkedAt` when given), get fix candidates from core when the verdict is neither `alive` nor `unknown`, and print the verdict, reason code, confidence, `unverified` flag, every `Evidence` field present, the séance snapshot URL, drift and word diff, and the fix candidates.
2. IF `--linked-at` is not a valid ISO 8601 date, THEN THE CLI SHALL exit with code 2.
3. THE CLI SHALL set the exit code from core `shouldFail([finding], config)` as in Requirement 1.10.

### Requirement 5: Baseline

**User Story:** As a maintainer adopting the tool on an old repo, I want to accept today's findings, so that CI fails only on new problems.

#### Acceptance Criteria

1. WHEN `necro baseline [paths...]` runs, THE CLI SHALL scan as in Requirement 1 (without baseline filtering) and write Baseline_File containing the Fingerprint of every occurrence of every finding whose verdict is `vampire`, `ghost`, `zombie` or `wanderer`.
2. THE CLI SHALL write Baseline_File as `{"version":1,"fingerprints":[...]}` with fingerprints lowercase hex, unique and sorted, LF line endings and a trailing newline, so that the same findings give byte-identical files on every OS.
3. WHILE Baseline_File exists and `--no-baseline` is not given, THE CLI SHALL hide, in `scan` and `fix`, each occurrence whose Fingerprint is listed, and hide a finding when all its occurrences are hidden.
4. WHEN occurrences are hidden, THE CLI SHALL report the hidden count on stderr and in the pretty footer; machine formats SHALL contain only Visible_Findings.
5. IF Baseline_File is not valid JSON of the shape in 5.2, THEN THE CLI SHALL exit with code 2.

### Requirement 6: Configuration file

**User Story:** As a maintainer, I want one optional JSON config, so that the CLI and the Action behave the same way.

#### Acceptance Criteria

1. THE CLI SHALL read `necromancer.config.json` from Scan_Root when it exists; every key is optional and missing keys take the core defaults, with `include` defaulting to `["**/*.{md,mdx,html,htm}", "**/package.json"]` and `exclude` to `["**/node_modules/**", "**/.git/**", ".necromancer/**"]`.
2. THE CLI and THE Action SHALL parse the config only with `JSON.parse` and SHALL NOT load configuration from JavaScript or TypeScript files.
3. IF the config is not valid JSON or a key has an invalid type or value, THEN THE CLI SHALL exit with code 2 and name the key; THE CLI SHALL ignore `$schema` and SHALL warn about other unknown keys.
4. THE CLI SHALL apply command-line flags over config values over defaults.
5. THE Action SHALL apply the same parsing, defaults and validation as 6.1–6.3 to the file named by its `config` input.

### Requirement 7: Pretty output and terminal safety

**User Story:** As a terminal user, I want readable output that scanned content cannot tamper with, so that I can trust what I see.

#### Acceptance Criteria

1. THE CLI pretty formatter SHALL group findings by verdict with `vampire` first and show, for each occurrence, `file:line:col`, the URL, verdict, reason code, confidence, an `[unverified]` marker when set, and the best fix candidate when present.
2. THE CLI SHALL hide `alive` findings in pretty output and show `unknown` findings in a separate "could not decide" group that is never described as dead.
3. THE CLI SHALL remove C0 controls (except line feed in multi-line evidence), DEL, C1 controls and Unicode bidirectional controls from Untrusted_Text before writing it to a terminal or to stderr.
4. THE CLI SHALL use colour only WHEN stdout is a TTY and `NO_COLOR` is unset, and SHALL write reports to stdout and diagnostics to stderr.

### Requirement 8: Process and file-system safety (CLI and Action)

**User Story:** As a user running the tool on code I did not write, I want it never to execute that code or be steered by hostile names, so that scanning is safe.

#### Acceptance Criteria

1. THE CLI and THE Action SHALL start git only with `execFile` and an argument array with `shell: false`, and SHALL NOT start any other program.
2. THE CLI and THE Action SHALL place every path or ref derived from input after `--` or `--end-of-options`, and SHALL read path lists from git with `-z`.
3. THE CLI and THE Action SHALL run `git diff` and `git blame` with `--no-ext-diff` (diff) and `--no-textconv`, with `GIT_TERMINAL_PROMPT=0`, and with `GIT_EXTERNAL_DIFF` and `GIT_PAGER` removed from the child environment.
4. THE CLI and THE Action SHALL NOT install dependencies, run package scripts, or import any file from the scanned repository.
5. WHEN git blame attributes a line to a boundary commit (shallow history) or to uncommitted changes, THE blame provider SHALL return `null` for that line.
6. THE CLI and THE Action SHALL handle file names containing spaces, quotes, `$`, backticks, `;`, `|`, a leading `-`, non-ASCII characters and (on POSIX) newlines without error and without executing anything.

### Requirement 9: Action packaging and runner protocol

**User Story:** As a repository owner, I want to add the Action with one `uses:` line, so that it runs without a build or install step.

#### Acceptance Criteria

1. THE Action SHALL provide `packages/action/action.yml` so that `uses: <owner>/<repo>/packages/action@<ref>` works, with `runs.using` set to the newest Node runtime GitHub Actions supports at build time and `runs.main` pointing at committed compiled output under `packages/action/dist/`.
2. THE committed `dist/` output SHALL run on a clean runner with no `node_modules` present.
3. WHEN `packages/action/src` or a dependency changes, THE CI SHALL fail if a fresh build differs from the committed `dist/`.
4. THE Action SHALL read inputs from `INPUT_*` environment variables and SHALL NOT depend on `@actions/core` or any other Actions toolkit package.
5. THE Action SHALL accept inputs `mode` (required: `pr` or `patrol`), `token` (default `${{ github.token }}`), `config` (default `necromancer.config.json`), `fail-on` (`vampire|ghost|zombie|none`) and `sarif-file` (default `necromancer.sarif`); IF an input is invalid, or `config` or `sarif-file` resolves outside `GITHUB_WORKSPACE`, THEN THE Action SHALL exit with code 2.
6. THE Action SHALL set outputs `sarif-file`, `findings` (Visible_Findings count), `failed` (`true` or `false`) and `resurrection-pr` (URL or empty) by appending to `GITHUB_OUTPUT` with a random per-value delimiter, and SHALL refuse a value that contains its delimiter.
7. THE Action SHALL write log and annotation commands to stdout with workflow-command escaping, SHALL mask the token with `::add-mask::` before any other output, and SHALL write log lines that contain Untrusted_Text inside a `::stop-commands::` block.
8. THE Action SHALL exit with code 0 (pass), 1 (`pr` mode failure threshold met) or 2 (tool, config, permission or git error, reported with `::error::`).

### Requirement 10: `pr` mode

**User Story:** As a reviewer, I want each pull request checked for the links it adds or changes, so that new rot never lands.

#### Acceptance Criteria

1. IF `mode` is `pr` and `GITHUB_EVENT_NAME` is not `pull_request`, THEN THE Action SHALL exit with code 2.
2. WHEN `mode` is `pr`, THE Action SHALL pick Base_Commit as `HEAD^1` when `HEAD` is a two-parent merge commit (the default `pull_request` checkout), otherwise as `git merge-base <pull_request.base.sha> HEAD`, and SHALL build Line_Filter from `git diff Base_Commit HEAD`; IF the needed commits are missing from the clone, THEN THE Action SHALL exit with code 2 with a message recommending a deeper `fetch-depth`.
3. THE Action SHALL call core `scan()` on Candidate_Files that appear in the diff, with the Line_Filter.
4. THE Action SHALL always write SARIF 2.1.0 from core `formatReport()` to `sarif-file`, including when there are no findings, for upload with `github/codeql-action/upload-sarif`.
5. THE Action SHALL keep exactly one Summary_Comment per pull request: it SHALL find an existing comment that starts with the hidden marker and is authored by Identity and update it, or create one. WHEN there are no Visible_Findings and no Summary_Comment exists, THE Action SHALL NOT create one; WHEN one exists, THE Action SHALL update it to an all-clear message.
6. THE Action SHALL emit `::error` annotations for `vampire` findings and `::warning` annotations for `ghost` and `zombie` findings with file and line, at most 10 per level, and SHALL state any remainder in the Summary_Comment.
7. THE Action SHALL exit with code 1 WHEN core `shouldFail(Visible_Findings, config)` returns true, where `failOn` comes from the `fail-on` input, then the config read from Base_Commit, then the core default.
8. BEFORE writing the SARIF, the annotations and the Summary_Comment, THE Action SHALL search for fixes with core `resurrect()` for Visible_Findings with verdict `vampire`, `ghost`, `zombie` or `wanderer` and empty `fixes`: at most 25 findings, code-running and `vampire` findings first, in parallel through the shared scheduler, with a total limit of 90 seconds. THE Summary_Comment SHALL show `none found` only for a finding whose search finished without a candidate and `not searched` for every other finding without fixes. A slow or failing search SHALL NOT fail the run.

### Requirement 11: Untrusted pull requests

**User Story:** As a repository owner, I want fork pull requests handled safely, so that a contributor cannot weaken checks, leak secrets or run code.

#### Acceptance Criteria

1. THE Action SHALL read, in `pr` mode, the config file and Baseline_File from Base_Commit with `git cat-file blob <sha>:<path>`, not from the working tree; a pull request that edits them SHALL NOT change the exit code of its own run.
2. WHEN the pull request head repository differs from the base repository, or a write API call returns 401 or 403, THE Action SHALL write the summary to `GITHUB_STEP_SUMMARY`, log a `::warning::` naming the missing permission, and continue; THE exit code SHALL then depend only on findings.
3. THE Action SHALL treat branch names, file paths, titles and every other event-payload string as Untrusted_Text: never passed to a shell or used as a git option, rendered only through the Sanitizer.
4. THE Action SHALL validate event-payload fields before use: SHAs as 40 or 64 lowercase hex characters, the pull request number as a positive integer.
5. THE Action SHALL read only regular, non-symlink files inside `GITHUB_WORKSPACE` and SHALL make outbound requests only to `GITHUB_API_URL` and through core's SSRF-guarded ports.

### Requirement 12: Markdown and log injection

**User Story:** As a reviewer, I want comments and pull request bodies that scanned content cannot spoof, so that the evidence I read is real and harmless.

#### Acceptance Criteria

1. THE Action SHALL pass all Untrusted_Text through the Sanitizer before inserting it into the Summary_Comment, the Resurrection_PR body or `GITHUB_STEP_SUMMARY`.
2. THE Sanitizer SHALL render each value as an inline code span, so that it produces no link, autolink, image, HTML, user mention, team mention or issue reference.
3. THE Sanitizer SHALL replace line breaks with spaces, escape `|`, remove C0, C1 and bidirectional control characters, and truncate each value to 200 characters with an ellipsis.
4. THE Action SHALL cap each comment and pull request body at 65 000 characters, replacing overflow rows with one line giving the number omitted and a link to the workflow run.
5. THE Sanitizer SHALL make it impossible for Untrusted_Text to produce the hidden marker comment or to close the table it sits in.

### Requirement 13: `patrol` mode

**User Story:** As a maintainer, I want a scheduled job that fixes what it safely can and lists the rest, so that link rot is repaired without my effort.

#### Acceptance Criteria

1. IF `mode` is `patrol` and `GITHUB_EVENT_NAME` is not `schedule` or `workflow_dispatch`, or `GITHUB_REF` is not the default branch, THEN THE Action SHALL exit with code 2.
2. WHEN `mode` is `patrol`, THE Action SHALL scan all Candidate_Files, filter by the Baseline_File in the working tree, get fix candidates from core as in Requirement 3.1, running the searches in parallel through the shared scheduler, and call core `applyFixes(..., dryRun = false)` with the configured `fix` settings.
3. WHEN at least one fix is applied, THE Action SHALL create one commit whose parent is `HEAD`, containing only the files in `PatchSummary.patchedFiles` with their existing file modes, through the GitHub Git Data API, with message `Resurrection: N links restored` and the trailer `Link-Necromancer: patrol`, and SHALL point Resurrection_Branch at it.
4. IF Resurrection_Branch exists and holds any commit ahead of the default branch without the `Link-Necromancer: patrol` trailer, THEN THE Action SHALL NOT update the branch and SHALL log a `::warning::`.
5. THE Action SHALL open or update exactly one Resurrection_PR titled `Resurrection: N links restored`, where N is the number of occurrences patched.
6. THE Resurrection_PR body SHALL contain an evidence table with columns verdict, `file:line`, old URL, new URL, source and confidence, followed by a separate review list with `vampire` findings first and then fix suggestions that were not auto-applied.
7. WHEN no fix is applied, THE Action SHALL leave Resurrection_Branch unchanged, update the body of an open Resurrection_PR if one exists, and write the review list to `GITHUB_STEP_SUMMARY`.
8. THE Action SHALL write SARIF to `sarif-file` in `patrol` mode and SHALL exit with code 0 unless a tool error occurs (code 2); `fail-on` SHALL NOT apply.
9. IF creating or updating the pull request returns 403, THEN THE Action SHALL exit with code 2 and name the needed permissions and the repository setting "Allow GitHub Actions to create and approve pull requests".

### Requirement 14: Documentation

**User Story:** As a repository owner, I want clear setup instructions, so that I grant only the permissions needed and avoid unsafe workflow patterns.

#### Acceptance Criteria

1. THE Action README SHALL document the permissions `contents: write`, `pull-requests: write` and `security-events: write`, and which mode needs each.
2. THE Action README SHALL explain that a pull request opened with `GITHUB_TOKEN` starts no workflows and so shows no checks, and describe the alternative: a fine-grained personal access token with contents and pull requests write on that one repository, stored as a secret, plus the repository setting "Allow GitHub Actions to create and approve pull requests"; THE demo SHALL use a secret named `NECROMANCER_TOKEN` that the user creates.
3. THE Action README example workflows SHALL use the `pull_request` event (not `pull_request_target`), pass event values through `env:` rather than `${{ }}` inside `run:`, state the `fetch-depth` each mode needs, and include the `upload-sarif` step.
4. THE CLI README SHALL document every command, flag, exit code and config key.

### Requirement 15: Offline testing

**User Story:** As a contributor, I want every surface test to run offline and deterministically, so that CI is reliable.

#### Acceptance Criteria

1. THE CLI and Action tests SHALL run with core mock ports and `undici` `MockAgent` for the GitHub API, and SHALL fail on any unexpected network call.
2. THE git-related tests SHALL create temporary repositories containing the hostile names of Requirement 8.6 and branch names such as `$(touch pwned)`, and SHALL assert that no sentinel file is created.
3. THE tests SHALL include the property-based tests listed in the design's Correctness Properties, using `fast-check`.
