import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Notice } from "../../components/StateNotice";
import { ScanScreenView, comparisonKey, noticesFor, type ScanScreenViewProps } from "../../components/ScanScreen";
import type { LedgerQuery } from "../../lib/scan/selectors";
import { initialScanState, scanReducer, type ScanEvent, type ScanState } from "../../lib/scan/state";
import { finding, keyOf, occurrence, plan } from "../helpers/scan-data";

const webDir = join(dirname(fileURLToPath(import.meta.url)), "../..");
const live = { source: "live" } as const;
const NOW = Date.parse("2026-01-10T08:00:00.000Z");

const occA = occurrence({ file: "README.md", line: 14 });
const occB = occurrence({ url: "https://b.example.com/x", canonicalUrl: "https://b.example.com/x", file: "docs/api.md", line: 3 });
const PLAN = plan({ expiresAt: new Date(NOW + 600_000).toISOString() }, [occA, occB]);
const KEY_A = keyOf(finding());
const KEY_B = "https://b.example.com/x#";

const reduce = (events: ScanEvent[]): ScanState => events.reduce(scanReducer, initialScanState());
const planned = (): ScanState => reduce([{ type: "plan-started" }, { type: "plan-ready", plan: PLAN }]);
const withGhost = (): ScanState =>
  reduce([{ type: "plan-started" }, { type: "plan-ready", plan: PLAN }, { type: "finding", key: KEY_A, finding: finding(), checkedAt: "2026-01-10T07:59:00.000Z", provenance: live }]);

function props(state: ScanState, over: Partial<ScanScreenViewProps> = {}): ScanScreenViewProps {
  const query: LedgerQuery = over.query ?? { verdicts: [] };
  return {
    owner: "octocat",
    repo: "haunted-docs",
    state,
    query,
    openCount: 0,
    notices: noticesFor({ state, owner: "octocat", repo: "haunted-docs", now: NOW, scansEnabled: true, demo: false, offerSaved: false, offline: false, query }),
    scansEnabled: true,
    progressText: "",
    sheetOpen: false,
    shortcutsOpen: false,
    ...over,
  };
}

const render = (p: ScanScreenViewProps) => renderToStaticMarkup(<ScanScreenView {...p} />);

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_ACTION_REPO", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ScanScreenView", () => {
  it("makes Skip to comparison the first focusable element, pointing at the comparison", () => {
    const html = render(props(withGhost()));
    const first = /<(a|button|input|select|textarea)\b[^>]*>/.exec(html);
    expect(first?.[0]).toContain('href="#comparison"');
    expect(html).toContain(">Skip to comparison</a>");
    expect(html).toMatch(/id="comparison"[^>]*tabindex="-1"/);
  });

  it("says the archived copy is being fetched for the row the page chose while its recall runs", () => {
    const s = scanReducer(withGhost(), { type: "recall-started", key: KEY_A, auto: true });
    expect(s.selected).toBe(KEY_A);
    expect(s.selectedBy).toBe("auto");
    const html = render(props(s));
    expect(html).toContain("Fetching the archived copy (archive requests are paced 2 s apart)");
    expect(html).not.toContain("Not compared with the archive yet.");
  });

  it("orders the DOM: header, counters, filters, ledger, then comparison", () => {
    const html = render(props(withGhost()));
    const at = (s: string) => {
      const i = html.indexOf(s);
      expect(i, s).toBeGreaterThanOrEqual(0);
      return i;
    };
    const header = at("<header");
    const counters = at('role="group" aria-label="Show only"');
    const filters = at('id="file-filter"');
    const ledger = at('aria-labelledby="ledger-heading"');
    const comparison = at('aria-labelledby="comparison-heading"');
    expect(header).toBeLessThan(counters);
    expect(counters).toBeLessThan(filters);
    expect(filters).toBeLessThan(ledger);
    expect(ledger).toBeLessThan(comparison);
  });

  it("on a phone puts the header buttons below the repository name, which breaks at the slash and hyphens, not inside words", () => {
    const html = render(props(withGhost()));
    const h1 = /<h1 class="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(h1).toContain("break-words");
    expect(h1).not.toContain("anywhere");
    expect(html).toMatch(/<div class="[^"]*\bbasis-full\b[^"]*\bsm:basis-0\b[^"]*"><a href="\/"/);
    expect(html).toMatch(/<div class="[^"]*\bml-auto\b[^"]*"><button[^>]*>Cancel scan/);
  });

  it("keeps the Filters button beside the verdict chips without covering one", () => {
    const html = render(props(withGhost()));
    const group = /<div role="group" aria-label="Show only" class="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(group).toContain("-ml-4");
    expect(group).not.toMatch(/(^|\s)-mx-4(\s|$)/);
  });

  it("names the repository and the commit in the header, as text", () => {
    const html = render(props(withGhost()));
    expect(html).toMatch(/<h1[^>]*>octocat\/<wbr\/>haunted-docs<\/h1>/);
    expect(html).toContain(PLAN.repo.commitSha.slice(0, 7));
    expect(html).toContain('href="/"');
  });

  it("centres the header on one line: the lantern, the name as on the landing page, the repository, the commit", () => {
    const html = render(props(withGhost()));
    const line = /<div class="([^"]*)"><a href="\/" class="([^"]*)">([\s\S]*?)<\/a>([\s\S]*?)<div class="ml-auto/.exec(html);
    expect(line).not.toBeNull();
    expect(line?.[1].split(" ")).toEqual(expect.arrayContaining(["items-center", "sm:flex-nowrap"]));
    expect(line?.[2].split(" ")).toEqual(expect.arrayContaining(["items-center", "font-display", "text-px24"]));
    for (const c of [line?.[1] ?? "", line?.[2] ?? ""]) expect(c.split(" ")).not.toContain("items-baseline");
    expect(line?.[3]).toMatch(/<svg[^>]*width="48"[^>]*height="48"/);
    expect(line?.[3]).toContain('data-icon="lantern"');
    // The repository and the commit sit in the same row, after the name.
    expect(line?.[4]).toMatch(/<h1[^>]*>octocat\/<wbr\/>haunted-docs<\/h1>/);
    expect(line?.[4]).toContain(PLAN.repo.commitSha.slice(0, 7));
  });
  it("lists every planned target as pending before any verdict", () => {
    const html = render(props(planned()));
    expect(html.match(/Waiting to be checked/g)?.length).toBe(2);
    expect(html).toContain("README.md:14");
    expect(html).toContain("docs/api.md:3");
  });

  it("offers Cancel scan while the scan runs, once, and not after", () => {
    const planning = reduce([{ type: "plan-started" }]);
    const html = render(props(planning, { notices: noticesFor({ state: planning, owner: "o", repo: "r", now: NOW, planStartedAt: NOW, scansEnabled: true, demo: false, offerSaved: false, offline: false, query: { verdicts: [] } }) }));
    expect(html).toContain("Read the repository");
    expect(html.match(/Cancel scan/g)?.length).toBe(1);
    expect(render(props(planned())).match(/>Cancel scan<\/button>/g)?.length).toBe(1);
    const done = scanReducer(withGhost(), { type: "phase", phase: "done" });
    expect(render(props(done))).not.toContain("Cancel scan");
  });

  it("shows the GitHub Action instructions only once the scan has results", () => {
    expect(render(props(reduce([{ type: "plan-started" }])))).not.toContain("Keep checking with the GitHub Action");
    expect(render(props(planned()))).not.toContain("Keep checking with the GitHub Action");
    expect(render(props(withGhost()))).toContain("Keep checking with the GitHub Action");
  });

  it("gives the File select a fixed maximum width, so the verdict filters keep their row", () => {
    const s = reduce([
      { type: "plan-started" },
      { type: "plan-ready", plan: plan({}, [occurrence({ file: `docs/${"very-long-folder-name/".repeat(8)}file.md` })]) },
      { type: "finding", key: KEY_A, finding: finding(), checkedAt: "2026-01-10T07:59:00.000Z", provenance: live },
    ]);
    expect(render(props(s))).toMatch(/<select id="file-filter"[^>]*class="[^"]*\bw-full max-w-52\b/);
  });

  it("keeps the counters on one row at 1280 px: six equal verdict counters, no Unchecked counter while it is 0, Pending as text", () => {
    const html = render(props(withGhost()));
    const bar = /role="group" aria-label="Show only"[\s\S]*?<\/div>/.exec(html)?.[0] ?? "";
    expect(bar).not.toContain("Unchecked");
    expect([...bar.matchAll(/<button/g)].length).toBe(6);
    for (const b of bar.match(/<button[^>]*>/g) ?? []) expect(b).toMatch(/class="[^"]*\bflex-1\b[^"]*\bbasis-0\b/);
    expect(bar).toMatch(/>Pending <span class="tabular-nums">/);
  });

  it("hides the scrollbar under the verdict filters on a phone, and keeps them scrollable", () => {
    const html = render(props(withGhost()));
    expect(html).toMatch(/role="group" aria-label="Show only" class="[^"]*overflow-x-auto[^"]*scrollbar-none/);
  });

  it("summarises a cancelled scan with Resume, and keeps the decided rows and exports", () => {
    const cancelled = scanReducer(withGhost(), { type: "cancelled" });
    const html = render(props(cancelled));
    expect(html).toContain("Cancelled: 1 of 2 links checked");
    expect(html).toContain(">Resume</button>");
    expect(html).toContain("Ghost");
    expect(html).toContain(">Export");
  });

  it("offers no Resume once the scan token has expired", () => {
    const cancelled = scanReducer(withGhost(), { type: "cancelled" });
    const notices = noticesFor({ state: cancelled, owner: "o", repo: "r", now: NOW + 3_600_000, scansEnabled: true, demo: false, offerSaved: false, offline: false, query: { verdicts: [] } });
    expect(notices).toContainEqual({ kind: "cancelled", checked: 1, total: 2, canResume: false });
  });

  it("shows the ledger first on a phone, and the comparison in its place with Back to all links when a link is open", () => {
    const closed = render(props(withGhost()));
    expect(closed).toMatch(/id="ledger-column" class="[^"]*\bblock\b/);
    expect(closed).toMatch(/id="comparison" [^>]*class="[^"]*\bhidden lg:block\b/);
    expect(closed).not.toContain("Back to all links");

    const open = render(props(withGhost(), { query: { verdicts: [], link: KEY_A } }));
    expect(open).toMatch(/id="ledger-column" class="[^"]*\bhidden lg:block\b/);
    expect(open).toContain(">Back to all links</button>");
    expect(open.indexOf("Back to all links")).toBeLessThan(open.indexOf('aria-labelledby="comparison-heading"'));
    expect(open).toMatch(/<button[^>]*class="[^"]*lg:hidden[^"]*"[^>]*>Back to all links/);
  });

  it("stacks then above now below 768 px and puts them side by side from 768 px", () => {
    const html = render(props(withGhost()));
    expect(html).toContain("grid grid-cols-1 border border-rule md:max-h-[70vh] md:grid-cols-2 md:grid-rows-[minmax(0,1fr)]");
    expect(html.indexOf('aria-label="Then"')).toBeLessThan(html.indexOf('aria-label="Now"'));
  });

  it("keeps the ledger at 360 px beside the comparison from 1024 px", () => {
    expect(render(props(withGhost()))).toContain("lg:grid-cols-[360px_minmax(0,1fr)]");
  });

  it("keeps the reading position when rows are inserted", () => {
    expect(render(props(withGhost()))).toContain("overflow-anchor:auto");
  });

  it("shows Clear filters when the filters hide every row", () => {
    const html = render(props(withGhost(), { query: { verdicts: ["vampire"] } }));
    expect(html).toContain("No links match these filters.");
    expect(html).toContain(">Clear filters</button>");
  });

  it("asks the visitor to pick a link while none is selected", () => {
    expect(render(props(planned()))).toContain("Select a link to see what the page said then and what it says now.");
  });

  it("says scanning needs JavaScript when scripts are off", () => {
    expect(render(props(planned()))).toMatch(/<noscript>.*JavaScript.*<\/noscript>/);
  });

  it("shows the Action install without a Copy button when no Action repository is configured", () => {
    const html = render(props(withGhost()));
    expect(html).toContain("Keep checking with the GitHub Action");
    expect(html).toContain("&lt;owner&gt;/&lt;repo&gt;");
  });

  it("joins the scans-off message and the saved banner into one slim line", () => {
    const notices: Notice[] = [
      { kind: "scans-off", message: "Scans are off on this server. You can still open the demo scan." },
      { kind: "saved", savedAt: "2026-01-10T08:00:00.000Z", commitSha: "abc1234def", action: "try-live" },
    ];
    const html = render(props(withGhost(), { notices }));
    const line = /<div class="[^"]*\bnotice-line\b[^"]*">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(line).toContain("Scans are off on this server.");
    expect(line).toContain("Saved result from 10 January 2026");
    expect(line).toMatch(/Try live again<\/button>$/);
  });

  it("uses no motion classes, gradients or shadows", () => {
    const html = render(props(withGhost()));
    expect(html).not.toMatch(/transition|animate-|gradient|shadow|glow|blur/);
  });
});

describe("scan page /scan/<owner>/<repo>", () => {
  async function page(owner: string, repo: string, search: Record<string, string> = {}): Promise<string> {
    const { default: ScanPage } = await import("../../app/scan/[owner]/[repo]/page");
    return renderToStaticMarkup(await ScanPage({ params: Promise.resolve({ owner, repo }), searchParams: Promise.resolve(search) }));
  }

  it("renders the scan screen for a valid repository, starting from the requested query", async () => {
    vi.stubEnv("NECRO_SERVER_SECRET", "s".repeat(48));
    vi.stubEnv("GITHUB_TOKEN", "ghp_scanPageToken");
    const html = await page("octocat", "Hello-World", { v: "ghost" });
    expect(html).toMatch(/<h1[^>]*>octocat\/<wbr\/>Hello-World<\/h1>/);
    expect(html).toContain(">Skip to comparison</a>");
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*?Ghost/);
    expect(html).not.toContain("ghp_scanPageToken");
    expect(html).not.toContain("Scans are off");
  });

  it("shows the scans-off message when the server is not configured", async () => {
    vi.stubEnv("NECRO_SERVER_SECRET", "");
    vi.stubEnv("GITHUB_TOKEN", "");
    const html = await page("octocat", "Hello-World");
    expect(html).toContain("Scans are off on this server. You can still open the demo scan.");
    expect(html).not.toMatch(/NECRO_SERVER_SECRET|GITHUB_TOKEN/);
  });

  it("sends a name that is not a GitHub repository back to the form, and starts nothing", async () => {
    const html = await page("-bad", "x");
    expect(html).toContain("This address does not name a GitHub repository.");
    expect(html).toContain(`href="/?edit=${encodeURIComponent("https://github.com/-bad/x")}"`);
    expect(html).not.toContain("Skip to comparison");
  });
});

describe("comparisonKey", () => {
  it("includes the open count, so the fade plays once per opening", () => {
    expect(comparisonKey(KEY_A, 0)).toBe(`${KEY_A}:0`);
    expect(comparisonKey(KEY_A, 3)).not.toBe(comparisonKey(KEY_A, 4));
    const source = readFileSync(join(webDir, "components/ScanScreen.tsx"), "utf8");
    expect(source).toMatch(/<ComparisonView\s+key=\{comparisonKey\(/);
  });
});

describe("noticesFor", () => {
  const base = { owner: "octocat", repo: "haunted-docs", now: NOW, scansEnabled: true, demo: false, offerSaved: false, offline: false, query: { verdicts: [] } };
  const kinds = (n: Notice[]) => n.map((x) => x.kind);

  it("shows the steps notice with the elapsed time while the plan runs", () => {
    const s = reduce([{ type: "plan-started" }]);
    const [steps] = noticesFor({ ...base, state: s, planStartedAt: NOW - 12_400 });
    expect(steps).toMatchObject({ kind: "steps", repo: "octocat/haunted-docs", elapsedS: 12 });
  });

  it("says no links were found in N files", () => {
    const s = reduce([{ type: "plan-ready", plan: plan({ targets: [], occurrences: [], files: [{ path: "README.md", occurrences: 0 }, { path: "a.md", occurrences: 0 }] }, []) }, { type: "phase", phase: "done" }]);
    expect(noticesFor({ ...base, state: s })).toContainEqual({ kind: "empty", files: 2 });
  });

  it("says every link still answers when all are alive", () => {
    const alive = finding({ verdict: "alive", reasonCode: "ok", confidence: 1, evidence: { httpStatus: 200 } });
    const s = reduce([{ type: "plan-ready", plan: plan({}, [occA]) }, { type: "finding", key: KEY_A, finding: alive, checkedAt: "x", provenance: live }, { type: "phase", phase: "done" }]);
    expect(noticesFor({ ...base, state: s })).toContainEqual({ kind: "all-alive", count: 1 });
  });

  it("says calmly that every link was checked when the only open point is links not compared", () => {
    const recalled = reduce([
      { type: "plan-ready", plan: PLAN },
      { type: "finding", key: KEY_A, finding: finding(), checkedAt: "x", provenance: live },
      { type: "finding", key: KEY_B, finding: finding({ canonicalUrl: "https://b.example.com/x" }), checkedAt: "x", provenance: live },
      { type: "recall-queued", keys: [KEY_A] },
      { type: "recall-started", key: KEY_A, auto: true },
      { type: "recall-done", key: KEY_A, response: { key: KEY_A, want: "then", archive: { status: "ok" } }, provenance: live },
    ]);
    expect(kinds(noticesFor({ ...base, state: recalled }))).not.toContain("all-checked");
    const done = scanReducer(recalled, { type: "phase", phase: "done" });
    const n = noticesFor({ ...base, state: done });
    expect(n).toContainEqual({ kind: "all-checked", checked: 2, compared: 1 });
    expect(kinds(n)).not.toContain("partial");
    const html = render(props(done, { notices: n }));
    expect(html).toContain("All 2 links were checked.");
    expect(html).not.toContain("This result is partial");

    const gap = scanReducer(done, { type: "unchecked", key: "https://c.example/#", reason: "request-failed" });
    const withGap = noticesFor({ ...base, state: gap });
    expect(kinds(withGap)).not.toContain("all-checked");
    expect(withGap.find((x) => x.kind === "partial")).toEqual({
      kind: "partial",
      causes: [
        { cause: "unchecked-request-failed", count: 1 },
        { cause: "recall-over-budget", count: 1 },
      ],
    });
  });

  it("lists partial causes with counts, without repeating the cancellation", () => {
    const s = reduce([
      { type: "plan-ready", plan: { ...PLAN, limits: { ...PLAN.limits, filesOverCap: 4 }, lock: "invalid" } },
      { type: "unchecked", key: KEY_B, reason: "time-limit" },
      { type: "cancelled" },
    ]);
    const n = noticesFor({ ...base, state: s });
    const partial = n.find((x) => x.kind === "partial");
    expect(partial).toEqual({
      kind: "partial",
      causes: [
        { cause: "files-over-cap", count: 4 },
        { cause: "lock-invalid", count: 1 },
        { cause: "unchecked-time-limit", count: 1 },
      ],
    });
    expect(kinds(n)).toContain("cancelled");
  });

  it("maps errors to plain words and the action that fits", () => {
    const err = (code: string, message: string) => reduce([{ type: "plan-started" }, { type: "failed", error: { code, message } }]);
    expect(noticesFor({ ...base, state: err("repo-not-found", "Repository not found or not public") })).toContainEqual({
      kind: "error",
      code: "repo-not-found",
      message: "Repository not found or not public",
      kept: 0,
      actions: ["edit-url"],
    });
    expect(noticesFor({ ...base, demo: true, state: err("github-unavailable", "GitHub did not answer.") })).toContainEqual({
      kind: "error",
      code: "github-unavailable",
      message: "GitHub did not answer.",
      kept: 0,
      actions: ["retry", "show-saved"],
    });
    expect(kinds(noticesFor({ ...base, state: err("expired-token", "x") }))).toEqual(["expired"]);
  });

  it("shows which limit was hit with a countdown and the saved result as an alternative", () => {
    const s = reduce([{ type: "plan-started" }, { type: "rate-limited", error: { code: "rate-limited", message: "Too many scans", retryAfterS: 90 } }]);
    expect(noticesFor({ ...base, state: s, errorAt: NOW - 30_000 })).toContainEqual({ kind: "rate-limited", limit: "scans", retryAfterS: 60, actions: ["show-saved"] });
    const g = reduce([{ type: "plan-started" }, { type: "rate-limited", error: { code: "github-budget", message: "x", retryAfterS: 10 } }]);
    expect(noticesFor({ ...base, state: g, errorAt: NOW })).toContainEqual({ kind: "rate-limited", limit: "github", retryAfterS: 10, actions: ["show-saved"] });
  });

  it("folds a failed or limited live scan into the one saved box, with one primary action", () => {
    const banner = { savedAt: "2026-01-10T08:00:00.000Z", commitSha: "abc1234def" };
    const missing = { ...reduce([{ type: "plan-started" }, { type: "failed", error: { code: "repo-not-found", message: "Repository not found or not public" } }]), savedBanner: banner };
    expect(noticesFor({ ...base, demo: true, state: missing })).toEqual([
      { kind: "saved", ...banner, live: { kind: "error", message: "Repository not found or not public" }, action: "scan-another" },
    ]);
    const down = { ...reduce([{ type: "plan-started" }, { type: "failed", error: { code: "github-unavailable", message: "GitHub did not answer." } }]), savedBanner: banner };
    expect(noticesFor({ ...base, demo: true, state: down })).toEqual([
      { kind: "saved", ...banner, live: { kind: "error", message: "GitHub did not answer." }, action: "try-live" },
    ]);
    const limited = { ...reduce([{ type: "plan-started" }, { type: "rate-limited", error: { code: "rate-limited", message: "x", retryAfterS: 90 } }]), savedBanner: banner };
    expect(noticesFor({ ...base, demo: true, state: limited, errorAt: NOW - 30_000 })).toEqual([
      { kind: "saved", ...banner, live: { kind: "rate-limited", limit: "scans", retryAfterS: 60 }, action: "try-live" },
    ]);
    const html = render(props(missing, { notices: noticesFor({ ...base, demo: true, state: missing }) }));
    expect(html.match(/Repository not found or not public/g)?.length).toBe(1);
    expect(html).toContain(">Scan another repository</button>");
  });

  it("shows the saved banner, the slow-scan offer, offline and scans off", () => {
    const saved = { ...withGhost(), savedBanner: { savedAt: "2026-01-10T08:00:00.000Z", commitSha: "abc1234def" } };
    expect(noticesFor({ ...base, state: saved })).toContainEqual({ kind: "saved", savedAt: "2026-01-10T08:00:00.000Z", commitSha: "abc1234def", action: "try-live" });
    expect(kinds(noticesFor({ ...base, state: withGhost(), offerSaved: true }))).toContain("offer-saved");
    expect(kinds(noticesFor({ ...base, state: withGhost(), offline: true }))).toContain("offline");
    expect(noticesFor({ ...base, state: initialScanState(), scansEnabled: false, scansOffMessage: "Scans are off on this server. You can still open the demo scan." })).toContainEqual({
      kind: "scans-off",
      message: "Scans are off on this server. You can still open the demo scan.",
    });
  });
});

describe("the scan page in the lantern's light", () => {
  it("flickers the header lantern's flame only while a scan runs", () => {
    const running = render(props(planned()));
    const header = (html: string) => html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    expect(header(running)).toMatch(/data-icon="lantern"/);
    expect(header(running)).toContain("lantern-flicker");
    const done = render(props(scanReducer(withGhost(), { type: "phase", phase: "done" })));
    expect(header(done)).toMatch(/data-icon="lantern"/);
    expect(header(done)).not.toContain("lantern-flicker");
  });

  describe("the right side before the first result is selected", () => {
    const area = (html: string) => html.slice(html.indexOf('id="comparison"'));
    const column = (html: string) => /<div id="comparison" [^>]*class="([^"]*)"/.exec(html)?.[1] ?? "";

    it("centres the lantern icon at 96 px with its flickering flame above the sentence", () => {
      const html = render(props(planned()));
      expect(planned().selected).toBeUndefined();
      const right = area(html);
      const icon = /<svg[^>]*data-icon="lantern"[^>]*>/.exec(right)?.[0] ?? "";
      expect(icon).toMatch(/width="96"[^>]*height="96"/);
      expect(icon).toContain('aria-hidden="true"');
      expect(right).toContain("lantern-flicker");
      const sentence = right.indexOf("Select a link to see what the page said then and what it says now.");
      expect(sentence).toBeGreaterThan(right.indexOf("lantern-flicker"));
      // Both are centred in the whole area: the column fills the row, and its one child centres its two children.
      expect(column(html).split(" ")).toContain("lg:self-stretch");
      expect(column(html).split(" ")).not.toContain("lg:self-start");
      const box = /<div class="([^"]*)"><svg[^>]*data-icon="lantern"/.exec(right)?.[1].split(" ") ?? [];
      expect(box).toEqual(expect.arrayContaining(["flex", "h-full", "flex-col", "items-center", "justify-center", "text-center"]));
    });

    it("is gone once a result is selected, and for the link that has not been checked yet", () => {
      const selected = scanReducer(withGhost(), { type: "recall-started", key: KEY_A, auto: true });
      const html = render(props(selected));
      expect(area(html)).not.toMatch(/data-icon="lantern"[^>]*width="96"|width="96"[^>]*data-icon="lantern"/);
      expect(html).not.toContain("Select a link to see");
      expect(column(html).split(" ")).toContain("lg:self-start");
      const unchecked = scanReducer(planned(), { type: "selected", key: KEY_A });
      const pending = render(props(unchecked));
      expect(pending).toContain("This link has not been checked yet.");
      expect(pending).not.toMatch(/width="96"/);
    });
  });
  it("keeps every panel with text solid", () => {
    const html = render(props(withGhost(), { query: { verdicts: [], link: KEY_A } }));
    expect(/<header class="([^"]*)"/.exec(html)?.[1]).toMatch(/\bbg-ground\b/);
    expect(/id="ledger-column" class="([^"]*)"/.exec(html)?.[1]).toMatch(/\bbg-ground\b/);
    expect(html).not.toContain("figure-pos");
  });

  it("names the scan page's light still and soft, with no figure", () => {
    const page = readFileSync(join(webDir, "app/scan/[owner]/[repo]/page.tsx"), "utf8");
    expect(page).toMatch(/<LanternScene mode="reading"/);
    expect(page).not.toMatch(/<Figure\b/);
  });
});
