# Link Necromancer GitHub Action

Links die quietly. Link Necromancer shows what the page said when you linked it, and brings it back.

## The problem

A README can look healthy while its links rot. Every link is blue and CI is green, but behind some of them the page is gone, says something different now, or sits on a domain that someone else owns. Readers find out first, and some of them run the code that a hijacked link points at.

## What it shows

The Action gives each http(s) link a verdict with evidence: **vampire** (the domain can be bought, changed owner, is parked, or redirects to an unrelated or hostile site), **ghost** (the page is gone), **zombie** (the page answers 200 but is dead inside, for example a soft-404 page or content that drifted since the link was added) or **wanderer** (a permanent redirect or an http-to-https upgrade). A site that blocks the check gives **unknown**, which is never counted as dead. Links that are piped to a shell, cloned, installed, loaded as a script or used by a workflow are labelled `Runs code`, listed first, and never fixed automatically.

It has two modes:

- **`pr`** checks the lines a pull request adds or changes. It writes one summary comment on the pull request with a suggested fix for each finding, adds annotations to the diff, and writes a SARIF report for code scanning.
- **`patrol`** runs on a schedule, checks every file on the default branch, applies the fixes that are safe, and opens or updates one pull request named `Resurrection: N links restored`.

## How to try it

Add one of the workflows below. The Action runs from the committed bundle in `packages/action/dist/`, so there is no build or install step.

```
uses: lucifer-135/link-necromancer/packages/action@v1
```

### Pull request check

```yaml
name: Links
on:
  pull_request:

permissions:
  contents: read
  pull-requests: write
  security-events: write

jobs:
  links:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          # The merge commit and its parents, so the Action can find the base commit.
          fetch-depth: 2
      - id: necro
        uses: lucifer-135/link-necromancer/packages/action@v1
        with:
          mode: pr
          fail-on: ghost
      - uses: github/codeql-action/upload-sarif@v4
        if: always()
        with:
          sarif_file: necromancer.sarif
      - name: Report
        if: always()
        env:
          FINDINGS: ${{ steps.necro.outputs.findings }}
          FAILED: ${{ steps.necro.outputs.failed }}
        run: |
          echo "Link problems found: $FINDINGS (threshold met: $FAILED)"
```

### Scheduled patrol

```yaml
name: Link patrol
on:
  schedule:
    - cron: "17 4 * * 1"
  workflow_dispatch:

permissions:
  contents: write
  pull-requests: write
  security-events: write

jobs:
  patrol:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          # Full history, so git blame can date each link for the séance.
          fetch-depth: 0
      - id: necro
        uses: lucifer-135/link-necromancer/packages/action@v1
        with:
          mode: patrol
          token: ${{ secrets.NECROMANCER_TOKEN }}
      - uses: github/codeql-action/upload-sarif@v4
        if: always()
        with:
          sarif_file: necromancer.sarif
      - name: Report
        if: always()
        env:
          RESURRECTION_PR: ${{ steps.necro.outputs.resurrection-pr }}
        run: |
          echo "Resurrection pull request: ${RESURRECTION_PR:-none}"
```

Pass event values and step outputs to a `run:` step through `env:`, as these examples do, and never write `${{ }}` inside `run:`. A value such as a branch name or a pull request title can contain shell syntax, and `${{ }}` pastes it into the script before the shell runs. Use the `pull_request` event, not `pull_request_target`: `pull_request_target` runs with a write token and secrets on code from the fork.

## Inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `mode` | required | `pr` or `patrol`. |
| `token` | `${{ github.token }}` | Token for the comment, the pull request and GitHub API lookups. It is masked in the log. |
| `config` | `necromancer.config.json` | Path of the config file, relative to the workspace. The keys are the same as for the CLI (see `packages/cli/README.md`). |
| `fail-on` | the config's `failOn`, else `vampire` | `pr` mode only: lowest verdict that fails the run, one of `vampire`, `ghost`, `zombie` or `none`. |
| `sarif-file` | `necromancer.sarif` | Path of the SARIF 2.1.0 report, relative to the workspace. |
| `lock-check` | `false` | `pr` mode only: when `true`, fail the run if `links.lock` in the pull request is missing a linked URL, has an unused entry, or is not in canonical form. |

An invalid input, or a `config` or `sarif-file` path that leaves the workspace, stops the run with exit code `2`.

## Outputs

| Output | Meaning |
| --- | --- |
| `sarif-file` | Path of the SARIF report that was written. |
| `findings` | Number of findings other than `alive` after the baseline is applied. |
| `failed` | `true` when the failure threshold was met, otherwise `false`. |
| `resurrection-pr` | URL of the Resurrection pull request, or empty. |

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Pass. |
| `1` | `pr` mode: a finding met the failure threshold, or `lock-check` found a problem. |
| `2` | A tool, config, permission or git error, reported with `::error::`. |

A finding meets the failure threshold when its verdict is at or above `fail-on` (vampire, then ghost, then zombie) and its confidence is at least the config's `failOnMinConfidence` (default 0.8). `patrol` mode ignores `fail-on` and exits `0` unless an error occurs.

## Permissions

| Permission | Mode | Why |
| --- | --- | --- |
| `pull-requests: write` | `pr` and `patrol` | `pr` writes the summary comment. `patrol` opens or updates the Resurrection pull request. |
| `security-events: write` | `pr` (and any job with the upload step) | `github/codeql-action/upload-sarif` uploads the SARIF report to code scanning. |
| `contents: write` | `patrol` | `patrol` writes the commit and the branch `necromancer/resurrection`. |

`pr` mode needs only `contents: read` for the repository contents.

If the summary comment cannot be written because the token lacks permission, `pr` mode writes the summary to the job summary, logs a warning that names the missing permission, and carries on. If `patrol` mode cannot create or update its pull request, it exits `2` and names the permissions it needs and the repository setting below.

### Repository setting

For `patrol` to open a pull request, turn on **Allow GitHub Actions to create and approve pull requests** under Settings, Actions, General.

### A token that starts checks

A pull request opened with `GITHUB_TOKEN` starts no workflows, so the Resurrection pull request shows no checks. To get checks on it, create a fine-grained personal access token with read and write access to contents and pull requests on this one repository only. Store it as a repository secret named `NECROMANCER_TOKEN` and pass it as the `token` input, as the patrol example does. The repository setting above is still needed. The patrol example expects you to create this secret; without it the `token` input is empty and the run stops with exit code `2`.

## How it works

### `pr` mode

`pr` mode runs only on the `pull_request` event. It takes the base commit as the first parent of the merge commit that `actions/checkout` checks out by default. For a checkout of the head commit it uses `git merge-base` with the pull request's base SHA instead. When the commits it needs are missing, it exits `2` and recommends a deeper `fetch-depth`.

The config file, `.necromancer/baseline.json` and `links.lock` are read from the base commit with `git cat-file`, never from the pull request. A pull request that weakens `failOn`, adds to the baseline or edits a lock entry therefore cannot change the result of its own run. Drift is judged against the base branch's `links.lock`, and the comment lists the lock entries that the pull request changes.

Only files that the diff touches and that the config selects are scanned, and only their changed lines. After the scan, the Action searches for fixes for the vampire, ghost, zombie and wanderer findings. It searches at most 25 findings, code-running and vampire findings first, with a total limit of 90 seconds. A finding whose search did not finish shows "not searched" in the Suggested fix column; "none found" means the search finished without a fix. A slow or failing search never fails the run. `necro fix --dry-run` searches every finding.

Then the Action writes:

- the SARIF report, always, including when there are no findings;
- `::error` annotations for vampire findings and `::warning` annotations for ghost and zombie findings, at most 10 per level, with the remainder stated in the comment;
- one summary comment, which it finds by a hidden marker on its first line and its author and then updates. When there is nothing to report it creates no comment, and it changes an existing one to an all-clear message.

Every value that comes from a scanned file, a fetched page or the event payload is shown as inline code in the comment, so it cannot add links, mentions, HTML or a fake marker. The comment is capped at 65,000 characters.

### Fork pull requests

When the pull request comes from a fork, the token is read-only. The Action makes no API write: it puts the summary in the job summary and logs a warning. The exit code still depends only on the findings.

Reading the config from the base commit is defence in depth, not a guarantee. A `pull_request` run uses the workflow file from the merge commit, so a pull request that edits the workflow controls its own run, although a fork's run has a read-only token and no secrets. Require approval for workflow runs from fork pull requests, and add `CODEOWNERS` entries for `.github/workflows/` and your config file.

### `patrol` mode

`patrol` mode runs only on the `schedule` and `workflow_dispatch` events and only on the default branch. Config, baseline and `links.lock` come from the checked-out default branch. It scans every selected file, searches for fixes for every vampire, ghost, zombie and wanderer finding in parallel within the concurrency limits, and applies the fixes that core marks as safe and that reach `fix.minConfidence` (default 0.9). Only the bytes of each URL change.

When at least one fix is applied, the Action creates one commit on top of `HEAD` through the GitHub API. The commit contains only the patched files, with their file modes, and carries the trailer `Link-Necromancer: patrol`. The branch `necromancer/resurrection` is pointed at it, and one pull request titled `Resurrection: N links restored` is opened or updated, where N is the number of links patched. Its body has an evidence table and a review list with vampire findings first, then the fixes that were not applied.

If `necromancer/resurrection` has a commit without the trailer, someone else is using the branch: the Action leaves it unchanged, logs a warning and writes the body to the job summary. When no fix is applied, the branch is left unchanged, the body of an open Resurrection pull request is updated, and the review list goes to the job summary.

### Safety

The Action reads only regular files inside `GITHUB_WORKSPACE` and never follows a symbolic link. It starts git with an argument list and no shell and runs no other program. It never installs dependencies, runs package scripts or loads code from the repository. Outbound requests go only to `GITHUB_API_URL` and through the SSRF guard, which refuses private and internal addresses at every redirect hop. It does not use the `@actions/*` toolkit packages.
