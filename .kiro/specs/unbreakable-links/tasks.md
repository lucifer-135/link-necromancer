# Tasks: Unbreakable Links

Each task writes its tests first, watches them fail, then implements. Tasks in the same group touch different files and can run in parallel. "Blocked by Cn" refers to the Core changes needed section of `design.md`. Those changes belong to the core-engine spec, and a task waits until its change has landed.

Prerequisites: core public API implemented as designed. `packages/cli`, `packages/action` and `packages/mcp` exist per their specs.

## Group A: pure core modules (parallel)

- [x] 1. Lock types and MinHash
  - Tests first: `packages/core/tests/lock-minhash.test.ts`. Unit cases: empty/empty = 1, empty/non-empty = 0, identical = 1, sketch length 684, `decodeSketch` rejects wrong length. fast-check property 5 (fixed seed, `numRuns: 300`, tolerance 0.15, symmetry, range).
  - Implement `packages/core/src/lock/types.ts` and `packages/core/src/lock/minhash.ts` (FNV-1a, double hashing, `fmix32`, `btoa`/`atob`). Reuse `shingles` from `src/seance/shingle.ts`, and import no Node built-ins.
  - Requirements: 1.2, 3.1

- [x] 2. Code-run detector
  - Tests first: `packages/core/tests/exec-detect.test.ts`. One positive and one near-miss per pattern row, PowerShell forms, `\`/`` ` ``/`^` continuations, inline code, `uses:` with path and quotes, `./` and `docker://` skipped, route names and invalid owners rejected. fast-check property 8 (offsets).
  - Implement `packages/core/src/exec/types.ts`, `shell.ts`, `workflow.ts`, `github-owner.ts`. Lexical only, with no `eval`, `Function` or child process.
  - Requirements: 7.1–7.6, 8.4

## Group B: lock logic (after 1; parallel within the group)

- [x] 3. Serialize and validate
  - Tests first: `packages/core/tests/lock-validate.test.ts`. Hostile locks are built inline in the test, so each case shows the exact bytes it feeds to `parseLock` (no fixture files): oversize, 10 001 entries, non-canonical key, credentials in key, `__proto__` key, unknown field, version 2, bad date, title with a bidi character, 683-character sketch, snapshot URL for another key, duplicate key. Each throws `LockError` with the expected `path` and `rule`. fast-check properties 1, 2 and 6.
  - Implement `packages/core/src/lock/serialize.ts` and `packages/core/src/lock/validate.ts`.
  - Requirements: 2.1, 2.3, 2.4, 6.1–6.4

- [x] 4. Merge, update and check
  - Tests first: `packages/core/tests/lock-merge.test.ts`. Fill-only merge, pruning with and without `paths`, `'not-queried'` snapshot kept, `updateLock` replacing fields and reporting failures, `checkLock` for missing, unused, not-canonical and absent file. fast-check properties 3 and 4.
  - Implement `packages/core/src/lock/merge.ts` and `packages/core/src/lock/check.ts`.
  - Requirements: 1.5, 1.6, 2.2, 4.1, 4.3–4.6

## Group C: lock network and scan integration

- [x] 5. Page observation
  - Tests first: `packages/core/tests/lock-observe.test.ts` with `MockAgent` and the Wayback mock. A 200 HTML page gives a fingerprint and a sanitised title. 404, 403, `application/pdf` and an SSRF-blocked host give nulls. `archive: false` makes no CDX call. A CDX error gives `'not-queried'`. The asserted request log contains no page text written anywhere.
  - Implement `packages/core/src/lock/observe.ts` and `packages/core/src/lock/reference.ts`.
  - Blocked by C8, C11 (or its fallback).
  - Requirements: 1.2–1.4, 1.7, 1.8

- [x] 6. Lock drift in scan (core-engine change C7, tracked here for its tests)
  - Tests first: `packages/core/tests/lock-scan.test.ts`. A fingerprinted entry with a changed live page gives `zombie/content-drift` with `evidence.reference.source = 'links.lock'` and no CDX call. A null fingerprint falls back to the séance. Lock drift ≥ 0.8 verifies `domain-reregistered`. A lock-only URL is never requested (property 7).
  - Blocked by C7.
  - Requirements: 3.1–3.6, 6.6

## Group D: classifier and reports (after 2; each blocked by its core change)

- [x] 7. namespace-available
  - Tests first: `packages/core/tests/namespace-available.test.ts` with GitHub owner fixtures in `fixtures/unbreakable-links/github/`. 404 plus a missing owner gives `vampire/namespace-available`, 0.6, unverified. A 403 or 429 owner lookup gives no candidate. A redirect to a new owner with the old owner missing gives the candidate. One lookup per owner. Only GET requests.
  - Blocked by C1, C4, C5.
  - Requirements: 8.1–8.3, 8.5, 8.6

- [x] 8. Code-running ordering and fix rules
  - Tests first: `packages/core/tests/runs-code-report.test.ts`. Property 9 over all four core formatters, property 10 over `applyFixes`, `autoApply: false` on every candidate, the `Runs code` label in Markdown and SARIF properties.
  - Blocked by C2, C3, C10.
  - Requirements: 9.1–9.3

- [x] 9. Missing history
  - Tests first: `packages/core/tests/archive-history.test.ts`. Property 11 over CDX outcomes (`[]`, captures, `RateLimitedError`, 5xx, timeout, abort). Budget cap and code-running-first order. No query for alive, wanderer or unknown, or when `seance.enabled` is false. Wording test over all summary strings (no `invented`, `fabricated`, `hallucinat`, `fake`).
  - Blocked by C6.
  - Requirements: 10.1–10.4

## Group E: surfaces (parallel; each touches only its own package)

- [x] 10. `necro lock` command
  - Tests first: `packages/cli/tests/lock.test.ts`. A temp git repo runs `necro lock` twice and asserts identical bytes with no second write. Also covered: `--check` exit 0/1 for each problem with no network (`disableNetConnect`), `--update`, `--update <url>` unknown URL → exit 2, failed update → exit 1, `--check --update` → exit 2, hostile lock → exit 2 before any request.
  - Implement `packages/cli/src/commands/lock.ts`. Edit `packages/cli/src/args.ts` and `packages/cli/src/main.ts`. Load `links.lock` into `scan`/`fix`/`check` in `packages/cli/src/commands/prepare.ts`. Add `.github/workflows/*.{yml,yaml}` to `DEFAULT_INCLUDE` in `packages/cli/src/repo/config-file.ts`. Show `Runs code` and the history sentence in `packages/cli/src/pretty.ts`.
  - After 3, 4, 5.
  - Requirements: 1.1, 1.6, 1.7, 2.2, 4.1–4.6, 6.5, 6.7, 7.2, 9.1, 9.2, 10.2

- [x] 11. Action: base-branch lock
  - Tests first: `packages/action/tests/lock.test.ts`. Base and head locks differ, and drift uses the base fingerprint. The comment lists changed entries through the Sanitizer. `lock-check: true` fails on a missing entry. No base lock gives the séance. Oversize base blob → exit 2.
  - Implement `packages/action/src/modes/lock.ts`. Edit `packages/action/src/modes/pr.ts`, `packages/action/src/render/pr-comment.ts`, `packages/action/src/render/resurrection-body.ts` (code-running first in the review list) and `packages/action/action.yml` (input `lock-check`). Mirror the `repo/config-file.ts` include change.
  - After 3, 4.
  - Requirements: 5.1–5.4, 6.5, 6.7, 9.1, 9.2, 9.4

- [x] 12. MCP and Power
  - Tests first: `packages/mcp/tests/archive-history.test.ts`. `check_link` returns `archiveHistory: 'never-captured'` and the summary ends with the sentence. A failed CDX query leaves the field unset. `scan_path` lists code-running findings first.
  - Edit `packages/mcp/src/output/types.ts`, `output/report.ts`, `output/summaries.ts`, `tools/schemas.ts` (output schema). Add the rule from design to `powers/link-necromancer/skills/verify-sources/SKILL.md`.
  - After 9.
  - Requirements: 9.1, 10.2, 10.5

## Group F: census (independent of Groups C–E except core exports)

- [x] 13. Census input, sampling and clone
  - Tests first: `tools/census/tests/input.test.ts` (bad slugs, duplicates, oversize, `method` containing a slug), `sample.test.ts` (deterministic, cap 100), `clone.test.ts` (exact args, env without tokens, `shell: false`, fake `execFile`).
  - Create `tools/census/package.json`, `tsconfig.json`, `vitest.config.ts`, `src/input.ts`, `src/sample.ts`, `src/clone.ts`. Add `tools/*` to `pnpm-workspace.yaml` and `tools/census/.census/` to `.gitignore` (both shared root files; one line each).
  - Requirements: 11.1–11.4, 12.2

- [x] 14. Census run, state and resume
  - Tests first: `tools/census/tests/run.test.ts`. Local bare repos through `base`, core mock ports, file and size caps, a failed clone recorded and skipped, clone directories deleted, an interrupted run resumed without rescanning, a changed input digest forcing a rescan, the repo's `necromancer.config.json` ignored.
  - Implement `tools/census/src/run.ts`, `src/state.ts`, `src/main.ts`.
  - After 13. Blocked by C9 exports.
  - Requirements: 11.3, 11.5–11.8

- [x] 15. Census aggregate and publish
  - Tests first: `tools/census/tests/publish.test.ts`. fast-check properties 12 and 13. All methodology and limit fields present. The Markdown numbers equal the JSON numbers.
  - Implement `tools/census/src/aggregate.ts` and `tools/census/src/publish.ts`. Commit `tools/census/repos.json` with the method and selection date and no results; `out/` is written by a real run, not by this task.
  - After 13.
  - Requirements: 12.1–12.5

## Group G: fixtures and demo

- [x] 16. Demo link and shared fixtures
  - Add `fixtures/unbreakable-links/cdx/` (empty and error responses) and `fixtures/unbreakable-links/github/` (owner 200, 404, 403). Under `examples/haunted-docs/`, add one `curl … | sh` link to a real, maintained project's own installer, with its recorded responses; it shows the `Runs code` label and stays safe to copy. The `vampire/namespace-available` case stays in offline fixtures with mocked ports only (core-engine task 19), because the demo is published and a missing owner name could be registered by anyone. Extend the haunted-docs expectation test to assert `Runs code: pipe-to-shell` and that code-running links come first in the report. Add one `uses:` line in a workflow fixture and a `<script src>` to assert extraction end to end (C2).
  - After 2, 7, 8.
  - Requirements: 7.1, 7.2, 7.4, 8.2, 9.1

## Hand-off: web

- [x] 17. Send the "Then-and-now data" table in `design.md` to the web-graveyard spec owner. This task edits no file.
  - Requirements: 13.1, 13.2
