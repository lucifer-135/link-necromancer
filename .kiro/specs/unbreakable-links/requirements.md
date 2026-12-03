# Requirements: Unbreakable Links

## Introduction

Hypertext was first designed in the 1960s, in Project Xanadu, with links that never break. The web kept the links and dropped that promise. This spec brings the promise back for repositories with five additions: a committed lockfile for external links, a label for links whose target people run, a record of missing archive history, a public census of link health, and the data for a "then and now" web screen. Link Necromancer has no affiliation with Project Xanadu, and no surface may claim one.

## Glossary

- **Lock_File**: `links.lock` at the repository root.
- **Lock_Entry**: the record for one canonical URL in the Lock_File.
- **Fingerprint**: a MinHash sketch of the 5-word shingles of a page's main text, as extracted by core's Readability step.
- **Statically_Skipped**: a URL core records as `unknown/skipped` without network access (non-http(s) scheme, reserved name, blocked IP literal, `ignoreUrls` match).
- **Selection**: the files chosen by `necro lock` from its `paths` arguments or, when none are given, from the config `include`/`exclude` globs.
- **Code_Running_Occurrence**: an occurrence whose target is executed or installed (kinds in R7.1).
- **Code_Running_Finding**: a finding with at least one Code_Running_Occurrence.
- **Dead**: verdict `vampire`, `ghost` or `zombie`.
- **History_Check**: a Wayback CDX query for captures of a URL at any time and with any status.
- **Census**: the script in `tools/census`.
- **Base_Commit**: the commit the Action's `pr` mode treats as trusted, as defined in the cli-and-action spec.

## Requirement 1: Record links in `links.lock`

**User story:** As a maintainer, I want a committed record of every external link I cite, so that later scans can tell when a page changed even if it was never archived.

1. WHEN `necro lock [paths]` runs, THE CLI SHALL write the Lock_File with one Lock_Entry per canonical URL found in the Selection that is not Statically_Skipped.
2. THE Lock_Entry SHALL hold `linkedAt` (earliest blame date of its occurrences), `finalUrl`, `title`, `fingerprint`, `recordedAt` (UTC date the fingerprint was taken) and `snapshot` (the Wayback capture with status 200 closest to `linkedAt`, or the newest when `linkedAt` is unknown). Each field SHALL be `null` when its value is not available.
3. THE CLI SHALL NOT store page text in the Lock_File. The only page-derived strings stored SHALL be `finalUrl` and `title` (at most 300 characters).
4. IF a page's final status is not 200, its content type is not `text/html` or `text/plain`, or its verdict is not `alive` or `wanderer`, THEN THE CLI SHALL set `finalUrl`, `title`, `fingerprint` and `recordedAt` to `null`. The verdict SHALL come from a check that uses the link's `linkedAt` and, unless `--no-archive` is given and when `linkedAt` is known, the archive séance. Without archive access, a date or a séance result (an archive failure never blocks recording), the other checks SHALL decide, and an unverified re-registration SHALL NOT be recorded.
5. WHEN a Lock_Entry already exists, THE CLI SHALL keep every non-null field unchanged and SHALL fill a `null` field only when a value is now available.
6. WHEN `necro lock` runs with no `paths`, THE CLI SHALL remove Lock_Entries whose URL no longer occurs in the Selection. WHEN `paths` are given, THE CLI SHALL only add and fill entries.
7. WHERE `--no-archive` is given, THE CLI SHALL make no Wayback request and SHALL leave `snapshot` as it is (or `null` for new entries).
8. THE CLI SHALL make every page and Wayback request through core's `guardedFetch` and `Scheduler`, so the SSRF guard and the politeness targets in `tech.md` apply.
9. WHEN a page answers 200 but is not recorded under R1.4, THE CLI SHALL name the URL, its verdict and its reason code on stderr. For `zombie/content-drift` it SHALL add that `necro lock --update <url>` records the page as it is now after a person has looked at it.

## Requirement 2: Deterministic lock format

**User story:** As a maintainer, I want lock diffs to show only real changes, so that reviews stay short and merge conflicts are rare.

1. THE Lock_File SHALL be JSON with object keys sorted by UTF-16 code unit at every level, 2-space indentation, LF line endings, one trailing newline, ISO 8601 UTC dates, and integers as the only numbers.
2. WHEN `necro lock` runs twice with no change to the Selection or the pages, THE second run SHALL leave the Lock_File byte-identical.
3. THE serialized bytes SHALL depend only on the entry values, not on the order in which URLs were discovered or fetched.
4. THE Lock_File SHALL carry `"lockfileVersion": 1`.

## Requirement 3: The lock as the drift reference

**User story:** As a maintainer, I want drift measured against what I recorded, so that pages the Wayback Machine never captured are still covered.

1. WHEN a scan reaches a final 200 response for a URL whose Lock_Entry has a non-null `fingerprint`, THE scan SHALL compute drift as 1 minus the estimated Jaccard similarity between the live page's Fingerprint and the locked Fingerprint, and SHALL NOT query Wayback to measure drift for that URL.
2. IF that drift is at or above `seance.driftThreshold`, THEN THE scan SHALL add a `zombie/content-drift` candidate with confidence `0.5 + 0.5 × drift` and evidence naming the source `links.lock`, `recordedAt`, the drift, and both titles.
3. WHEN a URL has no Lock_Entry or its `fingerprint` is `null`, THE scan SHALL use the existing Wayback séance unchanged.
4. THE re-registration resolution in core SHALL treat drift from the lock the same as séance drift (drift ≥ 0.8 verifies `domain-reregistered`).
5. Lock-based drift checks SHALL NOT count against `seance.maxLinks`.
6. Every report format SHALL state the drift source as `links.lock (recorded <date>)` or `Wayback snapshot <date>`.

## Requirement 4: Check and accept changes

**User story:** As a maintainer, I want CI to catch links missing from the lock and to accept a page change on purpose.

1. WHEN `necro lock --check [paths]` runs, THE CLI SHALL exit 1 if any URL in the Selection that is not Statically_Skipped has no Lock_Entry, if (with no `paths`) any Lock_Entry is unused, or if the file differs from its canonical serialization. It SHALL list each problem, and exit 0 otherwise.
2. `--check` SHALL make no network request and write no file.
3. IF `links.lock` does not exist, THEN `--check` SHALL exit 1 and report every URL as missing.
4. WHEN `necro lock --update` runs without a URL, THE CLI SHALL re-observe every entry in the Selection under the rule of R1.4 and replace all its fields, setting `recordedAt` to the current UTC date.
5. WHEN `necro lock --update <url>` runs, THE CLI SHALL re-observe only the entry whose key equals the canonical form of `<url>`. IF no such entry exists and the URL does not occur in the Selection, THEN THE CLI SHALL exit 2. Naming the URL accepts the page as it is now: a page whose only problem is `zombie/content-drift` SHALL be recorded. A `vampire` verdict, `soft-404` and `redirect-to-root` SHALL still be refused.
6. IF a re-observation under `--update` gives a non-200 or `unknown` result, or a page that is not recorded under R1.4 and R4.5, THEN THE CLI SHALL keep that entry's previous values, name the URL (with its verdict and reason code when the page answered 200) on stderr, and exit 1.

## Requirement 5: Pull requests cannot hide drift

**User story:** As a reviewer, I want drift judged against the base branch's lock, so that a pull request cannot accept its own drift silently.

1. WHEN the Action runs in `pr` mode, THE Action SHALL read `links.lock` from the Base_Commit as the drift reference and SHALL ignore the head lock for drift.
2. WHEN the head lock changes or removes an entry that exists in the base lock, THE Action SHALL list those URLs under "Lock entries changed in this pull request" in the summary comment.
3. WHERE the input `lock-check` is `true`, THE Action SHALL run the check of R4.1 against the head lock and head files and SHALL exit 1 on any problem.
4. IF the Base_Commit has no `links.lock`, THEN THE Action SHALL use the Wayback séance.

## Requirement 6: The lock is untrusted input

**User story:** As a maintainer, I want a hostile or corrupted lock to fail safely.

1. THE lock reader SHALL reject a file larger than 16 MiB before parsing it.
2. THE lock reader SHALL reject a file with more than 10 000 entries; a key that is longer than 2048 characters, is not http(s), contains credentials, or differs from its own canonical form; any unknown field; or a `lockfileVersion` other than 1.
3. THE lock reader SHALL check every field's type and range: dates valid and within [1990-01-01, now + 1 day]; `title` at most 300 characters with no control or bidi characters; `finalUrl` http(s) and at most 2048 characters; `fingerprint` exactly as specified in the design; `snapshot.timestamp` 14 digits forming a valid date; `snapshot.url` equal to `https://web.archive.org/web/<timestamp>/` followed by the entry key.
4. THE lock reader SHALL store entries in a `Map`, so keys such as `__proto__` are plain data.
5. IF validation fails, THEN every surface SHALL stop before any network request and exit 2, naming the JSON path and the rule.
6. THE scan SHALL never fetch a URL only because it appears in the Lock_File.
7. Every surface SHALL treat `title` and `finalUrl` from the lock as untrusted text in all output.

## Requirement 7: Detect links that run code

**User story:** As a maintainer, I want to know which links people execute or install, because a hijacked one runs code on their machines.

1. THE extractor SHALL mark an occurrence with one execution kind: `pipe-to-shell` (download piped or substituted into a shell or interpreter), `git-clone` (`git clone`, `git submodule add`), `package-install` (npm, pnpm, yarn, bun, pip, pipx, uv, cargo `--git`, go install/get, from a URL or GitHub source), `script-src` (HTML `<script src>`), or `workflow-uses` (`uses:` in `.github/workflows/*.yml` or `*.yaml`).
2. THE extractor SHALL search fenced code blocks whose info string is a shell language or empty, inline code spans, HTML in HTML files and Markdown, and workflow files.
3. THE extractor SHALL join shell line continuations (`\`, `` ` ``, `^`) before matching, and SHALL report byte ranges in the original file.
4. WHEN a `uses:` value is `owner/repo[/path]@ref`, THE extractor SHALL record the URL `https://github.com/<owner>/<repo>`. It SHALL ignore values starting with `./` or `docker://`.
5. THE detector SHALL be lexical only. It SHALL NOT execute, evaluate or expand any code.
6. URLs in code that match none of the patterns SHALL stay unextracted, as today.

## Requirement 8: GitHub owner names that can be taken

**User story:** As a maintainer, I want to know when a GitHub owner in my links no longer exists, because someone else may be able to register the name.

1. WHEN a URL on `github.com`, `www.github.com` or `raw.githubusercontent.com` returns 404, or its redirect chain ends under a different owner, THE classifier SHALL look up the original owner's status at most once per owner per scan.
2. IF the owner does not exist, THEN THE classifier SHALL add a `vampire/namespace-available` candidate with confidence 0.6 and `unverified: true`.
3. IF the lookup fails, is rate limited or times out, THEN THE classifier SHALL add no `namespace-available` candidate.
4. GitHub route names (such as `features`, `orgs`, `settings`) and strings that are not valid owner names SHALL never be treated as owners.
5. Reports SHALL say that the name may be open to registration, that GitHub blocks reuse of some names, and that this was not verified.
6. No surface SHALL try to register, claim or reserve any name, and owner lookups SHALL be read-only GET requests.

## Requirement 9: Report code-running links first and never auto-fix them

**User story:** As a reviewer, I want links that run code at the top, with a clear label, and no automatic rewrite.

1. Every report (JSON, SARIF, Markdown, patch, CLI pretty, Action summary comment and Resurrection PR body, MCP `scan_path`) SHALL list Code_Running_Findings before all others, then order by verdict precedence.
2. Each Code_Running_Finding SHALL carry the text label `Runs code` with its execution kinds, in words and not only as colour or icon.
3. Every fix candidate for a Code_Running_Finding SHALL have `autoApply: false`. The patcher SHALL never modify a Code_Running_Occurrence, and the patch format SHALL omit it.
4. Patrol mode SHALL list Code_Running_Findings first in the review list, with their suggested replacements.

## Requirement 10: Missing history

**User story:** As a reader or an AI agent, I want to know when no archive has ever seen a dead link, without being told the link is fake.

1. WHEN a finding is Dead, THE scan and `checkUrls` SHALL run one History_Check for its canonical URL, at most `seance.maxLinks` per call, Code_Running_Findings first, and none when `seance.enabled` is `false`.
2. IF the History_Check succeeds and returns no capture, THEN THE evidence SHALL record `never-captured` and every surface SHALL show the sentence: No record that this page ever existed.
3. IF the History_Check fails, is rate limited, times out or is aborted, THEN THE evidence SHALL NOT record `never-captured`.
4. No surface SHALL describe a link as AI-invented, fabricated, hallucinated or fake.
5. THE MCP `check_link` tool SHALL return the `never-captured` result and the sentence, and the `verify-sources` skill SHALL tell agents not to write such a link and to pass the sentence to the user.

## Requirement 11: Census run

**User story:** As the project, I want measured totals of link health in popular repositories, gathered politely and safely.

1. THE Census SHALL read `tools/census/repos.json` (selection method, selection date, repository slugs) and SHALL reject a slug that does not match the owner and repository name rules.
2. THE Census SHALL clone each repository over HTTPS with no token or credential helper, shallow, without submodules, tags or LFS content, and SHALL build the clone URL from the validated slug.
3. THE Census SHALL never run anything from a cloned repository: no install, script, hook, build or repository config, including its `necromancer.config.json`.
4. THE Census SHALL check at most 100 unique canonical URLs per repository, chosen by ascending SHA-256 of `<slug>\n<canonicalUrl>`.
5. THE Census SHALL process a few repositories at a time (3 by default, at most 8), all sharing one `Scheduler`, so the global and per-host limits and the politeness targets in `tech.md` hold across the whole run.
6. WHEN interrupted and restarted, THE Census SHALL skip repositories whose results are already stored for the same input digest and engine version.
   The engine version is the core version plus the last commit that changed `packages/core` when git can name it (marked dirty when `packages/core` has uncommitted changes), so results from before a core fix are never mixed with later ones.
7. THE Census SHALL delete each clone after scanning it, skip files over 1 MiB, and read at most 2000 files per repository.
8. IF a clone or scan fails, THEN THE Census SHALL record the repository as failed and continue.

## Requirement 12: Census output

**User story:** As a reader, I want honest totals that do not hand attackers a target list.

1. THE published file SHALL hold totals only, with no repository name, URL, domain or path.
2. THE Census SHALL keep per-repository results in `tools/census/.census/`, which is git-ignored.
3. THE published file SHALL state the census date, the sample size, how and when the sample was chosen, repositories scanned and failed, the per-repository cap and sampling rule, the engine version, and the limits of the method.
4. THE published file SHALL report `unknown` as its own total and SHALL count only Dead verdicts as dead.
5. THE Census SHALL write a Markdown snippet with the same numbers for the README and the video.

## Requirement 13: Data for the "then and now" screen

**User story:** As the web app session, I need core and the lock to supply everything the side-by-side screen shows.

1. THE core SHALL expose, per finding, the fields listed in the design section "Then-and-now data", as plain text and structured values only.
2. THE core SHALL never return fetched HTML for this screen.
