# Design: Release

## Files

| File | Status | Purpose |
|---|---|---|
| `README.md` | rewrite | first page a visitor sees |
| `docs/AI_USAGE.md` | new, written last | how Kiro was used, with evidence |
| `docs/images/then-and-now.png` | new | the one README picture |
| `.kiro/settings/mcp.json` | new | this repo's MCP server for Kiro sessions here |
| `.kiro/hooks/check-links-on-md-save.json` | new | link check on Markdown save |
| `scripts/hooks/check-md-links.mjs`, `scripts/hooks/check-md-links.test.mjs` | new | the hook's command and its tests |
| `scripts/check-doc-paths.mjs`, `scripts/check-doc-paths.test.mjs`, `scripts/vitest.config.ts` | new | Requirement 5 |
| `scripts/pack-cli.mjs`, `scripts/pack-cli.test.mjs` | new | the CLI release tarball and its install test |
| `tools/accuracy/` | new | labelled list and accuracy script (Requirement 2.4) |
| `necromancer.config.json` | edit | include and exclude globs for this repo |
| `links.lock` | new, generated | written by `necro lock` |
| `.github/workflows/links.yml` | new | own Action on this repo |
| `.github/workflows/ci.yml`, `package.json`, `vitest.config.ts` | one line each | `check:docs` step, `check:docs` and `pack:cli` scripts, vitest project |

## README outline

1. `# Link Necromancer`, then the Pitch.
2. `![…](docs/images/then-and-now.png)` with the caption "The then-and-now web app showing the saved demo comparison. Captured `<date>` at commit `<sha7>`."
3. **Try it**: one fenced command, then one sentence on what it prints.
4. **Web app**: the address, and one sentence: paste a public GitHub repository URL.
5. **Surfaces**: a table of CLI, Action, Web_App, MCP server, Kiro Power, one line each, linking to each package README.
6. **How a verdict is reached**: the steps below, linking to `.kiro/steering/verdict-rules.md`.
7. **Measured results**: one table, columns Figure, Value, Command, Date.
8. **Limits**.
9. **Setup for contributors**: `corepack enable`, `pnpm install`, `pnpm build`, `pnpm test`, then `pnpm necro scan examples/haunted-docs`.
10. **Licence**: Apache-2.0, plus the one AI line: "How this project was built with Kiro: [docs/AI_USAGE.md](docs/AI_USAGE.md)."

The order follows the introduction rule in `product.md`: problem (Pitch and picture), what it shows (picture), how to try it (3, 4), how it works (5 onward).

### The command

`npx --yes <tarball-url> check <showcase-url> --linked-at 2017-09-20`. It needs only Node 24, which ships `npx`, and does not use the npm registry. `<tarball-url>` is the address of `link-necromancer-cli-<version>.tgz` attached to a GitHub release of this repository; the maintainer creates the release and uploads the file. `pnpm pack:cli` (`scripts/pack-cli.mjs`) builds it into the gitignored `dist/`: esbuild, run through `pnpm --filter @link-necromancer/action exec` so it stays a dev dependency of the Action only, bundles `packages/cli/src/bin.ts` with core and every library into one ESM file; a generated `package.json` holds only `name`, `version`, `type`, `bin` and `engines`, with no `dependencies` and no `scripts`; `pnpm pack` makes the tarball. `<showcase-url>` is the article in the README picture, whose address now shows betting advertisements, so the command prints `vampire/page-hijacked` with the archived text, the text that is there now and the archived copy as the fix. Until the release exists, the README shows the Web_App address first and leaves out the command rather than show one that fails.

### The demo

`examples/haunted-docs/` in this repository is the source of the demo. The public demo repository that the Web_App shows (`NEXT_PUBLIC_DEMO_REPO`) is a copy of that folder, created by the maintainer.

### The picture

Captured from the Web_App landing page `/` (deployed, or `pnpm --filter @link-necromancer/web dev` from this repository), which shows the saved demo comparison (web-graveyard Requirement 1). Browser at 100 % zoom, 1280 × 800 viewport, PNG, cropped only. Alt text describes the two sides and the verdict in words.

### How a verdict is reached

1. Extract every http(s) link with its file, line and blame date.
2. Skip reserved names, non-http(s) schemes and blocked addresses without a request.
3. Resolve DNS and RDAP; fetch through the SSRF guard, at most 10 hops.
4. Run the parked, soft-404, fragment and re-registration checks.
5. Compare with `links.lock` or the Wayback snapshot nearest the link date.
6. Pick the verdict by precedence (vampire, ghost, zombie, wanderer, alive, unknown). Bot walls stay `unknown`.

### Measured results

| Figure | Source script | Rule |
|---|---|---|
| Census totals | `tools/census` (unbreakable-links tasks 13–15), real run | snippet pasted unchanged |
| False dead rate on the labelled set | `tools/accuracy`, real run | "Target: under 2 %" until a run exists |
| Scan time | `tools/accuracy`, real run, stated for its own link count | "Target: under 90 s for 500 links" until a run exists |

Each row shows the exact command, the run date and the commit. No other number is stated as a result.

### Accuracy script

`tools/accuracy/links.json` lists about 100 entries `{ url, linkedAt?, expected: Verdict, note, confirmed: boolean }`. The list is drafted with `confirmed: false` on every entry and a `note` saying what one plain request saw; the maintainer opens each link, corrects `expected` where needed and sets `confirmed: true`. No entry uses a domain or account name that anyone could register, so no `domain-available` or `namespace-available` case is listed. `pnpm --filter @link-necromancer/accuracy start` calls the published `checkUrls` from `@link-necromancer/core` once over the list with live ports and prints: false dead rate (entries labelled `alive` that came back `ghost`, `zombie` or `vampire`, over all `alive` entries), for each verdict the share of results with that verdict that matched the label, run time, date and commit SHA. If any entry has `confirmed: false`, the script prints no rate and exits 1, unless it is given `--draft` (`start -- --draft`); a draft run marks every figure as draft, and no draft figure is a Measured_Number. It makes live requests, so it is never part of `pnpm test`.

### Limits

Bot walls (403, 429, 999, 5xx, timeout) give `unknown`. The séance needs a Wayback capture or a `links.lock` entry. `namespace-available` is unverified. The Action's shallow clones give no blame for boundary lines. The Web_App accepts public GitHub repositories only, with 300 files, 1,000 unique URLs and 3 scans per IP per 10 minutes.

## docs/AI_USAGE.md

Sections: the table, Defects caught, Who did what (the sentence in Requirement 3.4, nothing more).

| Feature | Expected evidence |
|---|---|
| Specs | `.kiro/specs/<name>/` for each spec |
| Steering | `.kiro/steering/` |
| Hooks | `.kiro/hooks/*.json` |
| Custom agent | `.kiro/agents/seance-reviewer.json` |
| MCP | `.kiro/settings/mcp.json`, `packages/mcp/` |
| Powers | `powers/link-necromancer/` |
| Property-based testing | test files that import `fast-check` |
| Kiro CLI headless sessions | the task lists in `.kiro/specs/*/tasks.md` that those sessions worked through; no session logs, prompts or commit trailers are added |

A row is written only when its evidence exists. Defects are taken from commit history and review notes; the file lists none it cannot point to.

## .kiro/settings/mcp.json

```json
{ "mcpServers": { "link-necromancer": {
  "command": "node", "args": ["packages/mcp/dist/server.js"], "env": {}, "disabled": false } } }
```

No `GITHUB_TOKEN`: the server works without it at lower GitHub rate limits. The relative path assumes Kiro starts workspace servers in the workspace root; release task 6 checks this. If it does not, the entry runs a root `package.json` script through `pnpm`, or an absolute path built at run time; no absolute path is written into the file. `scan_path` relies on the client's workspace roots; `NECRO_WORKSPACE_ROOT` is not set because it would be a machine path.

## Markdown save hook

```json
{ "version": "v1", "hooks": [{
  "name": "Check links in a saved Markdown file", "trigger": "PostFileSave",
  "description": "Runs the built necro CLI on the saved README or docs Markdown file. Never fails the save.",
  "matcher": "(^|[\\\\/])(README\\.md|docs[\\\\/][^\\\\/]+\\.md)$",
  "action": { "type": "command", "command": "node scripts/hooks/check-md-links.mjs", "timeout": 30 } }] }
```

`check-md-links.mjs` (Node built-ins only, never writes a file, always exits 0):

1. Read the saved path from the hook's stdin JSON, from the field found in release task 5 (candidates: `path`, `file_path`, `tool_input.path`). No path, or a path outside the workspace: print a notice.
2. If `packages/cli/dist/bin.js` is missing: print "Link check skipped: run pnpm build first."
3. Run `process.execPath` with `[bin, 'scan', file, '--no-seance']` via `execFile`, `shell: false`, killed after 25 s ("Link check stopped after 25 s.").
4. Print the CLI output. Network failures arrive as `unknown` findings, never as an error.

The command has no shell operators or variables, so it runs the same in PowerShell, cmd and POSIX shells.

## Own config, lock and Action

- `necromancer.config.json` adds `exclude`: `fixtures/**`, `examples/**`, `apps/web/demo/**`, `**/tests/**`, `.kiro/specs/**`, `tools/accuracy/links.json`. Files that git ignores are never scanned, so they need no exclude. `$schema` is removed unless a schema file is committed.
- `links.lock` is written by `pnpm necro lock` and reviewed before commit.
- `links.yml`: job `pr` on `pull_request` with `contents: read`, `pull-requests: write`, `security-events: write`, `fetch-depth: 0`, `uses: ./packages/action`, `mode: pr`, `lock-check: true`, then `github/codeql-action/upload-sarif` on `steps.<id>.outputs.sarif-file`. Job `patrol` on `workflow_dispatch` only, with `contents: write`, `pull-requests: write`. No `schedule` trigger: a patrol pushes a branch and opens a pull request, and the hackathon rules forbid changes to the repository between the deadline and the announcement of the winners. No `pull_request_target`; event values pass through `env:`. This workflow makes live requests on GitHub's runners; that is accepted because it runs the product and is not a test, and the CI test job stays offline.

## Doc path check

Candidates are inline code spans and Markdown link and image targets. Skipped: anything with a scheme, `#` anchors, text with spaces, `<`, `>`, `*`, `$` or `{`. A `#…` or `:line` suffix is removed. A candidate counts as a path when it contains `/` or ends in a known file extension. It passes when `git ls-files` lists it or a file under it. In the Evidence column, 7 to 40 hex characters are checked with `git cat-file -e <sha>^{commit}`.
