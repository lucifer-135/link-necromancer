import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseInput } from "../src/input.js";
import {
  buildRepoList,
  DEFAULT_COUNT,
  SEARCH_QUERY,
  searchUrl,
  selectionMethod,
  serializeInput,
} from "../src/select.js";

function page(names: string[], extra: Record<string, unknown> = {}) {
  return { total_count: 9999, incomplete_results: false, items: names.map((full_name) => ({ full_name, private: false, ...extra })) };
}

describe("searchUrl", () => {
  it("asks GitHub search for the most-starred non-fork repositories", () => {
    const url = new URL(searchUrl(3));
    expect(url.origin + url.pathname).toBe("https://api.github.com/search/repositories");
    expect(url.searchParams.get("q")).toBe(SEARCH_QUERY);
    expect(SEARCH_QUERY).toBe("stars:>=1000 fork:false is:public");
    expect(url.searchParams.get("sort")).toBe("stars");
    expect(url.searchParams.get("order")).toBe("desc");
    expect(url.searchParams.get("per_page")).toBe("100");
    expect(url.searchParams.get("page")).toBe("3");
  });
});

describe("buildRepoList", () => {
  it("takes repositories in the order returned, across pages, up to the count", async () => {
    const requested: string[] = [];
    const pages = [
      page(Array.from({ length: 100 }, (_, i) => `a${i}/r`)),
      page(Array.from({ length: 100 }, (_, i) => `b${i}/r`)),
    ];
    const input = await buildRepoList(
      async (url) => {
        requested.push(url);
        return pages[requested.length - 1];
      },
      { date: "2026-12-03", count: 150 },
    );
    expect(requested).toEqual([searchUrl(1), searchUrl(2)]);
    expect(input.repos).toHaveLength(150);
    expect(input.repos[0]).toBe("a0/r");
    expect(input.repos[149]).toBe("b49/r");
    expect(input.selectedAt).toBe("2026-12-03");
    expect(input.method).toBe(selectionMethod(150));
  });

  it("skips duplicates across pages, names failing the slug rules and private entries", async () => {
    const pages = [
      { items: [{ full_name: "a/r" }, { full_name: "bad..owner/x" }, { full_name: "p/q", private: true }, { full_name: 7 }] },
      page(["A/R", "c/d"]),
      page([]),
    ];
    let i = 0;
    const input = await buildRepoList(async () => pages[i++], { date: "2026-12-03", count: 10 });
    expect(input.repos).toEqual(["a/r", "c/d"]);
  });

  it("stops after 10 pages, the GitHub search limit", async () => {
    let calls = 0;
    await buildRepoList(
      async () => {
        calls++;
        return page([`o${calls}/r`]);
      },
      { date: "2026-12-03", count: 1000 },
    );
    expect(calls).toBe(10);
  });

  it("rejects a malformed response and a bad count", async () => {
    await expect(buildRepoList(async () => ({ nope: true }), { date: "2026-12-03" })).rejects.toThrow();
    await expect(buildRepoList(async () => page([]), { date: "2026-12-03", count: 0 })).rejects.toThrow();
    await expect(buildRepoList(async () => page([]), { date: "2026-12-03", count: 1001 })).rejects.toThrow();
  });

  it("produces input that parseInput accepts", async () => {
    const input = await buildRepoList(async () => page(["x/y", "z/w"]), { date: "2026-12-03", count: 2 });
    const text = serializeInput(input);
    expect(text.endsWith("\n")).toBe(true);
    expect(text).not.toContain("\r");
    expect(parseInput(new TextEncoder().encode(text))).toEqual(input);
  });
});

describe("default sample size", () => {
  it("is 100 repositories", async () => {
    expect(DEFAULT_COUNT).toBe(100);
    let calls = 0;
    const input = await buildRepoList(
      async () => {
        calls++;
        return page(Array.from({ length: 100 }, (_, i) => `p${calls}x${i}/r`));
      },
      { date: "2026-12-03" },
    );
    expect(input.repos).toHaveLength(100);
    expect(calls).toBe(1);
    expect(input.method).toBe(selectionMethod(100));
    expect(input.method).toContain("The 100 public GitHub repositories");
  });
});

describe("committed repos.json", () => {
  it("is valid input with the selection method and date", () => {
    const bytes = readFileSync(new URL("../repos.json", import.meta.url));
    const input = parseInput(bytes);
    expect(input.method).toBe(selectionMethod(100));
    expect(input.selectedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
