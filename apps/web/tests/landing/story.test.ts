import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { forLanding } from "../../lib/compare/comparison";
import { featuredRepair, wipeStory, wipeValueText } from "../../lib/landing/story";
import { featuredHeading, loadFeaturedLink, validateFeatured, type FeaturedLink } from "../../lib/scan/demo";

const webDir = join(dirname(fileURLToPath(import.meta.url)), "../..");
const link = validateFeatured(JSON.parse(readFileSync(join(webDir, "demo/featured.json"), "utf8")));
const comparison = forLanding(loadFeaturedLink(link));

function variant(edit: (copy: FeaturedLink) => void): FeaturedLink {
  const copy = structuredClone(link);
  edit(copy);
  return copy;
}

describe("wipeStory", () => {
  const story = wipeStory(link, comparison);

  it("names the repository only by its label, with the date it was linked, and gives the address as written", () => {
    expect(story.heading).toBe(featuredHeading(link));
    expect(story.heading).toBe("A popular interview guide on GitHub linked this page on 20 September 2017.");
    expect(story.url).toBe(link.plan.occurrences[0].url);
  });

  it("sets the then side as a page: the archived title, about 60 words cut at a word, and the archive date", () => {
    expect(story.then.title).toBe("8 Things You Need to Know Before a System Design Interview");
    expect(story.then.text.endsWith("…")).toBe(true);
    const words = story.then.text.replace(/…$/, "").trim().split(/\s+/);
    expect(words).toHaveLength(60);
    expect(link.finding.evidence.seance?.archiveText.startsWith(words.join(" "))).toBe(true);
    expect(story.then.archivedOn).toBe("11 August 2018");
  });

  it("leaves the title out when the archive has none", () => {
    const untitled = variant((c) => {
      if (c.recall?.seance?.ran && c.recall.seance.evidence) delete c.recall.seance.evidence.archiveTitle;
      if (c.finding.evidence.seance) delete c.finding.evidence.seance.archiveTitle;
    });
    expect(wipeStory(untitled, forLanding(loadFeaturedLink(untitled))).then.title).toBeUndefined();
  });

  it("sets the now side as the plain sentence and the quote of at most 14 words", () => {
    expect(story.now.headline).toBe(comparison.now.statement.headline);
    expect(story.now.quote).toBe("Best Offshore Sportsbook for US Players 2025: Top-Rated Betting Sites Online In 2025");
    expect(story.now.quote?.split(/\s+/).length).toBeLessThanOrEqual(14);
    expect(story.now.checkedOn).toBe("3 December 2026");
  });

  it("puts the three dates on the scale in time order, from the saved data", () => {
    expect(story.dates).toEqual([
      { kind: "linked", date: "2017-09-20", label: "Linked 20 September 2017" },
      { kind: "archived", date: "2018-08-11", label: "Archived 11 August 2018" },
      { kind: "checked", date: "2026-12-03", label: "Checked 3 December 2026" },
    ]);
  });

  it("leaves out the linked date when the saved data has none", () => {
    const undated = variant((c) => {
      delete c.plan.targets[0].linkedAt;
      delete c.plan.occurrences[0].linkedAt;
    });
    const s = wipeStory(undated, forLanding(loadFeaturedLink(undated)));
    expect(s.dates.map((d) => d.kind)).toEqual(["archived", "checked"]);
  });

  it("refuses a featured link without archived text, since the wipe has nothing to show then", () => {
    const empty = variant((c) => {
      delete c.recall;
      delete c.finding.evidence.seance;
    });
    expect(() => wipeStory(empty, forLanding(loadFeaturedLink(empty)))).toThrow(/archived text/);
  });
});

describe("wipeValueText", () => {
  const story = wipeStory(link, comparison);

  it("says which date each part of the frame shows", () => {
    expect(wipeValueText(100, story)).toBe("The page as archived on 11 August 2018");
    expect(wipeValueText(0, story)).toBe("The address as checked on 3 December 2026");
    expect(wipeValueText(50, story)).toBe("Left 50%: the page on 11 August 2018. Right 50%: the address on 3 December 2026");
    expect(wipeValueText(30, story)).toBe("Left 30%: the page on 11 August 2018. Right 70%: the address on 3 December 2026");
  });

  it("rounds and clamps the value", () => {
    expect(wipeValueText(49.6, story)).toContain("Left 50%");
    expect(wipeValueText(140, story)).toBe(wipeValueText(100, story));
    expect(wipeValueText(-3, story)).toBe(wipeValueText(0, story));
  });
});

describe("featuredRepair", () => {
  it("replaces the address as written with the archived copy the séance checked, as a snapshot pin", () => {
    const repair = featuredRepair(link);
    expect(repair).toBeDefined();
    expect(repair?.removed).toBe("http://blog.gainlo.co/index.php/2015/10/22/8-things-you-need-to-know-before-system-design-interviews/");
    expect(repair?.fix).toEqual({
      url: "https://web.archive.org/web/20180811204926/http://blog.gainlo.co/index.php/2015/10/22/8-things-you-need-to-know-before-system-design-interviews/",
      confidence: 0.9,
      source: "snapshot-pin",
      autoApply: true,
    });
  });

  it("uses the finding's own replacing fix when it has one", () => {
    const fixed = variant((c) => {
      c.finding.fixes = [{ url: "https://example.org/moved", confidence: 0.98, source: "live-redirect", autoApply: true }];
    });
    expect(featuredRepair(fixed)?.fix.url).toBe("https://example.org/moved");
  });

  it("gives no repair when there is nothing safe to put in place of the address", () => {
    const none = variant((c) => {
      c.finding.fixes = [{ url: "", confidence: 0.9, source: "unlink", autoApply: true }];
      c.finding.reasonCode = "parked";
      delete c.finding.evidence.seance;
    });
    expect(featuredRepair(none)).toBeUndefined();
  });
});
