# Repository layout and package boundaries

## Directory tree

```
link-necromancer/
  .kiro/
    steering/     product.md, tech.md, structure.md, verdict-rules.md, security.md
    specs/        core-engine/, cli-and-action/, web-graveyard/, mcp-and-power/
    hooks/        *.json
    agents/       seance-reviewer
  packages/
    core/         verdict engine, extraction, normalization, SSRF guard, séance, resurrection; report formatters (JSON, SARIF 2.1.0, Markdown, unified diff patch) in src/report/; Verdict and ReasonCode types in src/verdicts.ts
    cli/          `necro` binary wrapping core; pretty terminal formatter, config loading, disk cache
    action/       GitHub Action (plain JS, Node runtime); wraps core
    mcp/          MCP server over stdio; wraps core
  apps/
    web/          Next.js (App Router), Tailwind; deployed on Vercel Hobby
  powers/
    link-necromancer/   plugin.json, skills/verify-sources/SKILL.md, mcp.json
  fixtures/       recorded HTTP, CDX, RDAP, DNS responses; labelled link set
  examples/
    haunted-docs/ demo docs with one planted link per verdict
  necromancer.config.json
  LICENSE         Apache-2.0
  README.md
```

## Package boundaries

**`packages/core`** owns:
- URL extraction (Markdown/MDX via remark, HTML via rehype, `package.json` fields, bare-URL regex).
- Normalization and SSRF guard (before every connection and redirect hop).
- The verdict classifier: DNS, HTTP, parked check, soft-404 probe, fragment check, re-registration check, séance.
- Resurrection: finding, ranking, and verifying fix candidates.
- The patcher: replaces only the byte range of the URL; nothing else in the file changes.
- Injectable network interfaces (HTTP, DNS, RDAP, Wayback, GitHub) so all tests run offline.
- Report formatters: JSON, SARIF 2.1.0, Markdown, and unified diff patch (`packages/core/src/report/`).
- Verdict and ReasonCode types (`packages/core/src/verdicts.ts`).

**`packages/cli`** owns:
- The `necro` binary and all subcommands (`scan`, `fix`, `check`, `baseline`).
- Pretty terminal formatter.
- Disk cache (`.necromancer/cache/`).
- Config loading (`necromancer.config.json`).

**`packages/action`** owns:
- GitHub Action entry point and YAML metadata.
- PR mode (diff extraction, SARIF upload, summary comment).
- Patrol mode (applies auto-fixes, opens/updates the Resurrection PR).

**`packages/mcp`** owns:
- MCP server over stdio.
- Tool handlers: `check_link`, `resurrect_link`, `seance`, `scan_path`.

**`apps/web`** owns:
- Next.js App Router pages and API routes.
- Server routes: `POST /api/plan`, `POST /api/check`, `GET /api/seance`.
- Séance drawer UI.
- Rate limiting and hosted-app limits (300 files, 1 000 unique URLs, 3 scans/IP/10 min).

## Rules

- `packages/core` has no dependency on any other package in this repo.
- `packages/cli`, `packages/action`, `packages/mcp`, and `apps/web` depend on `packages/core` only; they do not depend on each other.
- Shared types live in `packages/core` and are imported by all other packages.
- `.necromancer/cache/` is gitignored. `.kiro/` is never gitignored.
