# Product: Link Necromancer

## What it is

Link Necromancer is a tool that finds every http(s) link in a repository, decides what kind of problem it has with evidence, and proposes or applies a fix.

It goes beyond reporting 404s. It detects:
- **Vampire** links: domains that are now buyable, changed owner after the link was added, parked, or redirecting to an unrelated or hostile site.
- **Ghost** links: resources that are simply gone (404, 410, DNS NXDOMAIN).
- **Zombie** links: pages that still answer 200 but are dead inside — soft-404 error pages, deep links that now redirect to the home page, content that has drifted significantly since the link was added, or fragments whose anchors no longer exist.
- **Wanderer** links: permanent redirects or http-to-https upgrades on the same domain.

Every finding carries a reason code, a confidence score, and an evidence trail. The séance feature compares the page today with its Wayback snapshot from the date the link was first committed.

## Who it is for

1. **Open-source maintainers and docs teams** — primary audience. Use the CLI or the GitHub Action.
2. **Anyone evaluating a public repo** — use the web graveyard at the hosted URL.
3. **AI agents that cite sources** — use the MCP server or the Kiro Power.

## Surfaces

- `necro` CLI: scan, fix, check, baseline commands; SARIF, JSON, Markdown and pretty output.
- GitHub Action: PR mode (checks only changed lines) and patrol mode (scheduled full scan, opens a Resurrection PR).
- Web graveyard: Next.js app, findings stream in as they are decided, séance drawer shows then-vs-now text diff.
- MCP server: `check_link`, `resurrect_link`, `seance`, `scan_path` tools.
- Kiro Power: `powers/link-necromancer` with a `verify-sources` skill.

## Anti-goals (failure even if it "works")

- Reporting a live link as dead. Bot-wall responses (403, 429, 999, 5xx, timeout) are `unknown`, never `ghost`.
- Rewriting a link to point at a Vampire domain, or auto-applying a low-confidence fix.
- Changing anything in a file other than the URL being replaced.
- Hiding evidence behind a themed UI. Every themed element maps to a function.
- Fetching internal network addresses from the hosted web app (SSRF).
