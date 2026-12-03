# Implementation Tasks: Then and Now (`apps/web`)

Every task writes its tests first, watches them fail, then implements. All tests run offline with no new test dependency. Tasks inside one numbered group touch different files and can run in parallel once the earlier groups are done, unless a task names a dependency. Requirement numbers refer to `requirements.md`; property numbers refer to `design.md`, Correctness properties. Paths are relative to `apps/web/` unless they start at the repo root.

Prerequisite: the core public API in design.md (Core API used) and items 1–2 of Core changes needed are available from `packages/core`. Group 9 also needs `.kiro/specs/unbreakable-links/` and its core exports (Core changes needed, item 8).

## 1. Scaffold

- [x] 1.1 Create the `apps/web` package
  - Files: `package.json`, `next.config.ts`, `tsconfig.json`, `vitest.config.ts`, `postcss.config.mjs`, `app/layout.tsx`, `app/globals.css`, `lib/config.ts`, `tests/smoke.test.ts`; confirm the root `pnpm-workspace.yaml` includes `apps/*` (edit only if missing)
  - Test first: smoke test imports `@link-necromancer/core` and `lib/config.ts` and checks `WEB_CONFIG.seance.maxLinks === 25` and the `LIMITS` values from design
  - Dependencies limited to design.md, Dependencies; `typecheck`, `lint`, `test` scripts match the other packages
  - Requirements: 20.1, 20.4

- [x] 1.2 Ban HTML injection — root `eslint.config.js` (add an `apps/web/**` block only), `tests/lint/no-html-injection.test.ts`, `tests/lint/fixtures/bad.tsx`
  - Test first: ESLint on the fixture reports `dangerouslySetInnerHTML`, `innerHTML =` and `outerHTML =`
  - Requirements: 11.3

- [x] 1.3 Bundle fonts — `app/fonts/` (Source Serif 4 400, 400 italic, 600; IBM Plex Sans 400, 600; Latin woff2; both OFL texts), `app/fonts.ts`, `tests/fonts.test.ts`
  - Test first: every file referenced by `app/fonts.ts` exists, each family has its licence text, total woff2 size under 200 KB
  - Requirements: 15.3

## 2. Pure library modules

- [x] 2.1 Repo URL parser — `lib/repo-url.ts`, `tests/repo-url.test.ts`
  - Test first: property 17; accepted forms (`.git`, trailing `/`, `/tree/...`, `www.`, `http`) and rejected ones (other hosts, gist, `..`, over-long names, userinfo, ports)
  - Requirements: 1.4, 1.5, 2.1

- [x] 2.2 Server config, key derivation and tokens — `lib/server-config.ts`, `lib/scan-token.ts`, `tests/server-config.test.ts`, `tests/scan-token.test.ts`
  - Test first: properties 14 and 15; HKDF labels `scan-token/v1` and `target-tag/v1`; secret of 31 characters counts as missing; message names only missing variables; constant-time tag compare; tag binds key, URL and `linkedAt`
  - Requirements: 10.3, 19.1, 19.2, 19.4, 19.5

- [x] 2.3 Rate limiter — `lib/rate-limit.ts`, `tests/rate-limit.test.ts`
  - Test first: property 16; key cap of 10,000 evicts oldest; injected clock
  - Requirements: 10.1, 10.2

- [x] 2.4 Wire codec and API types — `lib/wire.ts`, `lib/api-types.ts`, `tests/wire.test.ts`
  - Test first: property 20 with a fast-check `Finding` arbitrary; `findingKey` matches core keying
  - Requirements: 3.3, 7.4

- [x] 2.5 NDJSON reader — `lib/scan/ndjson.ts`, `tests/scan/ndjson.test.ts`
  - Test first: property 21; blank lines ignored; a line over 4 MB errors
  - Requirements: 3.3

- [x] 2.6 Batcher — `lib/scan/batches.ts`, `tests/scan/batches.test.ts`
  - Test first: property 1
  - Requirements: 3.1

- [x] 2.7 Safe links and reason labels — `lib/ui/safe-href.ts`, `lib/ui/reasons.ts`, `tests/ui/safe-href.test.ts`, `tests/ui/reasons.test.ts`
  - Test first: property 18; every `ReasonCode` has exactly one label (`Record<ReasonCode, string>` plus runtime check)
  - Requirements: 4.1, 11.4

- [x] 2.8 Theme tokens and run styles — `app/theme.css`, `app/globals.css` (import line only), `tests/theme.test.ts`
  - Test first: property 23, parsing `--color-*` values from `theme.css` and computing WCAG ratios for every pair in the design table; type scale tokens present; the `fade-to-gone` animation appears only inside `@media (prefers-reduced-motion: no-preference)` and no other `animation` or `transition` declaration exists in `theme.css` or `globals.css`
  - Requirements: 15.2, 15.5, 16.1, 16.2, 20.3

- [x] 2.9 Request guard and errors — `lib/http/guard.ts`, `lib/http/errors.ts`, `tests/http/guard.test.ts`
  - Test first: 405, 415, 403 on foreign `Origin`, 400 on oversize body, 503 `misconfigured` with the server-config message before any other check, client IP order, `{ code, message }` with input cut to 200 characters, `Cache-Control: no-store`
  - Requirements: 10.4–10.6, 10.8, 10.9, 19.2

- [x] 2.10 Focus and shortcut logic — `lib/ui/focus.ts`, `lib/ui/shortcuts.ts`, `tests/ui/focus.test.ts`, `tests/ui/shortcuts.test.ts`
  - Test first: `nextRowIndex` for Up, Down, Home, End at both ends; `rowAfterFilter` keeps or moves the selection when filters change; `restoreTarget` returns the opener row; shortcuts ignored in text fields
  - Requirements: 17.3, 17.4, 18.2

- [x] 2.11 Vocabulary guard — `tests/vocabulary.test.ts`, `tests/fixtures/vocabulary/bad.tsx`
  - Test first: property 24; the scanner flags the fixture, then passes on `app/`, `components/`, `lib/`
  - Requirements: 15.1

## 3. Then-and-now model

- [x] 3.1 Alignment — `lib/compare/align.ts`, `tests/compare/align.test.ts`
  - Test first: property 9; absorption of ≤ 2-word `same` runs; `too-different` over 60,000 characters and when `diff` gives up
  - Requirements: 5.3, 5.4

- [x] 3.2 Now statements — `lib/compare/now-statement.ts`, `tests/compare/now-statement.test.ts`
  - Test first: property 13; headline table from design for each code; unknown codes never start with "Nothing"; vampire and hostile hosts carry `href: null`
  - Requirements: 5.5, 5.6, 11.7

- [x] 3.3 Date line — `lib/compare/timeline.ts`, `tests/compare/timeline.test.ts`
  - Test first: property 10; "Today" versus "Checked" by provenance; status suffix on a non-200 newest capture; 12% minimum spacing
  - Requirements: 6.1–6.4

- [x] 3.4 Archive facts — `lib/compare/archive-facts.ts`, `tests/compare/archive-facts.test.ts`
  - Test first: property 11; core flag wins when present
  - Requirements: 8.5, 8.6

- [x] 3.5 Unbreakable-links view types — `lib/compare/unbreakable.ts`, `tests/compare/unbreakable.test.ts`
  - Test first: `LockView` shape; until group 9, `lockViewFrom`, `runsCodeLabel` and `coreNoRecord` return `undefined`
  - Requirements: 8.1, 8.4

- [x] 3.6 Comparison builder — `lib/compare/comparison.ts`, `tests/compare/comparison.test.ts` (depends on 3.1–3.5)
  - Test first: sentence with and without a date, commit oid from `commits`; then side `text`, `lock`, `missing` (each `why`); now side `text` only when `showsText` and live text exist; `liveText` dropped for parked and hostile; alignment only when both sides are text; `changedFrom`; unverified flag
  - Requirements: 4.8, 5.1, 5.2, 5.5, 5.7, 5.8, 7.4, 7.7, 11.7

## 4. Port wiring

The DNS, RDAP, Wayback, HTTP and GitHub ports come from core; the web adds only these pieces.

- [x] 4.1 GitHub API fetch and budget — `lib/ports/api-fetch.ts`, `tests/ports/api-fetch.test.ts`
  - Test first: refuses any URL not starting with `https://api.github.com/`; 20 s timeout; records remaining and reset per resource; `isBelowReserve()` true under 500
  - Requirements: 10.7, 11.2

- [x] 4.2 Raw file reads — `lib/ports/raw.ts`, `tests/ports/raw.test.ts`, `fixtures/web/raw/` (repo root)
  - Test first: SHA-pinned, path-encoded URL; refuses other hosts; `guardedFetch` with `maxHops = 0` so a redirect fails; host resolving to a private IP refused; size cap argument honoured
  - Requirements: 2.3, 11.2

- [x] 4.3 Repo, branch and tree — `lib/ports/github-plan.ts`, `tests/ports/github-plan.test.ts`, `fixtures/web/github/` (depends on 4.1)
  - Test first: `private: true` and 404 map to `repo-not-found`; default branch to commit SHA; tree entries keep `size` and mode; `truncated` passed through
  - Requirements: 2.2, 2.3

- [x] 4.4 Batched blame with commits — `lib/ports/blame.ts`, `tests/ports/blame.test.ts`, `fixtures/web/blame/` (depends on 4.1)
  - Test first: one aliased GraphQL query per 10 files; concurrency 3; failed or slow queries mark files without blame; `getLinkedAt` returns the range date or `null`; `commitFor(file, line)` returns the range `oid`
  - Requirements: 2.6, 2.8

- [x] 4.5 Ports bundle — `lib/ports/index.ts`, `tests/ports/index.test.ts` (depends on 4.1–4.4)
  - Test first: `createWebPorts(deps)` builds `Ports` from the core factories with `createGitHubClient({ token, fetch: apiFetch })`; the token never appears in a thrown error message
  - Requirements: 11.1, 11.2, 19.5

- [x] 4.6 Then-only recall and newest capture — `lib/server/then-recall.ts`, `tests/server/then-recall.test.ts`, `fixtures/web/wayback/`
  - Test first: closest 200 capture within 365 days, main text via core `extractMainText`; no capture gives `ran: false`; no live request is made; newest query without filters; empty result gives `status: 'ok'` with no `newest`; error or `RateLimitedError` gives `unavailable`; no `scheduler.run('web.archive.org')` wrapper
  - Requirements: 7.5, 8.5

## 5. Server routes

- [x] 5.1 Plan — `lib/server/plan.ts`, `app/api/plan/route.ts`, `tests/server/plan.test.ts`, `fixtures/web/plan/`
  - Test first: response shape including `commits` and `lock: 'unsupported'`; private and missing repo 404; file selection, order and 300 cap; 1 MB and 30 MB caps; 1,000 target and 5,000 occurrence caps; blame only for files with URLs; earliest `linkedAt`; `hostKey`; tags verify; `necromancer.config.json` in the repo is not read; `github-budget` 503; 3-per-10-min limit; 150 s deadline
  - Requirements: 2.1–2.10, 10.1, 10.5, 10.7

- [x] 5.2 Check — `lib/server/check.ts`, `app/api/check/route.ts`, `tests/server/check.test.ts`, `fixtures/web/check/`
  - Test first: NDJSON event order with `checkedAt`; one `checkUrls` call per target with a shared `Runtime` and séance off; `resurrect` only for fixable verdicts; 120 s `unchecked` and 200 s `fix-timeout` with fake timers; 401 and 400 cases; private-IP link gives `unknown/skipped` with no connection; redirect to `169.254.169.254` rejected; abort stops outbound calls on the `MockAgent`
  - Requirements: 3.2–3.5, 10.2–10.4, 11.1, 12.3

- [x] 5.3 Séance (recall) — `lib/server/seance.ts`, `app/api/seance/route.ts`, `tests/server/seance.test.ts`, `fixtures/web/wayback/` (shared with the then-recall tests; CDX rows are inline) (depends on 4.6)
  - Test first: tag binds URL and date; `want=both` calls `runSeance`, `want=then` calls then-recall only; newest capture in both modes; failure and 60 s deadline give `ran: false` with `archive-unavailable`; rate limit; abort propagates
  - Requirements: 7.5, 7.6, 10.2, 10.3, 12.3

- [x] 5.4 Security headers — `proxy.ts` (Next.js 16 name for `middleware.ts`), `tests/proxy.test.ts`
  - Test first: CSP directives including `font-src 'self'`, nonce per request; `Referrer-Policy`, `X-Content-Type-Options`, `Permissions-Policy`
  - Requirements: 11.6

- [x] 5.5 Startup warning — `instrumentation.ts`, `tests/instrumentation.test.ts`
  - Test first: one `console.warn` naming the missing variable when scans are off, none when configured, no secret value in the output
  - Requirements: 19.4

## 6. Browser scan logic

- [x] 6.1 State and selectors — `lib/scan/state.ts`, `lib/scan/selectors.ts`, `tests/scan/state.test.ts`, `tests/scan/selectors.test.ts`
  - Test first: properties 2, 3, 5, 6, 7; `RecallDone` uses core `applySeance` and sets `previousVerdict`; `Selected` wins over auto-selection; all-alive selects the oldest `linkedAt`; filters and `link` to and from the query string
  - Requirements: 3.8, 4.2–4.7, 7.4, 13.3, 13.7, 14.3

- [x] 6.2 Recall queue — `lib/scan/recall-queue.ts`, `tests/scan/recall-queue.test.ts` (depends on 6.1)
  - Test first: property 8; ineligible without `linkedAt`; selected key outside the budget
  - Requirements: 7.1–7.3

- [x] 6.3 API client and controller — `lib/scan/api-client.ts`, `lib/scan/controller.ts`, `tests/scan/controller.test.ts` (depends on 6.1, 6.2)
  - Test first: property 22; batches one at a time; retry with 2 s and 4 s waits then `request-failed`; one re-batch of `time-limit` keys; recalls one at a time with 60 s timeout; a selection during the check pass recalls between batches; Resume sends only remaining keys
  - Requirements: 3.1, 3.6, 3.7, 7.1, 7.3, 7.6, 12.2, 12.5

- [x] 6.4 Demo and saved result — `lib/scan/demo.ts`, `demo/saved-scan.json`, `scripts/save-demo.ts`, `tests/scan/demo.test.ts` (depends on 6.1, 3.6)
  - Test first: `validateSavedScan` accepts the file and rejects each missing field; `featuredKey` exists and has archive then text; `loadFeatured` returns a saved-provenance comparison; 10 s plan timeout, plan error and 429 load saved; 20 s no-finding offer; 20 s recall fallback uses the saved recall; script exits without `NECRO_LIVE=1`
  - Initial `saved-scan.json` is built from `fixtures/web/` so tests stay offline; regenerate with the script before release
  - Requirements: 13.1–13.5, 13.8

- [x] 6.5 Exports — `lib/scan/export.ts`, `tests/scan/export.test.ts`
  - Test first: four formats through core `formatReport` in ledger order; patch fetches only files with fixes at `commitSha`; filename rules for partial and saved
  - Requirements: 9.1–9.3

## 7. Components

- [x] 7.1 Verdict icons — `components/icons/VerdictIcon.tsx`, `tests/components/icons.test.tsx`
  - Test first: one icon per `Verdict`; `aria-hidden` beside words, `role="img"` with `<title>` standalone; 24 × 24 viewBox, `currentColor`
  - Requirements: 15.6

- [x] 7.2 Ledger — `components/Ledger.tsx`, `components/LedgerRow.tsx`, `tests/components/ledger.test.tsx`
  - Test first: property 19 for rows; fields from 4.1 and fix states; `aria-current` on the selected row; roving `tabindex` markup; vampire URL without `href`; "Runs code" label when present; Unverified and Saved labels; unchecked rows
  - Requirements: 4.1, 4.7, 4.8, 8.4, 11.4, 11.5, 13.7, 17.3

- [x] 7.3 Text side and now statement — `components/TextSide.tsx`, `components/NowStatement.tsx`, `tests/components/text-side.test.tsx`
  - Test first: property 19; `run-gone` and `run-new` classes with hidden "no longer on the page:" and "new:" prefixes; unmarked texts with the too-different note; 20,000-character cut with a `<details>` "Show all"; lock side shows fields and the fingerprint sentence and no passages (property 12); missing-side copy for each `why`, including "No record that this page ever existed."
  - Requirements: 5.2–5.7, 5.9, 8.1, 8.2, 8.5, 15.7, 16.1

- [x] 7.4 Date line and evidence — `components/DateLine.tsx`, `components/EvidenceList.tsx`, `tests/components/dateline-evidence.test.tsx`
  - Test first: property 19; `<ol>` of `<time dateTime>` with source text; every `Evidence` field when present; drift with 0.6 and 0.8 marks in text; every fix candidate with source, confidence, auto-apply
  - Requirements: 5.8, 6.3, 6.4

- [x] 7.5 Comparison — `components/Comparison.tsx`, `tests/components/comparison.test.tsx` (depends on 7.1, 7.3, 7.4)
  - Test first: property 4; heading is the sentence; header shows verdict, reason, confidence, runs-code, unverified and "Changed from"; fetching copy with the 2 s pacing note; renders on the server with no client hooks
  - Requirements: 5.1, 7.4, 7.7, 13.7

- [x] 7.6 Header controls — `components/CounterBar.tsx`, `components/Filters.tsx`, `components/Progress.tsx`, `tests/components/header.test.tsx`
  - Test first: counters as `aria-pressed` toggles; one polite live region throttled to 5 s that also announces selection changes; progress bar with no transition classes; filters sheet markup below 640 px
  - Requirements: 4.5, 4.6, 17.5, 17.6, 18.4, 18.5

- [x] 7.7 State notices — `components/StateNotice.tsx`, `tests/components/state-notice.test.tsx`
  - Test first: copy and actions for planning, empty, all-alive, filtered-empty, partial causes with counts (including invalid lock), error, rate-limit countdown, cancelled with Resume, saved banner, scans off
  - Requirements: 12.4, 12.5, 13.6, 14.1–14.7

- [x] 7.8 Exports and Action install — `components/ExportMenu.tsx`, `components/ActionInstall.tsx`, `tests/components/export-menu.test.tsx`
  - Test first: four formats; unchecked count stated; workflow snippet with copy button; no pull request control
  - Requirements: 9.1, 9.4

- [x] 7.9 Repository form — `components/RepoForm.tsx`, `tests/components/repo-form.test.tsx`
  - Test first: inline error with `aria-describedby`; no request on invalid input; disabled Scan with the server-config message when scans are off
  - Requirements: 1.4, 1.5, 19.3

- [x] 7.10 Shortcut help — `components/ShortcutHelp.tsx`, `tests/components/shortcut-help.test.tsx`
  - Test first: lists every key in design.md, Keyboard
  - Requirements: 17.4

## 8. Pages

- [x] 8.1 Landing — `app/page.tsx`, `app/layout.tsx` (font classes), `tests/pages/landing.test.tsx` (depends on 1.3, 6.4, 7.5, 7.9)
  - Test first: first HTML contains the name and the pitch line exactly as in Requirement 1.3, then the featured comparison, its saved line and "Open the full demo scan" before the form; no other sections; works with scans off; full saved file not in the client bundle (only `loadFeatured` output is passed down)
  - Requirements: 1.1–1.3, 13.2, 15.3, 15.4, 19.3

- [x] 8.2 Scan screen — `components/ScanScreen.tsx`, `app/scan/[owner]/[repo]/page.tsx`, `tests/pages/scan-screen.test.tsx` (depends on groups 6 and 7)
  - Test first: skip link first; ledger before comparison in DOM order; pending rows from the plan; Cancel during work; cancelled summary; phone view switch on `link` with "Back to all links"; stacked classes below 768 px; `Comparison` key includes the open count; `overflow-anchor: auto` on the ledger
  - Requirements: 3.8, 4.3, 12.1, 12.4, 15.8, 16.2, 16.3, 17.1, 17.2, 18.1–18.3

- [x] 8.3 Offline end-to-end — `tests/e2e-offline.test.ts` (depends on group 5 and 8.2)
  - Test first: controller runs plan, check and recall handlers in-process against `fixtures/web/haunted/` and yields one finding per planted verdict, a then-and-now comparison for a drifted page, a now statement for a gone page, a date line with the planted dates, and a valid SARIF export
  - Requirements: 3.1–3.5, 5.1–5.5, 6.1, 7.1–7.5, 9.1, 20.1

## 9. links.lock and runs-code (blocked until unbreakable-links exists)

- [x] 9.1 Core adapter — `lib/compare/unbreakable.ts`, `tests/compare/unbreakable.test.ts`
  - Reconcile names with `.kiro/specs/unbreakable-links/` and the core exports first; record any mismatch in design.md, Core changes needed
  - Test first: `lockViewFrom` maps a core entry and caps strings at 300 characters; `runsCodeLabel` maps each core kind; `coreNoRecord` reads the core flag
  - Requirements: 8.1, 8.3, 8.4, 8.5

- [x] 9.2 Plan reads links.lock — `lib/server/plan.ts`, `tests/server/plan-lock.test.ts`, `fixtures/web/lock/` (depends on 9.1)
  - Test first: lock read at the pinned SHA via `raw.ts`; over 2 MB or invalid gives `lock: 'invalid'` and no entries used; valid lock attaches `LockView` to matching targets; lock "written" date fills `Linked` only when blame has none
  - Requirements: 8.3, 8.7

- [x] 9.3 Fingerprint estimate — `lib/server/seance.ts`, `lib/server/lock-cache.ts`, `tests/server/seance-lock.test.ts` (depends on 9.1)
  - Test first: lock re-read at the token SHA, cached per `sid` (50 max); `lockEstimate` set only when no capture exists and the core comparison runs; never set from a lock the plan marked invalid
  - Requirements: 8.2

## 10. Documentation

- [x] 10.1 Web README — `README.md`
  - Env vars `NECRO_SERVER_SECRET`, `GITHUB_TOKEN`, `NEXT_PUBLIC_DEMO_REPO` with no values; how to generate the secret (`openssl rand -base64 48`), the HKDF derivation and labels, rotation ending open scans, the scans-off message; how to regenerate the saved result; font licences
  - Manual browser checklist: Tab order, ledger arrows, phone focus return, `/`, `[`, `]`, `?`, screen-reader announcements, fade plays once and not with reduced motion, 320 px, 200% zoom, five-second test, first-row timing for Requirement 3.9
  - Requirements: 3.9, 19.1, 19.6, 20.2
