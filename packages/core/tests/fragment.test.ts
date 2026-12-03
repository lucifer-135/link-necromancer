/**
 * Tests for src/check/fragment.ts: anchor lookup in the fetched DOM.
 */

import { describe, it, expect } from "vitest";
import {
  checkFragment,
  checkFragments,
  FRAGMENT_MISSING_CONFIDENCE,
  githubSlug,
  indexAnchors,
} from "../src/check/fragment.js";
import { MAX_ELEMENTS } from "../src/seance/readability.js";

const BODY_TEXT = `<p>This page has plenty of ordinary readable text so it is clearly
  server-rendered and the anchor check can trust what it sees in the markup.</p>`;

const PAGE = `<html><body>
  ${BODY_TEXT}
  <h2 id="install">Install</h2>
  <a name="legacy-anchor"></a>
  <section id="Mixed_Case">Mixed</section>
  <h3 id="caf%C3%A9-raw">raw</h3>
  <h3 id="café">Café</h3>
</body></html>`;

/** GitHub-rendered README: ids carry the user-content- prefix. */
const GITHUB_README = `<html><body><article class="markdown-body">
  ${BODY_TEXT}
  <div class="markdown-heading"><h2 class="heading-element">Getting Started</h2>
  <a id="user-content-getting-started" class="anchor" href="#getting-started"></a></div>
  <div class="markdown-heading"><h2 class="heading-element">API: v2 (beta)</h2>
  <a id="user-content-api-v2-beta" class="anchor" href="#api-v2-beta"></a></div>
</article></body></html>`;

/** Headings without ids (ids are added client-side by some renderers). */
const HEADINGS_ONLY = `<html><body>${BODY_TEXT}<h2>Configuration Options</h2><h3>Fail On</h3></body></html>`;

const JS_SHELL = `<html><head><script src="/app.js"></script></head><body><div id="root"></div></body></html>`;

describe("githubSlug", () => {
  it("lowercases, replaces non-alphanumerics with hyphens and collapses runs", () => {
    expect(githubSlug("Getting Started")).toBe("getting-started");
    expect(githubSlug("API: v2 (beta)")).toBe("api-v2-beta");
    expect(githubSlug("a  --  b")).toBe("a-b");
    expect(githubSlug("Ünïcode Heading")).toBe("ünïcode-heading");
  });
});

describe("checkFragment", () => {
  it("exports confidence 0.95", () => {
    expect(FRAGMENT_MISSING_CONFIDENCE).toBe(0.95);
  });

  it("accepts id=<fragment>", () => {
    expect(checkFragment("install", PAGE, "https://acme.com/docs").status).toBe("found");
  });

  it("accepts name=<fragment>", () => {
    expect(checkFragment("legacy-anchor", PAGE, "https://acme.com/docs").status).toBe("found");
  });

  it("matches ids case-sensitively first and accepts percent-encoded fragments", () => {
    expect(checkFragment("Mixed_Case", PAGE, "https://acme.com/docs").status).toBe("found");
    expect(checkFragment("caf%C3%A9", PAGE, "https://acme.com/docs").status).toBe("found");
  });

  it("reports zombie/fragment-missing at 0.95 when nothing matches", () => {
    const r = checkFragment("uninstall", PAGE, "https://acme.com/docs");
    expect(r.status).toBe("missing");
    expect(r.candidate).toEqual({
      verdict: "zombie",
      reasonCode: "fragment-missing",
      confidence: 0.95,
    });
  });

  describe("GitHub id forms", () => {
    const url = "https://github.com/acme/widgets";
    it("accepts id=user-content-<fragment>", () => {
      expect(checkFragment("getting-started", GITHUB_README, url).status).toBe("found");
    });
    it("accepts the heading-slug form of the fragment", () => {
      expect(checkFragment("Getting-Started", GITHUB_README, url).status).toBe("found");
      expect(checkFragment("API:-v2-(beta)", GITHUB_README, url).status).toBe("found");
    });
    it("accepts the plain id form on a GitHub page", () => {
      const html = `<html><body>${BODY_TEXT}<h2 id="usage">Usage</h2></body></html>`;
      expect(checkFragment("usage", html, url).status).toBe("found");
    });
    it("still reports a genuinely missing heading on GitHub", () => {
      expect(checkFragment("contributing", GITHUB_README, url).status).toBe("missing");
    });
    it("accepts user-content ids that only appear in an embedded JSON payload", () => {
      const html = `<html><body>${BODY_TEXT}<script type="application/json" data-target="react-app.embeddedData">
        {"richText":"<h2 tabindex=\\"-1\\" class=\\"heading-element\\">Roadmap</h2><a id=\\"user-content-roadmap\\" class=\\"anchor\\"></a>"}
        </script></body></html>`;
      const blob = "https://github.com/acme/widgets/blob/main/README.md";
      expect(checkFragment("roadmap", html, blob).status).toBe("found");
    });
  });

  it("accepts a heading whose text slug equals the fragment slug", () => {
    expect(checkFragment("configuration-options", HEADINGS_ONLY, "https://acme.com/x").status).toBe(
      "found",
    );
    expect(checkFragment("fail-on", HEADINGS_ONLY, "https://acme.com/x").status).toBe("found");
  });

  describe("fragments that are not document anchors", () => {
    const url = "https://acme.com/docs";
    it.each([
      ["GitHub line anchor", "L10", "https://github.com/acme/widgets/blob/main/src/index.ts"],
      ["GitHub line range", "L10-L20", "https://github.com/acme/widgets/blob/main/src/index.ts"],
      ["GitHub line+column range", "L10C3-L12C8", "https://github.com/acme/widgets/blob/main/a.ts"],
      ["text fragment", ":~:text=hello%20world", url],
      ["text fragment with prefix and suffix", ":~:text=a-,b,-c", url],
      ["client-side route", "/settings/profile", url],
      ["hashbang route", "!/users/42", url],
      ["hashbang without slash", "!users", url],
      ["empty fragment", "", url],
      ["top of document", "top", url],
    ])("%s (#%s) is never reported missing", (_label, fragment, pageUrl) => {
      const r = checkFragment(fragment, PAGE, pageUrl);
      expect(r.status).toBe("skipped");
      expect(r.candidate).toBeUndefined();
    });

    it("checks the element part of a fragment that also carries a text directive", () => {
      expect(checkFragment("install:~:text=npm", PAGE, url).status).toBe("found");
      expect(checkFragment("gone:~:text=npm", PAGE, url).status).toBe("missing");
    });
  });

  it("does not judge a JavaScript-rendered page with no server-rendered content", () => {
    const r = checkFragment("install", JS_SHELL, "https://app.acme.com/");
    expect(r.status).toBe("skipped");
    expect(r.candidate).toBeUndefined();
  });

  it("accepts a prebuilt anchor index", () => {
    const index = indexAnchors(PAGE);
    expect(checkFragment("install", index, "https://acme.com/docs").status).toBe("found");
    expect(checkFragment("nope", index, "https://acme.com/docs").status).toBe("missing");
  });

  describe("GitHub comment and event anchors", () => {
    const issue = "https://github.com/acme/widgets/issues/42";
    it.each([
      "issuecomment-1234567",
      "issue-987654",
      "discussion_r123456",
      "discussioncomment-55",
      "pullrequestreview-777",
      "commitcomment-31",
      "event-9001",
      "diff-4f2a9c0d1e",
      "ref-commit-abc1234",
      "r1234567",
    ])("#%s is skipped on GitHub", (fragment) => {
      const r = checkFragment(fragment, PAGE, issue);
      expect(r.status).toBe("skipped");
      expect(r.candidate).toBeUndefined();
    });

    it("still checks those forms on other hosts", () => {
      expect(checkFragment("issuecomment-1234567", PAGE, "https://acme.com/forum").status).toBe("missing");
      expect(checkFragment("r1234567", PAGE, "https://acme.com/forum").status).toBe("missing");
    });

    it("does not skip lookalikes on GitHub", () => {
      expect(checkFragment("r12abc", PAGE, issue).status).toBe("missing");
      expect(checkFragment("reference", PAGE, issue).status).toBe("missing");
    });
  });

  describe("state fragments and other line anchor forms", () => {
    it.each([
      ["spreadsheet tab", "gid=0", "https://docs.google.com/spreadsheets/d/x/edit"],
      ["page number", "page=5", "https://acme.com/viewer"],
      ["video time", "t=30", "https://acme.com/video"],
      ["several pairs", "view=list&sort=desc", "https://acme.com/app"],
      ["GitLab line range", "L10-20", "https://gitlab.com/acme/widgets/-/blob/main/a.ts"],
      ["GitLab single line", "L10", "https://gitlab.com/acme/widgets/-/blob/main/a.ts"],
      ["Bitbucket line", "lines-10", "https://bitbucket.org/acme/widgets/src/main/a.ts"],
      ["Bitbucket line range", "lines-10:20", "https://bitbucket.org/acme/widgets/src/main/a.ts"],
    ])("%s (#%s) is skipped", (_label, fragment, pageUrl) => {
      const r = checkFragment(fragment, PAGE, pageUrl);
      expect(r.status).toBe("skipped");
      expect(r.candidate).toBeUndefined();
    });

    it("still checks fragments that only contain an equals sign without a key", () => {
      expect(checkFragment("=5", PAGE, "https://acme.com/docs").status).toBe("missing");
    });
  });

  describe("GitHub raw payload search", () => {
    const blob = "https://github.com/acme/widgets/blob/main/README.md";
    const payload = (anchorHtml: string): string =>
      `<html><body>${BODY_TEXT}<script type="application/json">{"richText":"${anchorHtml}"}</script></body></html>`;

    it("does not count a longer id that starts with the fragment", () => {
      const html = payload(`<a id=\\"user-content-installation\\" class=\\"anchor\\"></a>`);
      expect(checkFragment("install", html, blob).status).toBe("missing");
      expect(checkFragment("installation", html, blob).status).toBe("found");
    });

    it.each([
      ["escaped quote", `<a id=\\"user-content-install\\"></a>`],
      ["single quote", `<a id='user-content-install'></a>`],
      ["HTML entity", `&lt;a id=&quot;user-content-install&quot;&gt;`],
      ["whitespace", `<a name=user-content-install class=x></a>`],
      ["angle bracket", `<a id=user-content-install></a>`],
      ["unicode-escaped quote", `<a id=\\u0022user-content-install\\u0022></a>`],
    ])("accepts the id when it ends at a %s", (_label, anchorHtml) => {
      expect(checkFragment("install", payload(anchorHtml), blob).status).toBe("found");
    });
  });

  describe("single-page-app shells", () => {
    const words = `<p>${"Plenty of readable shell text that the server sends for every route. ".repeat(3)}</p>`;

    it("skips when the page is an SPA shell without heading ids", () => {
      const html = `<html><body><div id="root">${words}<h2>Overview</h2></div></body></html>`;
      const r = checkFragment("configuration", html, "https://app.acme.com/docs");
      expect(r.status).toBe("skipped");
      expect(r.candidate).toBeUndefined();
    });

    it("still reports a missing anchor when the shell has headings with ids", () => {
      const html = `<html><body><div id="root">${words}<h2 id="overview">Overview</h2></div></body></html>`;
      expect(checkFragment("configuration", html, "https://app.acme.com/docs").status).toBe("missing");
      expect(checkFragment("overview", html, "https://app.acme.com/docs").status).toBe("found");
    });
  });

  it("skips instead of reporting missing when the page was too large to parse completely", () => {
    const html = `${BODY_TEXT}${"<span>x</span>".repeat(MAX_ELEMENTS)}<h2 id="late">Late</h2>`;
    const r = checkFragment("late", html, "https://acme.com/docs");
    expect(r.status).toBe("skipped");
    expect(r.candidate).toBeUndefined();
  });
});

describe("checkFragments", () => {
  it("returns one result per distinct fragment, in first-seen order", () => {
    const results = checkFragments(
      ["install", "gone", undefined, "install", "also-gone", "gone"],
      PAGE,
      "https://acme.com/docs",
    );
    expect(results.map((r) => r.fragment)).toEqual(["install", "gone", "also-gone"]);
    expect(results.map((r) => r.status)).toEqual(["found", "missing", "missing"]);
    expect(results[1]!.candidate?.reasonCode).toBe("fragment-missing");
    expect(results[2]!.candidate?.reasonCode).toBe("fragment-missing");
  });

  it("returns nothing when no occurrence has a fragment", () => {
    expect(checkFragments([undefined, undefined], PAGE, "https://acme.com/docs")).toEqual([]);
  });
});
