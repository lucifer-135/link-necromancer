import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NoticeLine, StateNotice, countdown, isSlim, type Notice } from "../../components/StateNotice";

const render = (n: Notice) => renderToStaticMarkup(<StateNotice notice={n} />);

describe("StateNotice", () => {
  it("steps: what is done, elapsed time and the minute note; Cancel scan stays in the header only", () => {
    const html = render({
      kind: "steps",
      repo: "octocat/docs",
      elapsedS: 12,
      steps: [
        { id: "read", label: "Read the repository", state: "working" },
        { id: "find", label: "Find the links", state: "working" },
        { id: "check", label: "Check the links", state: "waiting" },
      ],
    });
    expect(html).toContain("Scanning octocat/docs");
    expect(html).toContain("12 s");
    expect(html).toContain("Large repositories take up to a minute.");
    expect(html).not.toContain("Cancel scan");
  });

  it("empty: no links with the file types scanned", () => {
    const html = render({ kind: "empty", files: 7 });
    expect(html).toContain("No links found in 7 files");
    for (const ext of [".md", ".mdx", ".html", ".rst", ".adoc", "package.json"]) expect(html).toContain(ext);
  });

  it("all-alive and filtered-empty", () => {
    expect(render({ kind: "all-alive", count: 40 })).toContain("All 40 links still answer");
    const f = render({ kind: "filtered-empty" });
    expect(f).toContain("No links match these filters.");
    expect(f).toContain("Clear filters");
  });

  it("all-checked: a calm sentence with the real numbers, never the word partial", () => {
    const html = render({ kind: "all-checked", checked: 583, compared: 25 });
    expect(html).toContain("All 583 links were checked.");
    expect(html).toContain("25 were compared with the archive; open any other link to compare it.");
    expect(html.toLowerCase()).not.toContain("partial");
    expect(render({ kind: "all-checked", checked: 1, compared: 1 })).toContain("The link was checked.");
    expect(render({ kind: "all-checked", checked: 3, compared: 1 })).toContain("1 was compared with the archive;");
    expect(render({ kind: "all-checked", checked: 1200, compared: 0 })).toContain("All 1,200 links were checked.");
  });

  it("partial: every cause with its count, including an invalid lock", () => {
    const html = render({
      kind: "partial",
      causes: [
        { cause: "files-over-cap", count: 12 },
        { cause: "files-without-blame", count: 2 },
        { cause: "lock-invalid", count: 1 },
        { cause: "unchecked-time-limit", count: 3 },
        { cause: "unchecked-request-failed", count: 1 },
        { cause: "recall-over-budget", count: 9 },
        { cause: "cancelled", count: 1 },
      ],
    });
    expect(html).toContain("This result is partial");
    expect(html).toContain("12 files over the 300-file limit were not scanned");
    expect(html).toContain("2 files have no blame dates");
    expect(html).toContain("links.lock is not valid and was ignored");
    expect(html).toContain("3 links were not checked: time limit");
    expect(html).toContain("1 link was not checked: request failed");
    expect(html).toContain("9 links were not compared with the archive");
    expect(html).toContain("The scan was cancelled");
    expect(html.match(/<li/g)?.length).toBe(7);
  });

  it("error: the cause in plain words, decided findings kept, the fitting action", () => {
    const html = render({ kind: "error", code: "repo-not-found", message: "Repository not found or not public", kept: 4, actions: ["edit-url"] });
    expect(html).toContain("Repository not found or not public");
    expect(html).toContain("4 decided links are kept below.");
    expect(html).toContain("Edit the URL");
    const demo = render({ kind: "error", code: "github-unavailable", message: "GitHub did not answer", kept: 0, actions: ["retry", "show-saved"] });
    expect(demo).toContain("Try again");
    expect(demo).toContain("Show saved result");
    expect(demo).not.toContain("decided links are kept");
  });

  it("rate-limited: which limit, a countdown and the saved result", () => {
    const html = render({ kind: "rate-limited", limit: "scans", retryAfterS: 125, actions: ["show-saved"] });
    expect(html).toContain("This server allows 3 scans per visitor every 10 minutes.");
    expect(html).toContain("Try again in 2 min 5 s");
    expect(html).toContain("Show saved result");
    expect(render({ kind: "rate-limited", limit: "github", retryAfterS: 30, actions: [] })).toContain("The server has used up its GitHub allowance for now.");
    expect(countdown(0)).toBe("now");
    expect(countdown(59)).toBe("59 s");
  });

  it("cancelled with Resume while the token lives", () => {
    const html = render({ kind: "cancelled", checked: 340, total: 1000, canResume: true });
    expect(html).toContain("Cancelled: 340 of 1,000 links checked");
    expect(html).toContain("Resume");
    expect(render({ kind: "cancelled", checked: 3, total: 9, canResume: false })).not.toContain("Resume");
  });

  it("saved banner with Try live again, and the offer", () => {
    const html = render({ kind: "saved", savedAt: "2026-01-10T08:00:00.000Z", commitSha: "7d41c9e02b6f", action: "try-live" });
    expect(html).toContain("Saved result from 10 January 2026, commit 7d41c9e. Live data was slow or unavailable.");
    expect(html).toContain("Try live again");
    expect(html.match(/<button/g)?.length).toBe(1);
    expect(render({ kind: "offer-saved" })).toContain("Show saved result");
  });

  it("saved banner that also says why the live scan stopped, with one primary action", () => {
    const missing = render({
      kind: "saved",
      savedAt: "2026-01-10T08:00:00.000Z",
      commitSha: "7d41c9e02b6f",
      live: { kind: "error", message: "Repository not found or not public" },
      action: "scan-another",
    });
    expect(missing).toContain("The live scan stopped: Repository not found or not public.");
    expect(missing).toContain(">Scan another repository</button>");
    expect(missing).not.toContain("Try live again");
    expect(missing.match(/<button/g)?.length).toBe(1);
    const limited = render({
      kind: "saved",
      savedAt: "2026-01-10T08:00:00.000Z",
      commitSha: "7d41c9e02b6f",
      live: { kind: "rate-limited", limit: "scans", retryAfterS: 65 },
      action: "try-live",
    });
    expect(limited).toContain("This server allows 3 scans per visitor every 10 minutes. Try again in 1 min 5 s.");
    expect(limited.match(/<button/g)?.length).toBe(1);
  });

  it("expired token and offline", () => {
    expect(render({ kind: "expired" })).toContain("This scan expired. Start again");
    expect(render({ kind: "expired" })).toContain("counts as a new scan");
    expect(render({ kind: "offline" })).toContain("You are offline");
  });

  it("scans off: the server message, in one line, without a variable name", () => {
    const msg = "Scans are off on this server. You can still open the demo scan.";
    const html = render({ kind: "scans-off", message: msg });
    expect(html).toContain(msg);
    expect(html.match(/Scans are off/g)).toHaveLength(1);
    expect(html).not.toMatch(/NECRO_SERVER_SECRET|GITHUB_TOKEN/);
  });

  it("sets scans off and the saved banner as one slim line of text with the button at its end", () => {
    const html = renderToStaticMarkup(
      <NoticeLine
        notices={[
          { kind: "scans-off", message: "Scans are off on this server. You can still open the demo scan." },
          { kind: "saved", savedAt: "2026-01-10T08:00:00.000Z", commitSha: "7d41c9e02b6f", action: "try-live" },
        ]}
      />,
    );
    // One line: no boxes, no border, no heading weight; both texts, then the one button.
    expect(html.match(/<div/g)).toHaveLength(1);
    expect(/<div class="([^"]*)"/.exec(html)?.[1]).not.toMatch(/border|bg-panel|py-4/);
    expect(html).not.toContain("font-semibold");
    const scansOff = html.indexOf("Scans are off on this server.");
    const saved = html.indexOf("Saved result from 10 January 2026, commit 7d41c9e.");
    const button = html.indexOf("<button");
    expect(scansOff).toBeGreaterThan(-1);
    expect(scansOff).toBeLessThan(saved);
    expect(saved).toBeLessThan(button);
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html.trimEnd().endsWith("Try live again</button></div>")).toBe(true);
    expect(isSlim({ kind: "saved", savedAt: "x", commitSha: "y", action: "try-live" })).toBe(true);
    expect(isSlim({ kind: "scans-off", message: "m" })).toBe(true);
    expect(isSlim({ kind: "offline" })).toBe(false);
  });

  it("is not a live region; announcements go through the page's one live region", () => {
    for (const n of [{ kind: "empty", files: 1 }, { kind: "error", code: "x", message: "y", kept: 0, actions: [] }] as Notice[]) {
      const html = render(n);
      expect(html).not.toMatch(/aria-live|role="status"|role="alert"/);
    }
  });
});
