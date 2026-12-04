import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TimeWipe } from "../../components/landing/TimeWipe";
import type { WipeStory } from "../../lib/landing/story";

const STORY: WipeStory = {
  heading: "A popular interview guide on GitHub linked this page on 20 September 2017.",
  url: "http://blog.example.com/a-guide/",
  then: { title: "A guide to <interviews>", text: "What is the most frequently asked question …", archivedOn: "11 August 2018" },
  now: { headline: "The page now shows gambling content.", quote: "Best odds online", checkedOn: "3 December 2026" },
  dates: [
    { kind: "linked", date: "2017-09-20", label: "Linked 20 September 2017" },
    { kind: "archived", date: "2018-08-11", label: "Archived 11 August 2018" },
    { kind: "checked", date: "2026-12-03", label: "Checked 3 December 2026" },
  ],
};

const html = renderToStaticMarkup(<TimeWipe story={STORY} />);

describe("TimeWipe", () => {
  it("puts every text in the server HTML in the order then, now", () => {
    const at = (s: string) => {
      const i = html.indexOf(s);
      expect(i, s).toBeGreaterThanOrEqual(0);
      return i;
    };
    const heading = at(STORY.heading);
    const url = at(STORY.url);
    const title = at("A guide to &lt;interviews&gt;");
    const thenText = at("What is the most frequently asked question …");
    const archived = at("Archived by the Wayback Machine on 11 August 2018");
    const headline = at(STORY.now.headline);
    const quote = at("“Best odds online”");
    expect(heading).toBeLessThan(url);
    expect(url).toBeLessThan(title);
    expect(title).toBeLessThan(thenText);
    expect(thenText).toBeLessThan(archived);
    expect(archived).toBeLessThan(headline);
    expect(headline).toBeLessThan(quote);
  });

  it("shows the address as plain text, never as a link", () => {
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("href=");
  });

  it("is one native range input labelled Drag through time, standing in the middle", () => {
    const inputs = html.match(/<input[^>]*>/g) ?? [];
    expect(inputs).toHaveLength(1);
    const input = inputs[0] ?? "";
    expect(input).toContain('type="range"');
    expect(input).toContain('min="0"');
    expect(input).toContain('max="100"');
    expect(input).toContain('value="50"');
    expect(input).toContain('aria-valuetext="Left 50%: the page on 11 August 2018. Right 50%: the address on 3 December 2026"');
    const id = /id="([^"]+)"/.exec(input)?.[1];
    expect(html).toContain(`<label for="${id}"`);
    expect(html).toMatch(/<label[^>]*>Drag through time<\/label>/);
  });

  it("puts the date scale in the same control: the input is described by it", () => {
    const input = (html.match(/<input[^>]*>/g) ?? [])[0] ?? "";
    const described = /aria-describedby="([^"]+)"/.exec(input)?.[1];
    expect(described).toBeDefined();
    const scale = new RegExp(`<ol id="${described}"[^>]*>(.*?)</ol>`).exec(html)?.[1] ?? "";
    for (const d of STORY.dates) {
      expect(scale).toContain(`<time dateTime="${d.date}"`);
      expect(scale).toContain(d.label);
    }
  });

  it("leaves the cut to CSS until script runs: no inline --cut, and the intro marked pending", () => {
    expect(html).not.toContain("--cut:");
    expect(html).toMatch(/class="time-wipe[^"]*" data-intro="pending"/);
  });

  it("cuts the two layers with clip-path from the same variable", () => {
    expect(html).toContain("[clip-path:inset(0_calc(100%-var(--cut))_0_0)]");
    expect(html).toContain("[clip-path:inset(0_0_0_var(--cut))]");
  });

  it("hides the repeated big dates and the drawn handle from assistive technology", () => {
    for (const m of html.matchAll(/<(span|div)[^>]*data-decor[^>]*>/g)) expect(m[0]).toContain('aria-hidden="true"');
    expect(html.match(/data-decor/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it("grows up to 1400 px wide, and its text grows with it", () => {
    const section = /<section[^>]*class="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(section.split(" ")).toEqual(expect.arrayContaining(["plate", "w-full", "max-w-[1400px]"]));
    const classOf = (needle: string) => {
      const i = html.indexOf(needle);
      const open = html.lastIndexOf("<", i);
      return /class="([^"]*)"/.exec(html.slice(open, i))?.[1]?.split(" ") ?? [];
    };
    expect(classOf("What is the most frequently asked question")).toEqual(expect.arrayContaining(["md:text-quote", "2xl:text-xl", "2xl:font-normal"]));
    expect(classOf("A guide to &lt;interviews&gt;")).toEqual(expect.arrayContaining(["md:text-title", "2xl:text-2xl"]));
    expect(classOf(STORY.now.headline)).toEqual(expect.arrayContaining(["md:text-base", "2xl:text-xl", "2xl:font-normal"]));
    expect(classOf("“Best odds online”")).toEqual(expect.arrayContaining(["md:text-2xl", "2xl:text-display-sm"]));
    expect(html).toContain("2xl:h-[34rem]");
  });

  it("works without a title or a quote", () => {
    const bare = renderToStaticMarkup(
      <TimeWipe story={{ ...STORY, then: { text: "Words.", archivedOn: "1 May 2018" }, now: { headline: "Gone.", checkedOn: "2 May 2026" } }} />,
    );
    expect(bare).toContain("Words.");
    expect(bare).not.toContain("“");
  });
});
