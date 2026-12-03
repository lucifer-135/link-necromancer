import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Verdict } from "@link-necromancer/core/pure";
import { safeHref } from "../../lib/ui/safe-href";

const VERDICTS: Verdict[] = ["vampire", "ghost", "zombie", "wanderer", "alive", "unknown"];

describe("safeHref", () => {
  it.each([
    ["https://e.example/a?b=1#c", "https://e.example/a?b=1#c"],
    ["http://e.example", "http://e.example/"],
    ["HTTPS://E.EXAMPLE/x", "https://e.example/x"],
  ])("accepts %s", (input, out) => {
    expect(safeHref(input)).toBe(out);
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox",
    "file:///etc/passwd",
    "ftp://e.example/",
    "mailto:a@e.example",
    "/relative/path",
    "//e.example/proto-relative",
    "not a url",
    "",
  ])("rejects %s", (input) => {
    expect(safeHref(input)).toBeNull();
  });

  it("returns null for a vampire verdict and for a hostile final host", () => {
    expect(safeHref("https://e.example/", { verdict: "vampire" })).toBeNull();
    expect(safeHref("https://e.example/", { verdict: "ghost", hostile: true })).toBeNull();
    expect(safeHref("https://e.example/", { verdict: "ghost" })).toBe("https://e.example/");
  });

  it("property 18: null or a parsed http(s) URL; always null for vampire and hostile", () => {
    const input = fc.oneof(
      fc.webUrl(),
      fc.string(),
      fc
        .constantFrom("javascript:", "data:", "file:", "blob:", "about:")
        .chain((p) => fc.string().map((s) => p + s)),
    );
    fc.assert(
      fc.property(
        input,
        fc.option(fc.constantFrom(...VERDICTS), { nil: undefined }),
        fc.boolean(),
        (u, v, h) => {
          const out = safeHref(u, { verdict: v, hostile: h });
          if (v === "vampire" || h) {
            expect(out).toBeNull();
            return;
          }
          if (out !== null) {
            const p = new URL(out).protocol;
            expect(p === "http:" || p === "https:").toBe(true);
          }
        },
      ),
      { numRuns: 500 },
    );
  });
});
