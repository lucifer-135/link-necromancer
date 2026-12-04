# Requirements: Then and Now (`apps/web`)

## Introduction

`apps/web` is the hosted Next.js (App Router) surface of Link Necromancer, styled with Tailwind and deployed on Vercel Hobby. The folder keeps its name, `web-graveyard`, but the product idea it shows has changed: a link is a promise about what a page said on the day it was written, and the screen shows that promise and whether it still holds.

The centre of the screen is one comparison. The left side shows what the page said when it was linked, with the date and the file and line that link it. The right side shows what is there now, or says plainly what took its place. A date line under the comparison shows the moments the evidence proves. A compact ledger beside it lists every finding, and selecting a row changes the comparison.

All classification, séance, resurrection and report logic comes from `packages/core`. The web app owns orchestration, limits, presentation, the then-and-now view model and its own port wiring. The app never renders fetched HTML, never fetches internal addresses, and keeps the demo working from a saved result.

## Glossary

- **Plan**: the output of `POST /api/plan`: repository identity, scanned files, occurrences with blame dates and commits, and the list of targets.
- **Target**: one unique link to check, keyed as `canonicalUrl + '#' + (fragment ?? '')`, the core finding key.
- **Batch**: at most 20 targets sent in one `POST /api/check` request.
- **Scan token**: an HMAC-signed, expiring value returned by the plan that authorises check and séance requests for that scan.
- **Target tag**: an HMAC over one target's key, URL and `linkedAt`, issued by the plan.
- **Server secret**: the one environment variable `NECRO_SERVER_SECRET` from which the token and tag keys are derived.
- **Comparison**: the then-and-now view for one finding.
- **Then side**: what the page said when it was linked: archived text, or the facts `links.lock` recorded.
- **Now side**: the page text today, or a plain statement of what took its place.
- **Recall**: one `GET /api/seance` request that fetches the then side, and the now side when the page answers 200.
- **Date line**: the row of dated moments under the comparison.
- **Ledger**: the compact list of every finding and unchecked target.
- **Unchecked**: a target the server could not decide before its deadline. It is not a finding and is never counted as dead.
- **Saved result**: a recorded scan of the demo repository committed to the app.
- **Demo repository**: a separate public GitHub repository with one planted link per verdict, named by `NEXT_PUBLIC_DEMO_REPO`.
- **Dead verdicts**: `vampire`, `ghost`, `zombie`.
- **Unbreakable-links data**: the `links.lock` entries, the runs-code label and the no-archive-record fact defined by `.kiro/specs/unbreakable-links/` once that spec and its core exports exist.

## Requirements

### Requirement 1: Landing page

**User Story:** As a first-time visitor or judge, I want to see that I can scan a repository and one real broken promise before I scroll, so that I understand the idea in five seconds.

1. THE landing page `/` SHALL show, in this order: a header line with the name "Link Necromancer" beside the lantern mark and, at the right, "Open the demo scan" (to the saved demo result) and, when `NEXT_PUBLIC_ACTION_REPO` names a valid repository, "Source on GitHub"; the headline; the rest of the pitch; the repository URL field with its "Scan" button and, under it, the line "Try it on" (1.11); the time wipe of the featured link (one real link of a public repository saved in `demo/featured.json`); then the sections of 1.10; then the footer. Everything is rendered on the server, so every text is in the first HTML response and needs no API call.
2. ABOVE the time wipe THE page SHALL show the sentence "`<label>` linked this page on `<d Month yyyy>`." (for the current link, "A popular interview guide on GitHub linked this page on 20 September 2017."), so the page does not name the repository, and below it the address as written, in monospace, as plain text and never as a link.
3. THE pitch SHALL appear once, word for word: the headline "Links die quietly." in Jacquard 24 on two lines ("Links die" / "quietly."), at 168 px from 1280 px wide and 780 px high, 120 px from 768 px wide and 72 px on phones, underlined like a hyperlink (a 7 px underline in the `lamp` colour at 168 px, thinner at the smaller sizes, that skips the letters' descenders), followed by "Link Necromancer shows what the page said when you linked it, and brings it back." THE page SHALL have no other marketing copy and no decorative hero apart from the wall, the light and the figure of 15.13 to 15.16.
4. WHEN the user submits a URL of the form `https://github.com/<owner>/<repo>` (optional trailing `/`, `.git` or `/tree/...` suffix, `http` or `https`, `www.` allowed), THE app SHALL navigate to `/scan/<owner>/<repo>`.
5. IF the submitted value is not a GitHub repository URL, THEN THE app SHALL keep the user on `/`, show an inline error tied to the field with `aria-describedby`, and send no request.
6. THE first screen of the landing page SHALL follow the approved picture: side padding `clamp(20px, 7vw, 110px)` and no narrow centred column; the header, the headline, the pitch at 25 px, the field (540 × 60 px) with its 60 px Scan button, the help line, and one row with the six verdict icons at 72 px with their names; at least `100svh` minus 72 px high, so the first line of the next section shows. AT a 1280 × 800 viewport the row of icons SHALL be visible without scrolling (the gaps close up, not the headline); at 375 × 812, the form SHALL be. No viewport from 320 px SHALL scroll sideways.
7. THE time wipe SHALL be one frame as wide as the page content and at most 1400 px wide, its text growing with it (about 400 px high at 1280 × 800) with two layers of the same size. The then layer is white paper with near-black text in the browser's default serif, set as a page: the archived title when the saved data has one, about 60 words of the archived text cut at the end of a word with an ellipsis, and one line with the archive date. The now layer is dark and shows the plain sentence about what took the page's place and, for a hijacked page, the quote of at most 14 words in large Atkinson Hyperlegible Bold. Each layer sets its text so it can be read with the handle in the middle (then in the left half, now in the right half); the free half of each layer shows its date in large type, hidden from assistive technology.
8. THE handle SHALL cut the layers with `clip-path`: left of it is then, right of it is now. It SHALL be one native range input labelled "Drag through time", usable by mouse, touch and keyboard, with an `aria-valuetext` that names the date each part shows. THE date scale under the frame SHALL belong to the same control (it describes the input) and SHALL list the moments from the saved data: linked, archived (the capture shown on the then side) and checked; it replaces the separate date line on this page. Below 768 px the cut SHALL run across the frame, then above now, so both sides stay readable without zoom, and the input SHALL sit on the scale under the frame.
9. THE featured link SHALL be saved by `scripts/save-featured.ts`, which checks one link of one public repository with the hosted plan, check and recall handlers (including its blame date), reads `GITHUB_TOKEN` from the environment only, works without it while GitHub's anonymous limits allow, and never writes or logs the token.
10. AFTER the time wipe THE page SHALL show, left aligned and each in its own shape (not rows of equal cards): "What happened to the page", the vampire, ghost, zombie and wanderer verdicts, each with its glyph large in its verdict colour and one plain sentence: Vampire, "Somebody else controls this address now, or could buy it today."; Ghost, "The page is gone."; Zombie, "The address still answers, but the page you linked is not there."; Wanderer, "The page moved to a new address."; "It writes the repair", the featured link's fix as a two-line diff (the address as written removed, the archived copy added; both plain text) with the sentence "Nothing else in the file changes."; "Use it where your links are", the command line (`necro scan`), the GitHub Action, and the MCP server with the Kiro Power, one sentence each from the product description and package READMEs, with a link to each folder in the source repository when `NEXT_PUBLIC_ACTION_REPO` is set; and, only when `demo/census.json` exists and holds a published census (`census publish`) with plausible values, four of its totals with the census date and the sample size. THE app SHALL never write that file or show a census number it did not read from it.

11. UNDER the repository field THE page SHALL show "Try it on" followed by one button named `kirodotdev/Kiro` and one link, "the demo scan", to the saved demo scan. WHEN the visitor presses the button, THE page SHALL fill the field with `https://github.com/kirodotdev/Kiro` and start that scan as "Scan" does. WHILE scans are off, THE line SHALL show only "Try it on" and the link.
12. "Scan" SHALL be the one filled button on the landing page while scans are on; the repository button and every link SHALL be quiet, and each SHALL be at least 44 px high.

### Requirement 2: Planning a scan

**User Story:** As a visitor, I want the app to find every link in a public repository with the date and commit that added it, so that each comparison has its "then".

1. WHEN `POST /api/plan` receives `{ repoUrl }`, THE route SHALL parse it with the rules of 1.4 and use only the parsed `owner` and `repo` to call GitHub; it SHALL NOT fetch the submitted string.
2. IF the repository is private, missing, or the GitHub API returns 404, THEN THE route SHALL respond `404` with code `repo-not-found` and the message "Repository not found or not public".
3. THE route SHALL pin the scan to the default branch's commit SHA and read every file at that SHA.
4. THE route SHALL select files with the scannable-file rule (design, Plan route), skip files over 1 MB, and order them README first, then Markdown/MDX, then HTML, then `package.json`, then other text files, each group by path.
5. WHEN more than 300 files qualify, THE route SHALL plan only the first 300 in that order and report the number left out.
6. THE route SHALL extract occurrences with core `extractUrls` and obtain `linkedAt` and the blamed commit through GitHub GraphQL blame, requesting blame only for files that contain at least one URL.
7. WHEN more than 1,000 unique targets are found, THE route SHALL keep the first 1,000 in file order and report the number left out.
8. WHERE blame for a file fails or exceeds its deadline, THE route SHALL leave `linkedAt` and the commit undefined for that file's occurrences and report the file count.
9. THE plan response SHALL include the commit SHA, the occurrences, the blamed commit per `file:line`, one entry per target with its earliest `linkedAt`, a host key (eTLD+1), a target tag, the scan token, and every truncation count from 2.5, 2.7 and 2.8.
10. THE route SHALL NOT read or apply the scanned repository's `necromancer.config.json` in v1.

### Requirement 3: Check pass

**User Story:** As a visitor, I want findings to appear as they are decided, so that I see a useful result within seconds.

1. THE browser SHALL keep up to 4 check batches deciding at once, each with at most 20 targets, and SHALL never have more than 4 undecided targets sharing a host key across the batches in flight. A batch's slot SHALL free as soon as every target in it has its finding or is unchecked, while its request stays open and its fix events keep streaming. A new batch SHALL wait until it can be as large as the remaining targets allow, unless no batch is running. Check and recall requests of one scan open at the same time SHALL never exceed 6 (a browser's connections per origin over HTTP/1.1), or 10 when the page was loaded over HTTP/2 or HTTP/3; one of those places SHALL be kept for the recall of the row on screen (7.3).
2. WHEN `POST /api/check` receives a valid batch, THE route SHALL decide each target with core `checkUrls` (one call per target, all sharing one `Runtime` with a scheduler, an in-memory cache and an abort signal), with séance disabled.
3. THE route SHALL stream newline-delimited JSON, writing each finding with the server time it was decided as soon as it is decided.
4. WHEN a decided finding's verdict is `vampire`, `ghost`, `zombie` or `wanderer`, THE route SHALL run core `resurrect` for it and stream its fix candidates as a separate event.
5. THE route SHALL stop deciding at 120 s and stop resurrection at 200 s after the request starts, then stream the keys of unchecked targets and of fix searches that timed out, and end the stream.
6. WHEN the main pass ends with unchecked targets, THE browser SHALL retry them once in new batches; any still unchecked SHALL be shown as unchecked with the reason "time limit".
7. IF a batch request fails with a network error or `5xx` before its stream ends, THEN THE browser SHALL resend only that batch's undecided targets up to 2 times with 2 s and 4 s waits, then mark them unchecked with the reason "request failed" and continue.
8. WHEN the plan response arrives, THE page SHALL list every target in the ledger as pending before any verdict is known.
9. FOR a repository with at most 50 scannable files on a warm deployment, THE first decided ledger row SHALL appear within 10 s of pressing "Scan", measured by hand as described in the README.
10. WHEN the user selects a row that is still pending, THE browser SHALL move its target to the front of the queue and send it as soon as its host has a free slot and an open-request place is free (3.1), in a request of its own when every batch slot is busy, so its result appears within seconds.
11. THE browser SHALL read every check response to the end of its stream, past the `done` event, and SHALL cancel a response only when the scan is cancelled.

### Requirement 4: Ledger

**User Story:** As a maintainer, I want a compact list of every finding with the worst first, so that I can pick which promise to inspect.

1. EACH ledger row SHALL show the verdict icon and word, the first `file:line` (then "+N more"), the old link, the top proposed fix or its state ("Searching for a fix", "No fix found", "Fix search timed out"), and the confidence as a percentage.
2. THE ledger SHALL start with what needs action: rows ordered by verdict in the order vampire, ghost, zombie, wanderer, unknown, alive; within one verdict, links that run code first; then confidence descending, then first `file:line`. Unchecked targets SHALL sit with `unknown`, and pending targets SHALL come last.
3. WHEN the user selects a row, THE comparison SHALL show that row's finding, and THE selected key SHALL be stored in the query string as `link`.
4. UNTIL the user selects a row, THE comparison SHALL follow the top ledger row whenever it is a decided finding that is not `alive`, so it always shows the most severe finding so far; once the user selects a row, arrivals SHALL NOT change the selection. WHEN a comparison raises a verdict to `vampire` before the user selects a row, THE comparison SHALL show that row and keep it until the user selects one.
5. THE header SHALL show a counter per verdict plus the unchecked count, updated as findings merge; each counter SHALL also toggle a verdict filter on the ledger. THE unchecked counter SHALL be left out while its count is 0 and its filter is off. WHILE a scan runs, the pending count SHALL follow at the end of the row as plain small text. At 1280 px width the counters and the file filter SHALL fit on one row.
6. THE ledger SHALL offer a file filter listing files with at least one finding, with a fixed maximum width so long file names never push the verdict filters onto more rows, and SHALL store verdict and file filters in the query string.
7. THE ledger SHALL count `unknown` and unchecked targets separately from dead verdicts and SHALL never style them with dead-verdict colours or icons.
8. WHEN a finding has `unverified: true`, THE row and the comparison SHALL show "Unverified: the page was not compared with its archived copy".

9. EACH ledger row SHALL set the verdict icon and word in the verdict colour, the old link in monospace at the body size (16 px) in the text colour, and the `file:line` in monospace in the muted colour; rows SHALL be separated by space (at least 20 px above and below the content) and not by borders; the selected row SHALL be filled with the raised surface colour; nothing inside a row SHALL have a border, radius or fill of its own, "Runs code" included; and no row text SHALL contain an arrow.
10. THE six verdict counters SHALL be equal and in one row: a 48 px icon, the number in Jacquard 24 at 48 px in the verdict colour, and the verdict word under them; THE unchecked counter SHALL show a small number (14 px) beside its word. EVERY counter SHALL stay a button with `aria-pressed` that Tab reaches and Enter or Space toggles.

### Requirement 5: Comparison

**User Story:** As a maintainer, I want to see what a page said when it was linked beside what is there now, so that I can trust the verdict at a glance.

1. ABOVE the comparison, THE page SHALL show the verdict icon and word, the reason in plain language, the confidence, and one sentence naming who linked what and when, such as "README.md line 14 linked this page on 12 March 2019 (commit `abc1234`)."
2. THE then side SHALL be labelled "Then" with the archive capture date and SHALL show the archived main text; THE now side SHALL be labelled "Now" with the check date and SHALL show the live main text.
3. WHERE both texts are present, THE comparison SHALL mark passages that are no longer on the page on the then side and passages that are new on the now side, using line style and a text prefix for screen readers as well as colour.
4. IF the texts differ too much to align within the alignment limits, THEN THE comparison SHALL show both texts unmarked with the note "The texts differ throughout; passages are not marked one by one."
5. WHERE the finding has no now text because the page is gone, for sale, parked, redirects to an unrelated site, or could not be read, THE now side SHALL state plainly what took its place and list the evidence behind that statement (design, Now statements).
6. WHERE the reason is an `unknown` code, THE now side SHALL say the page could not be read now, give the cause, and say that this does not mean the page is gone.
7. WHERE no archived copy exists within 365 days of the link date, THE then side SHALL say so; WHERE `linkedAt` is unknown, it SHALL say the date this link was added is unknown so no archived copy can be chosen.
8. BELOW the date line, THE comparison SHALL list every evidence field present on the finding (HTTP status, redirect chain, DNS result, RDAP registration date, SSRF rejection, parking signals, soft-404 probe status and similarity, drift with the 0.6 and 0.8 thresholds) and every fix candidate with its source, confidence and whether it is auto-apply eligible.
9. TEXTS longer than 20,000 characters SHALL show the first 20,000 with "Show all" (the landing page shows its excerpt instead, 1.7).

10. THE then side SHALL be white paper (`paper`) with near-black text (`paper-ink`), the serif face for the archived words, links in the browser blue and the same tokens and padding as the landing wipe (20 px, and from 768 px 40 px sideways and 36 px above and below); THE now side SHALL be the dark ground with the sans face for all of its text and the same padding. FROM 768 px, both sides SHALL be exactly as high as each other and a side with more text SHALL scroll inside that height (at most 70% of the window height). Passages no longer on the page SHALL keep their dashed underline and visually hidden prefix on paper, in `paper-ink` fading to `paper-muted` on `paper-gone-bg`.

### Requirement 6: Date line

**User Story:** As a maintainer, I want the key moments of a link's life on one line, so that I can see when the promise broke.

1. UNDER the comparison, THE page SHALL show a date line with these moments when the evidence holds them: "Linked" (blame date of the earliest occurrence), "Last archived" (newest Wayback capture, with its status when not 200), "Domain changed hands" (RDAP registration date, only when the finding's re-registration signal is set), and the check date ("Today" for live data, "Checked `<date>`" for saved data).
2. THE date line SHALL NOT show a moment whose source value is absent, and SHALL NOT estimate, interpolate or default any date.
3. EACH moment SHALL name its source in text (for example "git blame, commit `abc1234`", "Wayback Machine", "RDAP").
4. THE date line SHALL be an ordered list of `<time>` elements in date order, with spacing proportional to time and moments on the same day merged.

### Requirement 7: Recall queue

**User Story:** As a visitor, I want the then and now texts fetched for the findings that matter, without hammering the Wayback Machine.

1. WHILE the check pass runs, THE browser SHALL send recalls in their own lane beside the checks: one automatic recall at a time, where a comparison can change the verdict first: zombies and findings with a re-registration signal that are not ghosts, then vampires, then ghosts (each group in ledger verdict order, then runs-code, re-registration signal, oldest `linkedAt`, key). Until the check pass ends (including the retry in 3.6) it SHALL take only these groups, and ghosts at most 10 of the 25 automatic recalls, so places remain for zombies decided later; once it ends, the rest of the budget SHALL go in the same order to the waiting zombies and re-registration signals, vampires, ghosts and then any other eligible finding, up to 25 automatic recalls per scan.
2. A finding SHALL be eligible when its target has a `linkedAt`; THE recall SHALL ask for both sides when `evidence.httpStatus` is 200 and for the then side only otherwise.
3. THE row on screen SHALL get its recall first, whether the user selected it or the comparison follows it (4.4): a row the page chose SHALL go in the automatic lane when that lane is free and otherwise in the second lane; a row the user selected SHALL start at once in the second lane, outside the 25-link budget (a recall still running in that lane for a row no longer on screen moves to the automatic lane when it is free). At most 2 recalls of one scan SHALL be in flight.
4. WHEN a both-sides recall returns, THE browser SHALL update the finding with core `applySeance` and re-place the row; when the verdict changes, the row and the comparison SHALL say "Changed from `<old>` after comparing with the archive".
5. THE séance route SHALL run core `runSeance` for both-sides recalls, fetch the closest archived capture within 365 days of `linkedAt` for then-only recalls, and look up the newest capture of the URL for the date line, all through the core Wayback client and all for the address without its `#fragment`, since the archive stores pages, not fragments.
6. IF a recall fails or exceeds 60 s, THEN THE browser SHALL show "Not compared: the archive was slow or unavailable" with "Try again", keep the finding unchanged, and continue the queue.
7. WHILE a recall for the row on screen runs, whoever selected it, THE comparison SHALL say "Fetching the archived copy (archive requests are paced 2 s apart)".

### Requirement 8: links.lock, runs-code and missing history

**User Story:** As a maintainer, I want the screen to use the lockfile and the code-running label when my repository has them, so that pages that were never archived still have a "then".

1. WHERE unbreakable-links data is available and a target has a `links.lock` entry but no archived copy, THE then side SHALL show the facts the entry records (recorded date, page title, final URL, snapshot link when present) and the sentence "links.lock kept a fingerprint of this page, not its text." It SHALL show no page text.
2. WHERE core provides a fingerprint comparison for such a target and the live page answers 200 with HTML or plain text (a parked, error or replaced page included), THE then side SHALL also show the estimated share of text that changed, labelled as an estimate from the fingerprint.
3. WHERE blame gives no `linkedAt` and the lock entry records when the link was written, THE date line SHALL show "Linked" from the lock with the source "links.lock".
4. WHERE an occurrence carries the runs-code label, THE ledger row and the comparison header SHALL show "Runs code" with the kind (for example `curl | sh`, `git clone`, `uses:`), and the row SHALL sort first within its verdict per 4.2.
5. WHEN a finding has a dead verdict and core reports, or a successful Wayback query shows, that the URL has no capture at any time, THE then side SHALL say "No record that this page ever existed." A failed or rate-limited archive query SHALL NOT produce this sentence.
6. THE app SHALL NOT call any link invented, fake or AI-generated.
7. THE plan route SHALL read `links.lock` from the repository root at the pinned SHA, cap it at 2 MB, and validate it with the core validator; an invalid lock SHALL be ignored and reported as a partial cause, never executed or rendered as HTML.

### Requirement 9: Exports and next steps

**User Story:** As a maintainer, I want to take the results away in standard formats, so that I can fix links in my own workflow.

1. THE scan page SHALL export JSON, SARIF, Markdown and unified diff patch, produced by core `formatReport` over the decided findings.
2. WHEN exporting the patch, THE browser SHALL fetch the affected files from `raw.githubusercontent.com` at the plan's commit SHA and pass their bytes as `fileContents`.
3. EXPORT file names SHALL be `necro-<owner>-<repo>-<sha7>` plus `-partial` when the scan is partial and `-saved-<YYYYMMDD>` when the data is saved, plus the format extension.
4. THE scan page SHALL show how to install the GitHub Action with a copyable workflow snippet once the scan has at least one result; v1 SHALL NOT open pull requests.

### Requirement 10: Limits and abuse of the public API

**User Story:** As the operator, I want the public routes to resist abuse, so that the app cannot be used as a free crawler, proxy or GitHub-quota drain.

1. THE plan route SHALL accept at most 3 scans per client IP per 10 minutes and respond `429` with `Retry-After` beyond that.
2. THE check route SHALL accept at most 160 requests and the séance route at most 90 requests per client IP per 10 minutes, responding `429` with `Retry-After` beyond that. The browser's concurrency (3.1, 3.10, 7.3) changes how fast these requests are sent, not how many: a scan of 1,000 targets on many hosts needs about 50 check requests and at most 25 automatic recalls. A repository whose targets mostly share one host needs one request per 4 of them and can reach the check limit; the rest of its targets are then shown as unchecked, never as dead.
3. THE check and séance routes SHALL reject with `401` any request whose scan token is missing, malformed, wrongly signed or older than 30 minutes, and any target whose tag does not verify.
4. THE check route SHALL reject with `400` a body over 32 KB, more than 20 targets, a URL over 2,048 characters, or a `linkedAt` that is not an ISO 8601 date.
5. THE plan route SHALL reject with `400` a body over 2 KB.
6. ALL routes SHALL reject other HTTP methods with `405`, non-JSON request bodies with `415`, and a present `Origin` header that differs from the app origin with `403`.
7. WHEN GitHub reports fewer than 500 remaining REST requests or GraphQL points for the server token, THE plan route SHALL respond `503` with code `github-budget` and a `Retry-After` set from GitHub's reset time.
8. ERROR responses SHALL carry `{ code, message }` only, with no stack traces, upstream bodies, or echoed input over 200 characters.
9. ALL API responses SHALL send `Cache-Control: no-store`.

### Requirement 11: SSRF and content safety

**User Story:** As the operator, I want the hosted app to fetch only public addresses and never run scanned content, so that a hostile repository cannot reach internal systems or attack visitors.

1. EVERY link fetch SHALL go through core `guardedFetch` via the core production `HttpClient`, so the SSRF guard runs before each connection and redirect hop.
2. THE app SHALL use the core production DNS, RDAP, Wayback and HTTP port implementations; raw file reads SHALL go through core `guardedFetch` to `https://raw.githubusercontent.com` only, without following redirects; GitHub API calls SHALL go only to `https://api.github.com`.
3. THE app SHALL render page text, link text, lock fields, file paths and diff content as text nodes only; no code path SHALL use `dangerouslySetInnerHTML` or insert HTML strings.
4. THE app SHALL render an `href` only for a parsed `http:` or `https:` URL, and SHALL NOT render a clickable link to any URL whose finding verdict is `vampire` (the old address, every redirect hop and the page that took its place) or to the final host of a `hostile-redirect`, on any page including the landing page; those are shown as text with a copy button. The archived copy on `web.archive.org` stays a link.
5. EXTERNAL links SHALL use `rel="noopener noreferrer nofollow"` and `target="_blank"`.
6. THE app SHALL send a Content Security Policy that allows scripts only from self with a per-request nonce, `connect-src` only to self and `https://raw.githubusercontent.com`, `font-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`, plus `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff`.
7. THE now side SHALL NOT show the text of a parked or hostile page; it SHALL show the statement and evidence only. The one exception: for `page-hijacked`, unless the category is `adult`, THE now side SHALL quote the first words of the live page after the statement, in quotation marks, as plain text with control and format characters removed, cut at a word, at most 14 words and 120 characters, never as a link.

### Requirement 12: Cancelling a scan

**User Story:** As a visitor, I want to stop a scan, so that I do not waste my limit or the server's time.

1. THE scan page SHALL show "Cancel scan" while the plan, check pass or recall queue is running.
2. WHEN the user cancels, navigates away, or starts another scan, THE browser SHALL abort every in-flight request and send no further requests for that scan.
3. WHEN a route's request is aborted, THE route SHALL abort the core `Runtime.signal` it passed to core so outbound fetches stop.
4. AFTER cancelling, THE page SHALL keep every decided finding and fetched comparison, show "Cancelled: N of M links checked", and keep exports available as partial.
5. WHILE the scan token has not expired, THE cancelled scan SHALL offer "Resume", which sends only the remaining targets and does not count as a new scan.

### Requirement 13: Demo and saved result

**User Story:** As a first-time visitor, I want the demo to work even when GitHub or the Wayback Machine is slow, and to know when I am looking at saved data.

1. THE app SHALL ship a saved result for the demo repository containing the plan, every finding, the recall results for the links that had one, the `featuredKey`, the date recorded and the commit SHA scanned.
2. THE `featuredKey` SHALL name a finding whose then side is archived text and whose comparison shows marked changes or a now statement.
3. WHEN the demo scan's plan has not responded within 10 s, fails, or is rate limited, THE browser SHALL show the saved result.
4. WHEN no live finding has rendered within 20 s of the demo plan response, THE browser SHALL offer "Show saved result" without stopping the live scan.
5. WHEN a demo recall fails or exceeds 20 s and the saved result holds one for that key, THE browser SHALL use the saved recall.
6. WHILE saved data is on the scan page, THE page SHALL show one box: "Saved result from `<date>`, commit `<sha7>`. Live data was slow or unavailable.", the reason the live scan stopped when it did (its error message, or the limit hit with its countdown) inside the same box, and one action (an outline button): "Try live again", or "Scan another repository" when the live repository was not found or the URL is not a repository. No separate error or rate-limit box SHALL show beside it.
7. EVERY ledger row, comparison and export built from saved data SHALL carry a visible "Saved `<date>`" label.
8. SHOWING the saved result SHALL NOT count against the scan limit.

### Requirement 14: Page states

**User Story:** As a visitor, I want every state of the scan to tell me what is happening and what I can do.

1. WHILE a scan starts (the plan is running or the check pass is), THE page SHALL show a list of three steps, "Read the repository", "Find the links" and "Check the links", each with a state word (Waiting, Working or Done), and the elapsed time in seconds. THE list SHALL show only state the page has: while the plan request is open, the first two steps SHALL both say Working and the third Waiting; when the plan arrives, the first two SHALL say Done with the file count and the link count from the plan, and the third SHALL say Working with the number of links decided of the total, and Done once the check pass has ended. THE list SHALL be followed by a note that large repositories take up to a minute; "Cancel scan" SHALL appear once, in the header (12.1).
2. WHEN the plan finds no links, THE page SHALL say "No links found in N files" and list the file types scanned.
3. WHEN every decided finding is `alive`, THE page SHALL say "All N links still answer" and select the row with the oldest `linkedAt` so a comparison still shows.
4. WHEN filters hide every row, THE page SHALL say so and offer "Clear filters".
5. WHEN any truncation, missing blame, unchecked target, invalid lock or cancellation applies, THE page SHALL show a partial notice listing each cause with its count, links not compared with the archive among them. WHEN the scan is done and the only open point is links not compared with the archive, THE page SHALL instead say "All N links were checked. M were compared with the archive; open any other link to compare it." without the word partial, and exports SHALL NOT be marked partial.
6. WHEN an error ends the scan, THE page SHALL show the cause in plain language, keep decided findings, and offer the action that fits (retry, edit URL, or show the saved result for the demo).
7. WHEN a route responds `429` or `503 github-budget`, THE page SHALL show which limit was hit, a countdown from `Retry-After`, and the saved demo result as an alternative.

### Requirement 15: Visual design

**User Story:** As a visitor, I want to stand in the dark in front of a wall of the last words of dead pages, with a lantern in my hand, so that the tool feels like what it does while every fact stays plain to read.

1. THE app SHALL use no coffins, crosses or cemetery scenery in any icon, illustration, component name, route name or copy, and SHALL NOT use the words "graveyard", "grave", "tombstone", "gravestone", "headstone", "cemetery", "epitaph", "coffin" or "R.I.P" anywhere in its source or UI. The candle of the `alive` icon and the dates set as an inscription (15.17) are allowed.
2. THE ground SHALL be a warm near-black (`ground` `#100B09`) with a solid field (`panel` `#1B130E`) and a raised step of the same hue. Text SHALL be `ink` `#F5ECDC`, secondary text `muted` `#C9B79C`, lines `rule` `#7F6A4C`. THE main button, the headline's underline and every focus ring SHALL use `lamp` `#F6B948`. ON the scan page the then side and ON the landing page the archived page SHALL be white paper (`#FFFFFF`) with near-black text and links in the browser blue `#0000EE`: the brightest thing in the app. All values are the design's tokens.
3. THE app SHALL bundle three faces under the SIL Open Font License: Jacquard 24 for the logo name, the headline, section headings, big numbers and verdict names at 24 px and above, always at 24, 48, 72 or 96 px (the landing headline also at 120 and 168 px, multiples of 24), never bold and never letter-spaced; Atkinson Hyperlegible (400 and 700) for all other text; IM Fell Double Pica only for the wall and the inscription. THE archived page SHALL use the browser's default serif (`"Times New Roman", Times, serif`), like a page without a style sheet. URLs and `file:line` SHALL use the system monospace stack.
4. EACH page SHALL have one light source, the lantern's light (15.14), drawn in one CSS file (`app/lantern.css`). NOTHING else SHALL glow, and no other file SHALL use a gradient, glow, shadow or blur. That file also draws the wall's mask (15.13) and the soft edges of the plates (a `box-shadow` in the `ground` colour, the one shadow). THE landing page SHALL use no all-caps labels, no small label above a heading, no arrows in button text, no middle dots joining facts and no emoji.
5. ALL text SHALL meet WCAG 2.2 AA contrast (4.5:1 body, 3:1 for 18.66 px bold or 24 px and up) measured against the brightest part of the wall that can be behind it; text SHALL therefore sit on a solid surface (`ground`, `panel`, `raised` or paper) wherever the light can reach, except on the landing's first screen, where the wall itself is faint under the text (15.13) and text is measured against the brightest lit wall at 28%. Component boundaries and focus indicators SHALL meet 3:1, focus rings also against the brightest lit wall, including both the start and end state of the fade in 16.1.
6. EACH verdict SHALL have a pixel icon on a 24 × 24 grid with light from the upper left, the approved drawings in `lib/ui/pixel-icons.json`, in their own colours, distinguishable by shape alone, always paired with its word in the verdict colour: vampire (fanged lip), ghost (sheet), zombie (hand rising from the soil), wanderer (signpost), alive (candle), unknown (keyhole). A link that runs code SHALL carry a skull icon beside "Runs code". Icons SHALL be shown only at 24, 48, 72 or 96 px, drawn as inline SVG with `shape-rendering="crispEdges"` and one path per colour.
7. COLOUR SHALL never be the only carrier of meaning.
8. THE app SHALL support 200% zoom and 320 px viewport width without horizontal scrolling of page content (URLs wrap, including those in now statements and evidence).

9. EACH screen SHALL have one clearly strongest button, a filled `lamp` button: "Scan" on the landing page while scans are on, and "Export" on the scan page. EVERY other button SHALL be an outline with no fill, and no button text SHALL carry an arrow.
10. THE app SHALL set no heading with a coloured, italic or otherwise styled single word, no label in capitals, and no letter spacing.
11. NO visible text SHALL show a reason code, fix source or status word in the form of a code (such as `http-404`, `redirect-to-root` or `snapshot-pin`); each SHALL appear as its plain explanation.
12. AT widths of 360, 768, 1280 and 1920 px, no text SHALL overlap other text, the page SHALL not scroll sideways, and at 360 px every button, field and standalone link SHALL be at least 44 px high.
13. BEHIND every page SHALL stand the wall: about 70 short lines that old and dying websites say, from one data file (`lib/lantern/wall-lines.ts`), repeated and mixed with a fixed seed so the server and the browser draw the same wall, as bright and large as in the approved prototype: rows from 19 to 53 px in `wall` `#D9A75F`, each slightly turned, some words struck through. ON the landing page a mask SHALL make the wall faint under the first screen's text: 28% up to 45% of the width, rising to full strength at 72%; below 1024 px the whole wall SHALL be at 28%. THE lines SHALL name no real person, brand, product or address. THE wall SHALL be `aria-hidden`, `inert`, not selectable and not hit by the pointer.
14. THE light SHALL be one dark layer with one hole of warm light, moved only with a CSS transform. ON the landing page it SHALL follow a mouse or pen pointer with a short delay and flicker very little; on a touch screen it SHALL rest beside the headline and move to where the visitor taps. WITH `prefers-reduced-motion: reduce` it SHALL rest beside the headline and not flicker. WITHOUT JavaScript it SHALL rest beside the headline. ON the scan page the wall SHALL be much darker and the light soft and still, and panels behind text SHALL be solid.
15. ON the landing page only, from 1024 px wide, a figure SHALL stand between the visitor and the wall: the prototype's near-black hooded shape with two eyes in the `lamp` colour, under the dark layer, so it shows only where the light reaches it and as words missing from the wall. It SHALL have the prototype's four places at the right of the first screen, each closer than the last, and SHALL take the next one only after the light has reached it and then gone away. IT SHALL scroll away with the first screen, may stand behind the row of verdict icons, never covers the time wipe and SHALL never catch the pointer. WITH reduced motion or without JavaScript it SHALL stand at the first position. WHEN the visitor starts a scan, it SHALL be gone.
16. THE lantern SHALL be the logo: the mark in the header and the favicon (`app/icon.svg`). WHILE a scan runs, the flame of the header lantern on the scan page SHALL flicker, except with reduced motion.
17. IN the comparison, a vampire, ghost or zombie link SHALL show its years as an inscription in IM Fell Double Pica: the year it was linked and the year it was last archived when that capture is not older than the link, or else the year it was checked, taken only from the date line's moments. A year the app does not have SHALL be left out.
18. MOVING the pointer SHALL change only `transform` and `opacity`: no layout and no paint of a large area. THE page SHALL work without JavaScript.

### Requirement 16: Motion

**User Story:** As a visitor, I want few quiet motions that mean something, and none if I ask for none.

1. THE app SHALL have these motions and no other: (a) WHEN a comparison opens, text on the then side that no longer exists SHALL fade once from the `then` colour to the `gone` colour over 500 ms; (b) shortly after the landing page loads, the time wipe's handle SHALL move once from all now (dark) to the middle in about 900 ms, so the white page comes back. ANY input by the visitor (pointer, key, wheel, touch) SHALL stop the handle movement where it is; (c) the lantern's light following the pointer and its faint flicker (15.14); (d) the figure changing position while it is in the dark (15.15), without a transition; (e) the header flame's flicker while a scan runs (15.16).
2. WHERE `prefers-reduced-motion: reduce` is set, none of these motions SHALL run: the fade text SHALL show in its end state, the handle SHALL stand in the middle from the start, the light SHALL rest, and nothing SHALL flicker. WITHOUT JavaScript the handle SHALL also stand in the middle.
3. NEW ledger rows SHALL NOT shift content above the viewport; the page SHALL keep the reading position when rows are inserted or re-placed.

### Requirement 17: Keyboard and screen readers

**User Story:** As a keyboard or screen-reader user, I want to run a scan, move through the ledger and read every comparison without a mouse.

1. EVERY interactive element SHALL be reachable with Tab in visual order and SHALL show a visible focus ring.
2. THE scan page SHALL provide "Skip to comparison" as the first focusable element.
3. IN the ledger, Up and Down arrows SHALL move focus between rows (roving `tabindex`), Home and End SHALL jump to the first and last row, and Enter or Space SHALL select the focused row.
4. WHEN focus is not in a text field, `/` SHALL focus the file filter, `[` and `]` SHALL select the previous or next row, and `?` SHALL open the shortcut list.
5. THE page SHALL announce progress through one polite live region at most every 5 s and at completion, cancellation and errors; counters SHALL NOT be live regions.
6. WHEN the selected comparison changes by keyboard, THE comparison heading SHALL be announced through the same live region without moving focus.

### Requirement 18: Phone layout

**User Story:** As a visitor on a phone, I want the ledger first and a full comparison one tap away.

1. BELOW 1024 px width, THE scan page SHALL show the ledger first; selecting a row SHALL open the comparison in its place with a "Back to all links" button, and the browser back action SHALL return to the ledger.
2. WHEN the comparison closes on a phone, focus SHALL return to the row that opened it.
3. BELOW 768 px width, THE then and now sides SHALL stack, then above now, with the passage marks kept.
4. BELOW 640 px width, counter chips SHALL scroll horizontally by touch and keyboard with no visible scrollbar, and the filters SHALL open in a sheet from a "Filters" button.
5. ALL touch targets SHALL be at least 44 × 44 px.

### Requirement 19: Server secret and configuration

**User Story:** As the operator, I want one secret to set and a clear message when it is missing.

1. THE server SHALL derive the scan-token key and the target-tag key from `NECRO_SERVER_SECRET` with HKDF-SHA256 and a distinct label per key, as described in `apps/web/README.md`.
2. IF `NECRO_SERVER_SECRET` is missing or shorter than 32 characters, or `GITHUB_TOKEN` is missing, THEN THE app SHALL refuse to start scans: the plan, check and séance routes SHALL respond `503` with code `misconfigured` and the message "Scans are off on this server. You can still open the demo scan.", which names no variable.
3. WHILE scans are off, THE landing and scan pages SHALL still show the saved comparison, SHALL disable the "Scan" button (an outline, not the filled button), and SHALL show the same message beside it and nowhere else in a second form. THE landing page's "Try it on" line SHALL then show only the demo link (1.11).
4. WHEN the server starts with scans off, THE server SHALL log one warning naming the missing variables and no secret value. THE names of the missing variables SHALL appear in the server log only, never on a page or in a response.
5. `GITHUB_TOKEN` and `NECRO_SERVER_SECRET` SHALL be read from Vercel environment variables only and SHALL NOT appear in any tracked file, client bundle, log line or response.
6. THE demo repository SHALL be configured by the non-secret variable `NEXT_PUBLIC_DEMO_REPO` (`owner/repo`).

### Requirement 20: Tests

**User Story:** As a contributor, I want the web app's tests to run offline with no new test dependency.

1. ALL web tests SHALL run offline with Vitest, fast-check, `undici` `MockAgent`, injected ports and recorded fixtures under `fixtures/web/`.
2. COMPONENT tests SHALL render with `react-dom/server`; focus and keyboard logic SHALL live in plain functions with unit tests; the rest SHALL be checked by hand in a real browser with the checklist in `apps/web/README.md`.
3. THE contrast test SHALL recompute every ratio from `app/theme.css` and fail below the minimums in 15.5.
4. CI SHALL run lint, type-check and tests for `apps/web` on every push.
