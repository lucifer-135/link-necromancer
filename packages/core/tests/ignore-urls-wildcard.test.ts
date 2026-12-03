/**
 * `ignoreUrls` entries are wildcard patterns (`*` matches any run of
 * characters), never regular expressions: a config file can come from a
 * hostile repository, and a regex could hang the scan.
 */

import { describe, expect, it } from "vitest";
import { validateConfig } from "../src/config.js";
import { extractUrlsWithSkipped } from "../src/extract/index.js";
import { makeMockBlameProvider } from "../src/ports/mocks/index.js";

const blame = makeMockBlameProvider(null);

describe("ignoreUrls wildcard patterns", () => {
  it("validateConfig accepts patterns that are not valid regular expressions", () => {
    expect(validateConfig({ ignoreUrls: ["https://acme.dev/(*", "[unclosed"] })).toEqual({
      ignoreUrls: ["https://acme.dev/(*", "[unclosed"],
    });
  });

  it("validateConfig accepts a catastrophic regex as a harmless literal pattern", () => {
    expect(validateConfig({ ignoreUrls: ["(a+)+$"] }).ignoreUrls).toEqual(["(a+)+$"]);
  });

  it("the extractor skips URLs whose canonical form matches a wildcard", async () => {
    const md = Buffer.from(
      "[a](https://acme.dev/private/x) [b](https://ACME.dev/private/y#top) [c](https://acme.dev/public)\n",
    );
    const out = await extractUrlsWithSkipped(md, "README.md", blame, { ignoreUrls: ["https://acme.dev/private/*"] });
    expect(out.occurrences.map((o) => o.url)).toEqual(["https://acme.dev/public"]);
    expect(out.skipped.map((f) => [f.canonicalUrl, f.verdict, f.reasonCode])).toEqual([
      ["https://acme.dev/private/x", "unknown", "skipped"],
      ["https://acme.dev/private/y", "unknown", "skipped"],
    ]);
  });

  it("regex syntax is literal and a pattern must match the whole canonical URL", async () => {
    const md = Buffer.from("[a](https://acme.dev/x)\n");
    const asRegex = await extractUrlsWithSkipped(md, "README.md", blame, { ignoreUrls: ["acme\\.dev"] });
    expect(asRegex.occurrences).toHaveLength(1);
    const partial = await extractUrlsWithSkipped(md, "README.md", blame, { ignoreUrls: ["acme.dev"] });
    expect(partial.occurrences).toHaveLength(1);
    const whole = await extractUrlsWithSkipped(md, "README.md", blame, { ignoreUrls: ["*acme.dev*"] });
    expect(whole.occurrences).toHaveLength(0);
  });
});
