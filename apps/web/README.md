# Link Necromancer: then and now

Links die quietly. Link Necromancer shows what the page said when you linked it, and brings it back.

A README can look fine while the pages behind its links are gone, say something else now, or sit on a domain someone else bought. This app shows one link at a time: what the page said on the day it was linked, beside what is there now, with the dates the evidence proves.

## What it shows

- The landing page shows the repository form first, then one saved comparison of a real link, rendered on the server, so it reads without JavaScript.
- A scan page, `/scan/<owner>/<repo>`, lists every link in a public GitHub repository in a ledger, worst first. The selected link shows the archived text (then) beside the live text or a plain statement of what took its place (now), a date line, the evidence and the proposed fixes.
- Exports in JSON, SARIF, Markdown and unified diff patch, and the GitHub Action workflow to keep checking.

## How to try it

```sh
corepack enable
pnpm install
pnpm --filter @link-necromancer/web dev
```

Open http://localhost:3000. Without the two secrets below the app still shows the saved comparison, and the Scan button stays off with the message "Scans are off on this server. You can still open the demo scan." The message names no variable; the server log does.

## How it works

The browser asks `POST /api/plan` for the links of a repository (files, blame dates and commits, signed targets), sends them to `POST /api/check` in batches of at most 20, up to four deciding at a time (a batch's place frees once all its links are decided, while its fix search keeps streaming; at most 6 requests open per scan, 10 over HTTP/2 or HTTP/3), and recalls archived copies beside the checks through `GET /api/seance`, the row on screen first, then the most severe findings. All checks run in `packages/core`, behind its SSRF guard. Fetched HTML never reaches the browser; the routes return plain text and evidence.

## Configuration

Set these as Vercel environment variables. Never commit a value.

| Variable | Secret | What it does |
|---|---|---|
| `NECRO_SERVER_SECRET` | yes | The one server secret. At least 32 characters; shorter counts as missing. |
| `GITHUB_TOKEN` | yes | Reads public repositories, blame and the API budget. No scopes are needed for public repositories. |
| `NEXT_PUBLIC_DEMO_REPO` | no | `owner/repo` of the public copy of `examples/haunted-docs`. Its scan page falls back on the saved result. |
| `NEXT_PUBLIC_ACTION_REPO` | no | `owner/repo` of the repository that publishes the Action. The install snippet and the source link use it. Without a valid value the snippet shows `<owner>/<repo>`, says to replace it, and offers no Copy button. |

Generate the secret with:

```sh
openssl rand -base64 48
```

The server derives two keys from it with HKDF-SHA256 (`node:crypto` `hkdfSync('sha256', secret, 'link-necromancer/web', label, 32)`): label `scan-token/v1` for the scan-token key and `target-tag/v1` for the target-tag key. Distinct labels mean a tag can never verify as a token. Scan tokens live 30 minutes, so rotating the secret ends every open scan; visitors start again.

When either secret is missing, the plan, check and séance routes answer `503 misconfigured` with the visitor message above, which names no variable. The server logs one warning at start, "Scans are off: this server has no <names> set. See apps/web/README.md.", naming only the missing variables and no values.

## The saved result

`demo/saved-scan.json` is a real scan of `examples/haunted-docs`, the source of the demo repository. One command makes it again, from `apps/web`:

```sh
NECRO_LIVE=1 node --experimental-transform-types scripts/save-demo.ts
```

In PowerShell: `$env:NECRO_LIVE = "1"; node --experimental-transform-types scripts/save-demo.ts`.

The script reads the committed files, the commit and the blame dates from local git at HEAD, so it needs no GitHub token. The link checks, fix searches and archive recalls run through the app's own handlers on the live network, which is why it refuses to run without `NECRO_LIVE=1`. Set `NEXT_PUBLIC_DEMO_REPO` first so the file names the public copy; without it the result is recorded under `octocat/haunted-docs`, a name GitHub holds. The file keeps no token or tag.

Those commits exist only in this repository. To save the scan of the public repository itself, pass `--source <folder>`: the local clone of the public repository, whose root is the demo folder. Every git command then runs in that clone, paths have no `examples/haunted-docs/` prefix, and the commit, the branch and the blame dates come from the clone, so they exist in the public repository. Commit and push the clone first; the script reads what is committed at its `HEAD`. It stops if the folder is not the root of a git checkout.

```sh
NECRO_LIVE=1 NEXT_PUBLIC_DEMO_REPO=owner/haunted-docs node --experimental-transform-types scripts/save-demo.ts --source ../../../haunted-docs
```

In PowerShell: `$env:NECRO_LIVE = "1"; $env:NEXT_PUBLIC_DEMO_REPO = "owner/haunted-docs"; node --experimental-transform-types scripts/save-demo.ts --source ../../../haunted-docs`. Without `--source` nothing changes.

## The featured link

`demo/featured.json` is the landing page's comparison: one real link of a public repository, checked with the hosted plan, check and séance handlers, blame date included. From `apps/web`:

```sh
NECRO_LIVE=1 GITHUB_TOKEN=<token> node --experimental-transform-types scripts/save-featured.ts
```

In PowerShell: `$env:NECRO_LIVE = "1"; $env:GITHUB_TOKEN = "<token>"; node --experimental-transform-types scripts/save-featured.ts`.

The defaults are the featured link; `--repo owner/repo --file path --line N --url https://... --label "..."` choose another. The token is read from the environment, sent only to `api.github.com`, and never logged or written. Without it the script still runs while GitHub's anonymous allowance (60 REST requests an hour, no GraphQL) lasts: the date then comes from the file's commit history instead of GraphQL blame, and the script says so. The landing page names the repository only by its label.

## Fonts

Three faces are bundled as Latin-subset woff2 files in `app/fonts/` under the SIL Open Font License 1.1, with their licence texts beside them:

- Jacquard 24 (`Jacquard24-OFL.txt`): the logo name, the headline, section headings, big numbers and verdict names, always at a multiple of 24 px and never bold.
- Atkinson Hyperlegible, regular and bold (`AtkinsonHyperlegible-OFL.txt`): all other text of the tool.
- IM Fell Double Pica (`IMFellDoublePica-OFL.txt`): only the wall and the inscription of years.

The archived page uses the browser's own default serif, like a page without a style sheet. URLs, `file:line` and commit ids use the system monospace stack.

## Checks by hand

The tests render with `react-dom/server` and cover focus and keyboard logic as plain functions. Check these in a real browser before a release:

- Tab order: skip link, header, counters, filters, ledger, comparison. Every control shows the focus ring.
- "Skip to comparison" is the first stop and moves focus to the comparison.
- Ledger: Up and Down move between rows, Home and End jump to the ends, Enter or Space selects.
- Phone (below 1024 px): selecting a row shows the comparison with "Back to all links"; Back and the browser back button return to the ledger with focus on the row that opened it.
- `/` focuses the file filter (or opens the Filters sheet below 640 px), `[` and `]` select the previous and next row, `?` opens the shortcut list, Escape closes it and returns focus. None of them fire inside a text field.
- Screen reader: one polite live region announces progress at most every 5 s, completion, cancellation, errors and keyboard selection ("Showing: Vampire, README.md line 14"). Counters are not announced.
- The fade on text that is no longer on the page plays once when a comparison opens, and not at all with reduced motion set.
- 320 px wide and 200% zoom: no sideways scrolling of page content; long URLs wrap.
- Five-second test: show the landing page to someone new for five seconds, then ask what the tool does.
- First-row timing (Requirement 3.9): on a warm deployment, scan a repository with at most 50 scannable files and time from pressing Scan to the first decided ledger row. The target is under 10 s.
