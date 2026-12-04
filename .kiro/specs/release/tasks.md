# Tasks: Release

Tasks run in order unless marked parallel. "Depends on" names tasks in other specs that must be done first. Nothing here pushes, deploys, publishes or uploads; those steps belong to the maintainer.

- [x] 1. Doc path check (parallel with 2)
  - Tests first: `scripts/check-doc-paths.test.mjs` with temporary Markdown and a temporary git repo: a missing path fails with `file:line: path`; a tracked file, a tracked folder, a `:12` suffix and a `#anchor` pass; URLs, commands with spaces and `<placeholders>` are ignored; a missing Evidence commit fails.
  - Implement `scripts/check-doc-paths.mjs` and `scripts/vitest.config.ts`. Add `"scripts/vitest.config.ts"` to the root `vitest.config.ts` projects, `"check:docs"` to root `package.json`, and a `pnpm check:docs` step to `.github/workflows/ci.yml`.
  - Requirements: 5.1, 5.2

- [x] 2. Config for this repository (parallel with 1)
  - Edit `necromancer.config.json` as in design.md. Confirm with `pnpm necro scan --format json` that no file under the excluded globs is read.
  - Depends on: cli-and-action 7, 13, 17.
  - Requirements: 4.4

- [x] 3. `links.lock` for this repository
  - Add root script `"necro": "node packages/cli/dist/bin.js"`. Run `pnpm necro lock`, review every entry, commit `links.lock`. Run `pnpm necro lock --check` and expect exit 0.
  - Depends on: unbreakable-links 10; release 2.
  - Requirements: 4.3

- [x] 4. Own Action on this repository
  - Write `.github/workflows/links.yml` as in design.md. Check with `packages/action/tests/readme.test.ts` rules: no `${{` inside `run:`, no `pull_request_target`.
  - Depends on: cli-and-action 29, 30, 33; unbreakable-links 11; release 3.
  - Requirements: 4.5

- [x] 5. Markdown save hook
  - First, find the saved path field: point the hook at a script that prints its stdin, save `README.md` once in Kiro, and read which field holds the path. Use that field only.
  - Tests first: `scripts/hooks/check-md-links.test.mjs`. Missing build prints the skip notice and exits 0. No path or a path outside the workspace exits 0. A fake CLI that sleeps is killed at 25 s and exits 0. A fake CLI that exits 1 still gives exit 0. No file is written. The hook JSON parses and its matcher accepts `README.md`, `docs/x.md`, `docs\x.md`, `packages/cli/README.md` and rejects `docs/a/x.md`, `.kiro/specs/a/tasks.md`, `x.ts`.
  - Implement `scripts/hooks/check-md-links.mjs` and `.kiro/hooks/check-links-on-md-save.json`. Save `README.md` in Kiro on Windows and on Linux or macOS and confirm the output appears.
  - Depends on: cli-and-action 13, 17.
  - Requirements: 4.2

- [x] 6. Workspace MCP config
  - Write `.kiro/settings/mcp.json` as in design.md. In a Kiro session in this workspace, after `pnpm build`, call `check_link` once and record the result. If the server does not start because Kiro starts MCP servers outside the workspace root, switch to the fallback in design.md and repeat. Confirm the file holds no `ghp_` or `github_pat_` string, no token value and no absolute path.
  - Depends on: mcp-and-power 17, 18.
  - Requirements: 4.1

- [x] 7. Picture
  - Capture `docs/images/then-and-now.png` as in design.md. Record the address or command, date and commit for the caption.
  - Depends on: web-graveyard 6.4, 8.1, 8.2.
  - Requirements: 1.2

- [x] 8. CLI release tarball
  - Tests first: `scripts/pack-cli.test.mjs` runs `pnpm pack:cli`, then checks the tarball's `package.json` has no `dependencies`, no `scripts` and no `workspace:` string. It copies the tarball to a new empty folder under `os.tmpdir()`, outside the repository, and runs `npx --yes <absolute tarball path> check https://example.invalid/` there with `npm_config_offline=true`; it expects a finding line with `unknown/skipped`.
  - Implement `scripts/pack-cli.mjs` and root script `"pack:cli"` as in design.md. Nothing is uploaded.
  - Depends on: cli-and-action 15, 17.
  - Requirements: 1.3

- [x] 9. Accuracy script
  - Tests first: `tools/accuracy/tests/` with mock ports: the rates come out right for a small hand-made list and result set; an entry with a malformed `expected` value is rejected.
  - Implement the private workspace package `@link-necromancer/accuracy` in `tools/accuracy/` as in design.md. The maintainer writes and confirms `links.json` by hand and runs the script once.
  - Depends on: core-engine 18, 19.
  - Requirements: 2.1, 2.4

- [x] 10. Measured results
  - Run the census and copy its Markdown snippet. Copy the accuracy figures from a real run of task 9. For any figure without a real run, write the `tech.md` value labelled "Target".
  - Depends on: unbreakable-links 13, 14, 15; release 9.
  - Requirements: 2.1–2.4

- [x] 11. README
  - Rewrite `README.md` in the outline order of design.md. Include the command only if the release exists and `npx --yes <tarball-url> check <showcase-url> --linked-at 2017-09-20` works in an empty folder on a machine with only Node 24. Run `pnpm check:docs`.
  - Depends on: cli-and-action 34; mcp-and-power 19–21; core-engine 20; release 1, 7, 8, 10.
  - Requirements: 1.1–1.7

- [x] 12. docs/AI_USAGE.md (after every task above)
  - Write the table, Defects caught and Who did what from design.md. Each row and defect names an existing path or commit. Confirm no other file except the README line mentions AI use. Run `pnpm check:docs`.
  - Depends on: release 1–11.
  - Requirements: 3.1–3.6, 1.6

- [x] 13. Fresh clone (last)
  - In an empty folder: `git clone <this repository> .`, then follow only README.md, from "Try it" through "Setup for contributors". Stop at the first step that fails and fix the README or the code it describes.
  - Pass when a command from the README prints a finding with a verdict other than `alive` or `unknown`. Record date, operating system, Node and pnpm versions, commit and the finding line in the commit message of any fix, or in the task notes when none is needed.
  - Depends on: release 1–12.
  - Requirements: 6.1
  - Done on 2026-12-04, Windows 11, Node 24.12.0, pnpm 12.23.0, commit fe13746: `VAMPIRE README.md:10:28 https://coolstuff.org/`.
