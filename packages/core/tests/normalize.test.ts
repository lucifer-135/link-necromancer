/**
 * Tests for src/normalize/ — normalizeUrl, extractFragment, and IDN helpers.
 *
 * Run order:
 *   1. Write tests (this file) — expect red.
 *   2. Implement src/normalize/index.ts and src/normalize/idn.ts — go green.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { normalizeUrl, extractFragment } from "../src/normalize/index.js";
import { charIndexToByteOffset } from "../src/normalize/idn.js";

// ── Basic unit tests ──────────────────────────────────────────────────────────

describe("normalizeUrl — scheme and host lowercasing", () => {
  it("lowercases the scheme", () => {
    expect(normalizeUrl("HTTP://Example.COM/path")).toBe(
      "http://example.com/path",
    );
  });

  it("lowercases the host", () => {
    expect(normalizeUrl("https://EXAMPLE.COM/Path")).toBe(
      "https://example.com/Path",
    );
  });

  it("lowercases both scheme and host", () => {
    expect(normalizeUrl("HTTPS://WWW.EXAMPLE.COM/")).toBe(
      "https://www.example.com/",
    );
  });
});

describe("normalizeUrl — default port stripping", () => {
  it("strips port 80 from http URLs", () => {
    expect(normalizeUrl("http://example.com:80/path")).toBe(
      "http://example.com/path",
    );
  });

  it("strips port 443 from https URLs", () => {
    expect(normalizeUrl("https://example.com:443/path")).toBe(
      "https://example.com/path",
    );
  });

  it("keeps port 8080 on http URLs", () => {
    expect(normalizeUrl("http://example.com:8080/path")).toBe(
      "http://example.com:8080/path",
    );
  });

  it("keeps port 8443 on https URLs", () => {
    expect(normalizeUrl("https://example.com:8443/path")).toBe(
      "https://example.com:8443/path",
    );
  });

  it("does NOT strip port 443 from http URLs", () => {
    expect(normalizeUrl("http://example.com:443/path")).toBe(
      "http://example.com:443/path",
    );
  });

  it("does NOT strip port 80 from https URLs", () => {
    expect(normalizeUrl("https://example.com:80/path")).toBe(
      "https://example.com:80/path",
    );
  });
});

describe("normalizeUrl — fragment stripping", () => {
  it("strips the fragment", () => {
    expect(normalizeUrl("https://example.com/page#section")).toBe(
      "https://example.com/page",
    );
  });

  it("strips an empty fragment", () => {
    expect(normalizeUrl("https://example.com/page#")).toBe(
      "https://example.com/page",
    );
  });

  it("strips fragment from URL with query", () => {
    expect(normalizeUrl("https://example.com/page?q=1#anchor")).toBe(
      "https://example.com/page?q=1",
    );
  });
});

describe("normalizeUrl — IDN / punycode conversion", () => {
  it("converts a Unicode host to ACE form", () => {
    // münchen.de → xn--mnchen-3ya.de
    const result = normalizeUrl("https://münchen.de/path");
    expect(result).toBe("https://xn--mnchen-3ya.de/path");
  });

  it("leaves an already-ACE host unchanged", () => {
    expect(normalizeUrl("https://xn--mnchen-3ya.de/path")).toBe(
      "https://xn--mnchen-3ya.de/path",
    );
  });

  it("converts Japanese host to punycode", () => {
    // ドメイン.jp is a known IDN
    const result = normalizeUrl("https://ドメイン.jp/");
    expect(result).toMatch(/^https:\/\/xn--/);
    expect(result).toMatch(/\.jp\/$/u);
  });
});

describe("normalizeUrl — percent-encoding normalisation", () => {
  it("decodes over-encoded safe characters", () => {
    // %2F inside a path component is valid but %41 (A) is over-encoded
    expect(normalizeUrl("https://example.com/%41%42%43")).toBe(
      "https://example.com/ABC",
    );
  });

  it("preserves necessary percent-encoding", () => {
    // space must remain encoded
    expect(normalizeUrl("https://example.com/path%20with%20spaces")).toBe(
      "https://example.com/path%20with%20spaces",
    );
  });
});

// ── Review-focus test: three spellings → one canonical URL ───────────────────

describe("normalizeUrl — review-focus: three spellings of one URL", () => {
  /**
   * The three spellings that should all produce the same canonical URL:
   * 1. IDN host: https://münchen.de:443/page#section
   * 2. Default port explicit: https://xn--mnchen-3ya.de:443/page
   * 3. Trailing fragment on ACE form: https://xn--mnchen-3ya.de/page#section
   */
  it("IDN host with default port and fragment equals ACE host, no port, no fragment", () => {
    const v1 = normalizeUrl("https://münchen.de:443/page#section");
    const v2 = normalizeUrl("https://xn--mnchen-3ya.de:443/page");
    const v3 = normalizeUrl("https://xn--mnchen-3ya.de/page#section");
    expect(v1).toBe(v2);
    expect(v2).toBe(v3);
    expect(v1).toBe("https://xn--mnchen-3ya.de/page");
  });
});

// ── extractFragment ───────────────────────────────────────────────────────────

describe("extractFragment", () => {
  it("returns undefined when no fragment", () => {
    expect(extractFragment("https://example.com/page")).toBeUndefined();
  });

  it("returns the fragment without the # character", () => {
    expect(extractFragment("https://example.com/page#section")).toBe("section");
  });

  it("returns empty string for a bare # with no identifier", () => {
    // empty fragment — still present, just empty
    expect(extractFragment("https://example.com/page#")).toBe("");
  });

  it("handles fragment with special characters", () => {
    expect(extractFragment("https://example.com/page#my-heading-1")).toBe(
      "my-heading-1",
    );
  });

  it("ignores query parameters in the URL", () => {
    expect(extractFragment("https://example.com/?q=foo#bar")).toBe("bar");
  });
});

// ── charIndexToByteOffset ─────────────────────────────────────────────────────

describe("charIndexToByteOffset", () => {
  it("gives correct offset for ASCII-only string", () => {
    const s = "hello world";
    // char index 5 → byte offset 5 (pure ASCII)
    expect(charIndexToByteOffset(s, 5)).toBe(5);
  });

  it("accounts for multi-byte UTF-8 characters before the index", () => {
    // '€' is U+20AC, encodes as 3 bytes in UTF-8
    const s = "€100";
    // char index 1 (the '1') → byte offset 3 (€ = 3 bytes)
    expect(charIndexToByteOffset(s, 1)).toBe(3);
  });

  it("accounts for a UTF-8 BOM at the start", () => {
    // BOM (U+FEFF) is 3 bytes in UTF-8 (EF BB BF)
    const bom = "\uFEFF";
    const s = bom + "ABC";
    // char index 1 (the 'A') → byte offset 3 (BOM = 3 bytes)
    expect(charIndexToByteOffset(s, 1)).toBe(3);
  });

  it("handles zero index", () => {
    expect(charIndexToByteOffset("hello", 0)).toBe(0);
  });

  it("handles index at end of string", () => {
    const s = "hi";
    expect(charIndexToByteOffset(s, s.length)).toBe(2);
  });
});

// ── Property-based tests (fast-check) ────────────────────────────────────────

describe("normalizeUrl — property: idempotence (R3.8)", () => {
  /**
   * For all valid URL strings u,
   * normalizeUrl(normalizeUrl(u)) === normalizeUrl(u)
   */
  it("double-normalizing produces the same result as single-normalizing", () => {
    // Generate valid http/https URLs
    const urlArb = fc.oneof(
      fc.webUrl({ withFragments: true }),
      fc.webUrl({ withFragments: false }),
    );

    fc.assert(
      fc.property(urlArb, (url) => {
        const once = normalizeUrl(url);
        const twice = normalizeUrl(once);
        return once === twice;
      }),
      { numRuns: 500 },
    );
  });
});

describe("normalizeUrl — property: equal URLs normalize equally (R3.9)", () => {
  /**
   * Pairs of URLs that represent the same resource should normalize to the same
   * canonical form. We generate them by taking a URL and adding/removing a
   * default port or fragment to create an equivalent.
   */
  it("http URL with and without :80 normalize to the same value", () => {
    const pathArb = fc.webUrl({ withFragments: false }).filter((u) =>
      u.startsWith("http://"),
    );

    fc.assert(
      fc.property(pathArb, (url) => {
        const urlObj = new URL(url);
        // Build a twin with the default port explicitly set
        urlObj.port = "80";
        const withPort = urlObj.toString();
        return normalizeUrl(url) === normalizeUrl(withPort);
      }),
      { numRuns: 300 },
    );
  });

  it("https URL with and without :443 normalize to the same value", () => {
    const pathArb = fc.webUrl({ withFragments: false }).filter((u) =>
      u.startsWith("https://"),
    );

    fc.assert(
      fc.property(pathArb, (url) => {
        const urlObj = new URL(url);
        urlObj.port = "443";
        const withPort = urlObj.toString();
        return normalizeUrl(url) === normalizeUrl(withPort);
      }),
      { numRuns: 300 },
    );
  });

  it("URL with and without fragment normalize to the same canonical URL", () => {
    const pathArb = fc
      .webUrl({ withFragments: false })
      .chain((base) =>
        fc
          .string({ minLength: 1, maxLength: 20 })
          .filter((f) => /^[A-Za-z0-9_-]+$/.test(f))
          .map((frag) => ({ base, withFrag: `${base}#${frag}` })),
      );

    fc.assert(
      fc.property(pathArb, ({ base, withFrag }) => {
        return normalizeUrl(base) === normalizeUrl(withFrag);
      }),
      { numRuns: 300 },
    );
  });
});
