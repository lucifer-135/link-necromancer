import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { HttpError } from "../lib/http/errors";
import { formatRepoUrl, OWNER_PATTERN, parseRepoUrl, REPO_PATTERN } from "../lib/repo-url";

describe("parseRepoUrl", () => {
  it.each([
    ["https://github.com/octocat/hello", "octocat", "hello"],
    ["https://github.com/octocat/hello/", "octocat", "hello"],
    ["https://github.com/octocat/hello.git", "octocat", "hello"],
    ["https://github.com/octocat/hello/tree/main/docs", "octocat", "hello"],
    ["https://github.com/octocat/hello/tree/main", "octocat", "hello"],
    ["https://www.github.com/octocat/hello", "octocat", "hello"],
    ["http://github.com/octocat/hello", "octocat", "hello"],
    ["HTTPS://GitHub.com/octocat/hello", "octocat", "hello"],
    ["  https://github.com/octocat/hello  ", "octocat", "hello"],
    ["https://github.com/a-b-c/my.repo_name-1", "a-b-c", "my.repo_name-1"],
    ["https://github.com/octocat/hello?tab=readme", "octocat", "hello"],
    ["https://github.com/octocat/hello#readme", "octocat", "hello"],
  ])("accepts %s", (input, owner, repo) => {
    expect(parseRepoUrl(input)).toEqual({ owner, repo });
  });

  it.each([
    ["other host", "https://gitlab.com/octocat/hello"],
    ["look-alike host", "https://github.com.evil.example/octocat/hello"],
    ["gist", "https://gist.github.com/octocat/abc123"],
    ["api host", "https://api.github.com/repos/octocat/hello"],
    ["dot-dot repo", "https://github.com/octocat/.."],
    ["encoded dot-dot", "https://github.com/octocat/%2e%2e"],
    ["dot repo", "https://github.com/octocat/."],
    ["owner too long", `https://github.com/${"a".repeat(40)}/hello`],
    ["repo too long", `https://github.com/octocat/${"r".repeat(101)}`],
    ["owner starting with dash", "https://github.com/-octocat/hello"],
    ["userinfo", "https://user:pass@github.com/octocat/hello"],
    ["username only", "https://user@github.com/octocat/hello"],
    ["port", "https://github.com:8443/octocat/hello"],
    ["owner only", "https://github.com/octocat"],
    ["blob path", "https://github.com/octocat/hello/blob/main/README.md"],
    ["empty segment", "https://github.com//octocat/hello"],
    ["ftp scheme", "ftp://github.com/octocat/hello"],
    ["no scheme", "github.com/octocat/hello"],
    ["javascript", "javascript:alert(1)"],
    ["empty", ""],
    ["percent in name", "https://github.com/octocat/hel%20lo"],
    ["just .git", "https://github.com/octocat/.git"],
    ["very long input", `https://github.com/octocat/hello/tree/${"x".repeat(5000)}`],
  ])("rejects %s", (_label, input) => {
    expect(() => parseRepoUrl(input)).toThrow(HttpError);
    try {
      parseRepoUrl(input);
    } catch (e) {
      expect(e).toBeInstanceOf(HttpError);
      expect((e as HttpError).status).toBe(400);
      expect((e as HttpError).code).toBe("invalid-repo-url");
    }
  });

  it("property 17: returns names matching the patterns or throws, never another host", () => {
    const host = fc.constantFrom(
      "github.com",
      "www.github.com",
      "gist.github.com",
      "example.com",
      "github.co",
      "githubusercontent.com",
    );
    const segment = fc.stringMatching(/^[A-Za-z0-9._%-]{0,45}$/);
    const suffix = fc.constantFrom("", "/", ".git", "/tree/main", "/blob/x", "/../x");
    fc.assert(
      fc.property(
        fc.constantFrom("http", "https", "ftp"),
        host,
        segment,
        segment,
        suffix,
        (scheme, h, o, r, s) => {
          const input = `${scheme}://${h}/${o}/${r}${s}`;
          let parsed: { owner: string; repo: string } | undefined;
          try {
            parsed = parseRepoUrl(input);
          } catch (e) {
            expect(e).toBeInstanceOf(HttpError);
            return;
          }
          expect(h === "github.com" || h === "www.github.com").toBe(true);
          expect(scheme === "http" || scheme === "https").toBe(true);
          expect(OWNER_PATTERN.test(parsed.owner)).toBe(true);
          expect(REPO_PATTERN.test(parsed.repo)).toBe(true);
          expect(parsed.repo).not.toBe(".");
          expect(parsed.repo).not.toBe("..");
        },
      ),
      { numRuns: 500 },
    );
  });

  it("property 17: format then parse returns the same value", () => {
    const owner = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/);
    const repo = fc
      .stringMatching(/^[A-Za-z0-9._-]{1,100}$/)
      .filter((r) => r !== "." && r !== ".." && !r.toLowerCase().endsWith(".git"));
    fc.assert(
      fc.property(owner, repo, (o, r) => {
        expect(parseRepoUrl(formatRepoUrl({ owner: o, repo: r }))).toEqual({ owner: o, repo: r });
      }),
      { numRuns: 500 },
    );
  });
});
