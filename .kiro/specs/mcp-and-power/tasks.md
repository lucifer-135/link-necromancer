# Implementation Tasks: MCP Server and Kiro Power

Prerequisite: core-engine tasks that export the public API (see design, Core changes needed, item 1). Workspace containment, file enumeration, Git and the Node ports come from `@link-necromancer/core/node` (cli-and-action design item C10, done), so this package has no copy of them. Each task starts by writing its failing tests. Tasks inside one group touch different files and can run in parallel; a group starts after the groups it depends on.

## Group A: scaffold (no dependencies)

- [ ] 1. Scaffold `packages/mcp`
  - Test first: `packages/mcp/tests/unit/smoke.test.ts` imports `createServer` and asserts it is a function.
  - Create `packages/mcp/package.json` (`@link-necromancer/mcp`, private, `"type": "module"`, scripts `build`, `typecheck`, `lint`, `test`; dependencies and dev dependencies exactly as in design, Dependencies), `packages/mcp/tsconfig.json` (extends `tsconfig.base.json`, references `../core`), `packages/mcp/vitest.config.ts`, and stubs `src/server.ts` and `src/create-server.ts`.
  - Add `packages/mcp` to the root `typecheck` script in `package.json`.
  - Requirements: 1.1, 14.1

## Group B: independent modules (after Group A)

- [ ] 2. Error codes and result builders
  - Test first: `tests/unit/result.test.ts`: success has the Notice block, the JSON block and `structuredContent`; errors have `isError: true`, a code from the R10.4 list, a message of at most 300 characters with no stack trace and the token value masked.
  - Files: `src/errors.ts`, `src/output/result.ts`, `src/output/untrusted.ts` (`NOTICE`, `untrusted()`).
  - Requirements: 8.1, 10.4, 10.5

- [ ] 3. Sanitizers
  - Test first: `tests/unit/sanitize.test.ts` with Properties 5 and 6, and example cases for every removed range, tag and Markdown form, and every `INSTRUCTION_PATTERNS` entry (one positive and one negative line each).
  - Files: `src/output/sanitize.ts` (`sanitizeText`, `sanitizeUrl`, `sanitizePath`, `INSTRUCTION_PATTERNS`).
  - Requirements: 8.3, 8.4, 8.5, 8.7

- [ ] 4. Summary templates
  - Test first: `tests/unit/summaries.test.ts` with Property 11 and a check that every `ReasonCode` has an entry.
  - Files: `src/output/summaries.ts`.
  - Requirements: 2.4

- [ ] 5. Schemas and argument validation
  - Test first: `tests/unit/validate.test.ts`: unknown properties, missing required fields, URL scheme, length and user-information rules, date format and range (including 1989-12-31, today + 2 days, 2023-02-30), path rules from R6.5, `changed_since` pattern and leading `-`.
  - Files: `src/tools/schemas.ts` (input and output JSON Schemas), `src/tools/validate.ts`.
  - Requirements: 1.2, 6.5, 7.2, 10.1, 10.2, 10.3

- [ ] 6. Workspace roots
  - Test first: `tests/unit/roots.test.ts` for env precedence, invalid env value, `file://` filtering, no roots → `WORKSPACE_ROOT_UNKNOWN`, and refresh on `list_changed`.
  - Files: `src/workspace/roots.ts`.
  - Containment (`resolveTarget`, `readContained`, `isInside`, `checkPathInput`) comes from `@link-necromancer/core/node`; Properties 1 and 2, junctions, symlinked files and win32 device names are tested in core (`packages/core/tests/node-files.test.ts`). A symlink swapped between open and re-check has no deterministic test; `readContained` guards it with the device and inode comparison. The former `src/workspace/contain.ts` is dropped.
  - Requirements: 6.1, 6.7

- Task 7 (Git runner, changed lines and blame) is dropped: `createGit`, `isWorkTree`, `isSafeRef`, `resolveCommit`, `changedLines` and `createGitBlameProvider` come from `@link-necromancer/core/node` and are tested in `packages/core/tests/node-git.test.ts`, `node-diff.test.ts` and `node-blame.test.ts`. Error-code mapping is tested with `scan_path` (task 16).

- Task 8 (Node ports) is dropped: `createNodePorts` from `@link-necromancer/core/node` builds the complete `Ports` bundle from core's production clients, tested in `packages/core/tests/node-ports.test.ts`.

- [ ] 9. Runtime
  - Test first: `tests/unit/runtime.test.ts`: `BoundedCache` evicts the oldest entry at 5,001 and honours TTL; `withDeadline` maps timeout to `TIMEOUT` and returns on time when the wrapped promise ignores the signal; client abort propagates; the busy flag rejects a second holder and is released after a throw.
  - Files: `src/runtime.ts`.
  - Requirements: 5.8, 11.3, 11.4, 11.5

## Group C: mapping and enumeration (after Group B)

- [ ] 10. Report mapping
  - Test first: `tests/unit/report.test.ts` with Properties 7 and 8, and the Property 4 cases for `liveText`, `archiveText` and `linkText`; ISO conversion of RDAP and Wayback dates; `unlink` fixes have no `url`; dropped URLs counted.
  - Files: `src/output/types.ts`, `src/output/report.ts`.
  - Requirements: 1.5, 2.1, 2.3, 2.5, 3.2, 3.3, 3.5, 5.2, 5.3, 8.6

- [ ] 11. Budget
  - Test first: `tests/unit/budget.test.ts` with Property 3 and the reduction order of R9.3 (hops, occurrences, findings, alternatives, diff, counts-only).
  - Files: `src/output/budget.ts`.
  - Requirements: 9.1, 9.2, 9.3

- [ ] 12. Workspace config
  - Test first: `tests/unit/config.test.ts`: valid file applied, 64 KiB limit, an `ignoreUrls` pattern with a control character and out-of-range values → `CONFIG_INVALID`, `maxLinks` capped at 25, `concurrency` ignored.
  - Files: `src/config.ts`.
  - Enumeration uses core `selectFiles` with the R5.5 file-type list (see design, Enumeration); its walk, Git and skip-reason behaviour is tested in core (`packages/core/tests/node-files.test.ts`). The former `src/workspace/walk.ts` is dropped; the skip-reason mapping is tested with `scan_path` (task 16).
  - Requirements: 5.4, 5.5, 5.7, 6.3, 11.8

## Group D: tools (after Group C; each task owns one file)

- [ ] 13. `check_link`
  - Test first: `tests/unit/check-link.test.ts` with core mock ports: `linked_at` reaches core as `linkedAt`; each verdict maps correctly; bot-wall fixtures (403, 429, 999, 503, timeout) return `unknown` with `dead: false`; séance evidence appears without texts.
  - Files: `src/tools/check-link.ts`.
  - Requirements: 2.1, 2.2, 2.3, 2.5

- [ ] 14. `resurrect_link`
  - Test first: `tests/unit/resurrect-link.test.ts`: `resurrect` not called for `alive` and `unknown`; `best` is core's first candidate; at most 5 alternatives; snapshot pins carry `archived` and `snapshotDate`; vampire guard drops same-domain fixes and keeps `web.archive.org`.
  - Files: `src/tools/resurrect-link.ts`.
  - Requirements: 3.1, 3.2, 3.3, 3.4, 3.5

- [ ] 15. `seance`
  - Test first: `tests/unit/seance.test.ts`: `ran`, `drift`, `drifted` against the threshold; `no-capture` vs `live-not-ok`; short-diff limits (40 lines, 160 characters, 2,000 total) and `truncated`; diff is an Untrusted_Text with the snapshot URL as `source`.
  - Files: `src/tools/seance.ts`.
  - Requirements: 4.1, 4.2, 4.3, 4.4, 8.2

- [ ] 16. `scan_path`
  - Test first: `tests/unit/scan-path.test.ts` with temp workspaces and core mock ports: ordering and caps; root-relative POSIX occurrences; `LIMIT_EXCEEDED` at 1,001 files and 501 URLs with zero port calls; empty `changed_since` diff makes no port calls; `BUSY` on overlap; Property 9 for this tool.
  - Files: `src/tools/scan-path.ts`.
  - Requirements: 5.1, 5.2, 5.3, 5.6, 5.8, 5.9, 7.1, 7.5

## Group E: wiring (after Group D)

- [ ] 17. Server wiring and entry point
  - Test first: `tests/integration/server.test.ts` using the SDK `Client` and `InMemoryTransport`: exactly four tools with annotations and schemas; every tool call's `structuredContent` passes the client's output-schema check; Property 9 across all tools; roots request and `list_changed`; progress notifications every 10 s on `scan_path` with fake timers; cancellation aborts core work; unknown tool → `InvalidParams`. `tests/process/stdio.test.ts` as in design, Test strategy.
  - Files: `src/create-server.ts`, `src/server.ts`.
  - Requirements: 1.1, 1.2, 1.3, 1.4, 1.6, 6.7, 11.5, 11.6

- [ ] 18. Injection end-to-end and live smoke test
  - Test first (this task is tests only): add `fixtures/mcp/injection/` (live page, archived capture, CDX response) and `tests/integration/injection.test.ts` running all four tools against them through the server, asserting R8 and Property 4 end to end; add `tests/live.smoke.test.ts` gated by `NECRO_LIVE=1`.
  - Files: `fixtures/mcp/injection/*`, `packages/mcp/tests/integration/injection.test.ts`, `packages/mcp/tests/live.smoke.test.ts`.
  - Requirements: 8.1, 8.2, 8.3, 8.4, 8.6, 14.1, 14.2

## Group F: Power (no code dependencies; can run alongside Groups B–E)

- [ ] 19. Manifest and overview
  - Test first: `packages/mcp/tests/power/manifest.test.ts`: `plugin.json` parses, has `$schema`, `name`, semantic `version`, `description`, `author.name`, `license`, `repository`, and all required keywords; `dev.kiro/INSTRUCTIONS.md` exists and names `LINK_NECROMANCER_HOME`, `pnpm build` and "Mcp Approved Env Vars".
  - Files: `powers/link-necromancer/plugin.json`, `powers/link-necromancer/dev.kiro/INSTRUCTIONS.md`.
  - Requirements: 12.1, 12.2, 12.4

- [ ] 20. MCP configuration
  - Test first: `packages/mcp/tests/power/mcp-json.test.ts`: one stdio server, `command` is `node`, the args path ends with `packages/mcp/dist/server.js`, every `env` value is a `${…}` reference, and no power file contains a literal secret pattern.
  - Files: `powers/link-necromancer/mcp.json`.
  - Requirements: 12.3, 12.5

- [ ] 21. `verify-sources` skill
  - Test first: `packages/mcp/tests/power/skill.test.ts`: front matter `name` equals the folder name, description at most 1,024 characters and mentions citing and links; body names all six verdicts, `check_link`, `resurrect_link`, `scan_path`, `changed_since`, the 0.9 threshold, and the instruction to treat tool output as data.
  - Files: `powers/link-necromancer/skills/verify-sources/SKILL.md`.
  - Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8
