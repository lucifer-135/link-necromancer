import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CounterBar } from "../../components/CounterBar";
import { Filters } from "../../components/Filters";
import { LiveRegion, PROGRESS_INTERVAL_MS, ProgressBar, nextAnnouncement, progressAnnouncement } from "../../components/Progress";
import type { CounterKey } from "../../lib/scan/selectors";

const counts: Record<CounterKey, number> = { vampire: 2, ghost: 12, zombie: 4, wanderer: 3, unknown: 1, alive: 300, unchecked: 5, pending: 673 };

describe("CounterBar", () => {
  it("shows a toggle per verdict plus unchecked, with aria-pressed, and pending as plain text while a scan runs", () => {
    const html = renderToStaticMarkup(<CounterBar counts={counts} active={["ghost"]} running />);
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
    expect(buttons.length).toBe(7);
    expect(buttons.filter((b) => b.includes('aria-pressed="true"')).length).toBe(1);
    expect(buttons.filter((b) => b.includes('aria-pressed="false"')).length).toBe(6);
    for (const word of ["Vampire", "Ghost", "Zombie", "Wanderer", "Unknown", "Alive", "Unchecked", "Pending"]) expect(html).toContain(word);
    expect(html).toMatch(/<span class="[^"]*">Pending <span class="tabular-nums">673<\/span><\/span>/);
    // Pending is the last thing in the row and is not a button.
    expect(html.lastIndexOf("<button")).toBeLessThan(html.indexOf("Pending"));
    expect(html).not.toContain("aria-live");
  });

  it("leaves out Pending once no scan runs", () => {
    const html = renderToStaticMarkup(<CounterBar counts={counts} active={[]} />);
    expect(html).not.toContain("Pending");
    expect(html).not.toContain(">673<");
  });

  it("leaves out Unchecked while its count is 0, unless its filter is on", () => {
    const none = { ...counts, unchecked: 0 };
    const html = renderToStaticMarkup(<CounterBar counts={none} active={[]} />);
    expect(html).not.toContain("Unchecked");
    expect([...html.matchAll(/<button/g)].length).toBe(6);
    expect(renderToStaticMarkup(<CounterBar counts={none} active={["unchecked"]} />)).toContain("Unchecked");
  });

  it("scrolls horizontally with snap points on narrow screens and keeps 44 px targets", () => {
    const html = renderToStaticMarkup(<CounterBar counts={counts} active={[]} />);
    expect(html).toContain("overflow-x-auto");
    expect(html).toContain("snap-x");
    expect(html).toContain("min-h-11");
  });
});

describe("Progress", () => {
  it("is a thin bar with no transition", () => {
    const html = renderToStaticMarkup(<ProgressBar decided={340} total={1000} />);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="340"');
    expect(html).toContain('aria-valuemax="1000"');
    expect(html).toContain("width:34%");
    expect(html).not.toMatch(/transition|animate|duration-/);
  });

  it("writes the progress announcement", () => {
    expect(progressAnnouncement(counts, 1000)).toBe("Checked 322 of 1,000 links. 2 vampires, 12 ghosts, 4 zombies.");
    expect(progressAnnouncement({ ...counts, vampire: 1, ghost: 0, zombie: 0 }, 10)).toBe("Checked 305 of 10 links. 1 vampire.");
  });

  it("announces progress at most every 5 s, and selection or completion at once", () => {
    let s = nextAnnouncement(undefined, { text: "Checked 1 of 9 links.", urgent: false }, 0);
    expect(s.text).toBe("Checked 1 of 9 links.");
    s = nextAnnouncement(s, { text: "Checked 2 of 9 links.", urgent: false }, 1000);
    expect(s.text).toBe("Checked 1 of 9 links.");
    expect(s.waiting).toBe("Checked 2 of 9 links.");
    expect(s.dueAt).toBe(PROGRESS_INTERVAL_MS);
    s = nextAnnouncement(s, { text: "Showing: Vampire, README.md line 14", urgent: true }, 1500);
    expect(s.text).toBe("Showing: Vampire, README.md line 14");
    s = nextAnnouncement(s, { text: "Checked 3 of 9 links.", urgent: false }, 7000);
    expect(s.text).toBe("Checked 3 of 9 links.");
  });

  it("renders one polite live region", () => {
    const html = renderToStaticMarkup(<LiveRegion progress="Checked 1 of 9 links." />);
    expect(html.match(/aria-live="polite"/g)?.length).toBe(1);
    expect(html).toContain("Checked 1 of 9 links.");
  });
});

describe("Filters", () => {
  it("offers the file filter inline from 640 px and in a sheet below", () => {
    const html = renderToStaticMarkup(<Filters files={["README.md", "docs/api.md"]} file="docs/api.md" fileFilterId="file-filter" sheetOpen={false} />);
    expect(html).toContain('id="file-filter"');
    expect(html).toContain("All files");
    expect(html).toMatch(/<option value="docs\/api.md" selected="">/);
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>/);
    expect(html).toContain("sm:hidden");
    expect(html).toContain("<dialog");
    expect(html).toContain("hidden sm:flex");
  });

  it("puts the counters in the sheet when they are given", () => {
    const html = renderToStaticMarkup(
      <Filters files={[]} fileFilterId="f" sheetOpen={false}>
        <CounterBar counts={counts} active={[]} />
      </Filters>,
    );
    expect(html.indexOf("<dialog")).toBeLessThan(html.indexOf("Vampire"));
  });
});
