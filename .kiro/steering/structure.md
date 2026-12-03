# Repository layout and package boundaries

## Directory tree

Entries marked *(planned)* do not exist yet; the spec named beside them creates them.

```
link-necromancer/
  .kiro/
    steering/     product.md, tech.md, structure.md, verdict-rules.md, security.md
    specs/        core-engine/, cli-and-action/, mcp-and-power/, unbreakable-links/,
                  web-graveyard/ (the then-and-now web app), release/
    hooks/        *.json
    agents/       seance-reviewer.json
    settings/     mcp.json (planned, release)
  .github/
    workflows/    ci.yml; links.yml (planned, release)
  packages/
    core/         verdict engine, extraction, normalization, SSRF guard, séance, resurrection,
                  patcher, cache, links.lock (src/lock/), runs-code detection (src/exec/);
                  report formatters in src/report/; Verdict and ReasonCode types in src/verdicts.ts
    cli/          `necro` binary wrapping core; pretty terminal formatter, config loading, disk cache
    action/       GitHub Action (action.yml, bundled dist/); wraps core
    mcp/          MCP server over stdio; wraps core
  apps/
    web/          then-and-now web app: Next.js (App Router), Tailwind; deployed on Vercel Hobby
  tools/
    census/       census script (private package @link-necromancer/census)
    accuracy/     labelled list of real links confirmed by hand, and the accuracy script
                  (private package @link-necromancer/accuracy) (planned, release)
  powers/
    link-necromancer/   plugin.json, mcp.json, skills/verify-sources/SKILL.md, dev.kiro/INSTRUCTIONS.md (planned, mcp-and-power)
  fixtures/       recorded HTTP, CDX, RDAP, DNS and GitHub responses; core scenarios and the
                  fixture link set (core/), offline only; haunted-docs/ responses and expectations
  examples/
    haunted-docs/ demo docs with planted links for every verdict; copied to a public repository
                  and scanned live, so no link in it uses a name anyone could register
  docs/           AI_USAGE.md (planned, release); verdicts.md (written by a hook)
  necromancer.config.json
  links.lock      (planned, release)
  LICENSE         Apache-2.0
  README.md
```

## Package boundaries

**`packages/core`** owns:
- URL extraction (Markdown/MDX via remark, HTML via rehype, `package.json` fields, bare-URL regex) and runs-code detection.
- Normalization and the SSRF guard (before every connection and redirect hop).
- The verdict classifier: DNS, HTTP, parked check, soft-404 probe, fragment check, re-registration check, séance, lock drift.
- Resurrection: finding, ranking and verifying fix candidates.
- The patcher: replaces only the byte range of the URL; nothing else in the file changes.
- `links.lock` serialization, validation, merge and check.
- Injectable network interfaces (HTTP, DNS, RDAP, Wayback, GitHub) so all tests run offline.
- Report formatters: JSON, SARIF 2.1.0, Markdown and unified diff patch.
- Shared types, including Verdict and ReasonCode.

**`packages/cli`** owns:
- The `necro` binary and its subcommands (`scan`, `fix`, `check`, `baseline`, `lock`).
- Pretty terminal formatter, disk cache (in the user cache folder `link-necromancer`, never inside the scanned repository), config loading (`necromancer.config.json`).

**`packages/action`** owns:
- The Action entry point, `action.yml` and the committed bundle in `dist/`.
- `pr` mode (diff extraction, base-branch lock, SARIF upload, summary comment).
- `patrol` mode (applies auto-fixes, opens or updates the Resurrection PR).

**`packages/mcp`** owns:
- The MCP server over stdio and the tool handlers `check_link`, `resurrect_link`, `seance`, `scan_path`.

**`apps/web`** owns:
- Pages `/` (landing) and `/scan/<owner>/<repo>`, and server routes `POST /api/plan`, `POST /api/check`, `GET /api/seance`.
- The then-and-now screen: ledger, comparison, date line, exports.
- The saved demo result, rate limiting and hosted-app limits (300 files, 1,000 unique URLs, 3 scans per IP per 10 minutes).

**`tools/census`** owns the census run and its published totals.

**`tools/accuracy`** owns the labelled list (about 100 real links, each confirmed by hand) and the script that measures the false dead rate against it. It is a different list from the fixture link set in `fixtures/core/`, which is offline and synthetic.

## Rules

- `packages/core` has no dependency on any other package in this repo.
- `packages/cli`, `packages/action`, `packages/mcp`, `apps/web`, `tools/census` and `tools/accuracy` depend on `packages/core` only; they do not depend on each other.
- Shared types live in `packages/core` and are imported by all other packages.
- `tools/census/.census/` is gitignored. The CLI never reads or writes `.necromancer/cache/`; its result cache lives in the user cache folder. `.kiro/` is never gitignored.
