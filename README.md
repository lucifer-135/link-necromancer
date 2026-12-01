# Link Necromancer

> Find every dead, hijacked, or drifted link in a repository — and resurrect them.

Link Necromancer goes beyond reporting 404s. It detects:

- **Vampire** links — domains that are now buyable, changed owner, parked, or redirecting to a hostile site.
- **Ghost** links — resources simply gone (404, 410, DNS NXDOMAIN).
- **Zombie** links — pages that answer 200 but are dead inside (soft-404, root-redirect, content drift, missing fragment).
- **Wanderer** links — permanent redirects or http→https upgrades on the same domain.

Every finding carries a reason code, a confidence score, and an evidence trail. The séance feature compares the page today with its Wayback snapshot from the date the link was first committed.

## Surfaces

| Surface | Description |
|---|---|
| `necro` CLI | `scan`, `fix`, `check`, `baseline` commands; SARIF, JSON, Markdown, patch output |
| GitHub Action | PR mode (changed lines only) and patrol mode (scheduled full scan, opens a Resurrection PR) |
| Web graveyard | Next.js app; findings stream in as they are decided |
| MCP server | `check_link`, `resurrect_link`, `seance`, `scan_path` tools |
| Kiro Power | `powers/link-necromancer` with a `verify-sources` skill |

## Development

```bash
corepack enable
pnpm install
pnpm typecheck
pnpm lint
pnpm test
```

## License

Apache-2.0
