# Requirements: Release

## Introduction

This spec covers what a visitor to the repository sees: the root README, `docs/AI_USAGE.md`, Link Necromancer checking its own repository, a check that the two documents name only real paths, and a fresh-clone test. It adds no product behaviour. The pitch is: "Links die quietly. Link Necromancer shows what the page said when you linked it, and brings it back."

## Glossary

- **Pitch**: the two sentences above, used word for word.
- **Web_App**: the then-and-now web app in `apps/web` (spec: web-graveyard).
- **Named_Path**: a repository path written in README.md or docs/AI_USAGE.md as inline code or as a link or image target.
- **Measured_Number**: a figure about speed, accuracy or link health.

## Requirement 1: README order and content

**User story:** As a visitor, I want to understand the project in five seconds and try it at once.

1. README.md SHALL open with the heading `Link Necromancer` and the Pitch as its first paragraph.
2. THE next item SHALL be one image of a then-and-now comparison, captured from the running Web_App built from this repository, with alt text and a caption that names the page, the capture date and the commit. It SHALL NOT be a mock-up, a drawing or an edited composite.
3. THE next item SHALL be one command that a visitor with only Node 24 can run in any folder, without cloning or installing anything first, and that prints a finding. It SHALL fetch the CLI from a release of this repository as one bundled tarball with no workspace dependencies and no install scripts, never from the npm registry, and SHALL be left out until that release exists.
4. THE next item SHALL be the Web_App address.
5. THE remaining sections SHALL follow in this order: surfaces, how a verdict is reached, measured results, limits, setup for contributors, licence.
6. README.md SHALL contain exactly one line about AI use, and that line SHALL link to docs/AI_USAGE.md.
7. Every statement SHALL be true of the repository at the commit it is in. A goal that is not yet met SHALL be labelled "Target".

## Requirement 2: Measured numbers

1. A Measured_Number SHALL appear only when a script in this repository produced it, with the command and the date of the run beside it.
2. WHEN no script has produced a figure, THE README SHALL show the value from `tech.md` labelled "Target", or leave it out.
3. Census figures SHALL be copied unchanged from the Markdown snippet the census writes.
4. `tools/accuracy` SHALL run core's public `checkUrls` on a labelled list of about 100 links that the maintainer confirms by hand, and print the false dead rate, the share of each verdict that was right, the run time, the date and the commit. The list SHALL hold no link whose domain or account name anyone could register.

## Requirement 3: docs/AI_USAGE.md

**User story:** As a judge, I want to see exactly how Kiro was used, with proof.

1. THE file SHALL hold a table with the columns Feature, How it was used, Why it mattered, Evidence, and one row per Kiro feature that was really used, chosen from: specs, steering, hooks, custom agent, MCP, Powers, property-based testing, Kiro CLI headless sessions. A feature that was not used SHALL be left out.
2. Each Evidence cell SHALL name at least one path or commit that exists in this repository.
3. THE file SHALL list real defects the process caught, each with its identifier (task, commit or pull request number), what was wrong, what caught it, and the fixing commit.
4. THE file SHALL state: "Claude Code wrote the prompts, reviewed the changes, ran the checks and made the commits. Kiro wrote the product code."
5. No other file except the one README line SHALL carry AI disclosure.
6. THE file SHALL be written after every other task in this spec, so its evidence exists.

## Requirement 4: Link Necromancer on its own repository

1. `.kiro/settings/mcp.json` SHALL start this repository's MCP server from the workspace build and SHALL contain no secret, token or machine-specific path.
2. A hook SHALL check the links in a Markdown file when that file is saved. It SHALL match only README files and Markdown files directly under `docs/`, time out within 30 s, run the same on Windows, macOS and Linux, and exit 0 with a one-line notice when the build is missing, the network is down or the check is too slow. It SHALL NOT change any file.
3. THE repository SHALL commit `links.lock`, and `necro lock --check` SHALL pass on it.
4. `necromancer.config.json` SHALL exclude files whose links are planted or are test data.
5. A workflow SHALL run this repository's own Action in `pr` mode on pull requests, with `lock-check` on, and in `patrol` mode only when started by hand (`workflow_dispatch`), each with the fewest permissions its mode needs. It SHALL have no `schedule` trigger, because the hackathon rules forbid any change to the repository between the deadline and the announcement of the winners, and a scheduled patrol pushes a branch and opens a pull request.

## Requirement 5: Named paths exist

1. A script SHALL exit 1 when README.md or docs/AI_USAGE.md has a Named_Path that is not tracked by git, or an Evidence commit that does not exist, and SHALL print each as `file:line: path`.
2. THE script SHALL run offline in CI on every push.

## Requirement 6: Fresh clone

1. A fresh clone in an empty folder, following only README.md, SHALL reach a finding, recorded with date, operating system, Node and pnpm versions, commit and the finding line.
