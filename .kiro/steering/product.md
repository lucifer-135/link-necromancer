# Product: Link Necromancer

Links die quietly. Link Necromancer shows what the page said when you linked it, and brings it back.

A maintainer's README still looks fine: every link is blue and nothing in CI is red. Behind some of those links the page is gone, says something different now, or sits on a domain that someone else owns. Readers find out first, and some of them run the code a hijacked link points at.

## What it does

Link Necromancer finds every http(s) link in a repository, gives each one a verdict with evidence, and proposes or applies a fix.

- **Vampire**: the domain is buyable, changed owner after the link was added, is parked, or redirects to an unrelated or hostile site.
- **Ghost**: the resource is gone (404, 410, DNS NXDOMAIN).
- **Zombie**: the page answers 200 but is dead inside: a soft-404 page, a deep link that now lands on the home page, content that has drifted since the link was added, or a missing `#fragment`.
- **Wanderer**: a permanent redirect or an http-to-https upgrade on the same domain.

Every finding carries a reason code, a confidence score and an evidence trail. The séance compares the page today with its Wayback snapshot from the date the link was first committed.

## Features from the unbreakable-links spec

- **`links.lock`**: a committed record of each external link (date linked, title, page fingerprint, snapshot), so drift is measured even for pages no archive captured.
- **Links that run code**: links that are piped to a shell, cloned, installed, loaded as a script or used by a workflow are labelled `Runs code`, listed first, and never auto-fixed.
- **No record that this page ever existed**: when a dead link has no Wayback capture at all, every surface says so in that sentence and never calls the link fake.
- **The census**: `tools/census` measures link health in a sample of popular repositories and publishes totals only.
- **Then-and-now as the main screen**: the web app is built around one comparison of what the page said then and what is there now.

## Who it is for

1. **Open-source maintainers and docs teams** (primary): the CLI and the GitHub Action.
2. **Anyone evaluating a public repository**: the then-and-now web app at the hosted address.
3. **AI agents that cite sources**: the MCP server and the Kiro Power.

## Surfaces

- `necro` CLI: `scan`, `fix`, `check`, `baseline` and `lock`; pretty, JSON, SARIF, Markdown and patch output.
- GitHub Action: `pr` mode (changed lines only, drift judged against the base branch's `links.lock`) and `patrol` mode (scheduled full scan that opens a Resurrection PR).
- Then-and-now web app: paste a public GitHub repository URL; a ledger lists every finding, and the selected one shows the page then beside the page now, with a date line.
- MCP server: `check_link`, `resurrect_link`, `seance`, `scan_path`.
- Kiro Power: `powers/link-necromancer` with a `verify-sources` skill.

## Order of every introduction

The README, the landing page and every package page introduce the product in this order:

1. The problem.
2. What it shows.
3. How to try it.
4. How it works.

Where the product introduces itself, it uses the pitch above word for word.

## Anti-goals (failure even if it "works")

- Reporting a live link as dead. Bot-wall responses (403, 429, 999, 5xx, timeout) are `unknown`, never `ghost`.
- Rewriting a link to point at a Vampire domain, or auto-applying a low-confidence fix.
- Changing anything in a file other than the URL being replaced.
- Hiding evidence behind a themed UI. Every themed element maps to a function.
- Fetching internal network addresses from the hosted web app (SSRF).
- Calling a link AI-invented, fabricated or fake.
