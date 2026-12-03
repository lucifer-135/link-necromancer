import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiFetch } from "../../lib/ports/api-fetch";
import { BLAME_BATCH_SIZE, BLAME_CONCURRENCY, buildBlameQuery, prefetchBlame } from "../../lib/ports/blame";

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../fixtures/web/blame");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const REF = { owner: "octocat", repo: "haunted-docs", sha: SHA };
const TOKEN = "ghp_fixtureTokenValue000000000000000000";

interface GqlBody {
  query: string;
  variables: Record<string, string>;
}

interface Call {
  url: string;
  body: GqlBody;
  headers: Headers;
  signal: AbortSignal | undefined;
}

function ranges(file: string) {
  // Line n of file `docs/fN.md` was written on day n of 2020; one range per line 1-3.
  return [1, 2, 3].map((n) => ({
    startingLine: n,
    endingLine: n,
    commit: { oid: `${file.length}${n}`.padEnd(40, "0"), authoredDate: `2020-01-0${n}T00:00:00Z` },
  }));
}

/** Answers each aliased query from its variables; `reply` may override per call. */
function graphqlFetch(reply?: (call: Call, index: number) => Response | undefined | Promise<Response | undefined>) {
  const calls: Call[] = [];
  let active = 0;
  let maxActive = 0;
  const inner = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(String(init?.body)) as GqlBody;
    const call: Call = { url, body, headers: new Headers(init?.headers), signal: init?.signal ?? undefined };
    calls.push(call);
    const index = calls.length - 1;
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      await new Promise((r) => setTimeout(r, 5));
      const custom = await reply?.(call, index);
      if (custom) return custom;
      const object: Record<string, unknown> = {};
      for (const [name, value] of Object.entries(body.variables)) {
        if (/^p\d+$/.test(name)) object[`f${name.slice(1)}`] = { ranges: ranges(value) };
      }
      return Response.json({ data: { repository: { object } } });
    } finally {
      active--;
    }
  }) as typeof globalThis.fetch;
  return { fetch: createApiFetch({ fetch: inner }), calls, maxActive: () => maxActive };
}

const paths = (n: number) => Array.from({ length: n }, (_, i) => `docs/f${i}.md`);

afterEach(() => {
  vi.useRealTimers();
});

describe("buildBlameQuery", () => {
  it("aliases one blame field per file and passes paths as variables", () => {
    const q = buildBlameQuery(3);
    expect(q).toContain("$sha: GitObjectID!");
    expect(q).toContain("object(oid: $sha)");
    for (const i of [0, 1, 2]) {
      expect(q).toContain(`$p${i}: String!`);
      expect(q).toContain(`f${i}: blame(path: $p${i})`);
    }
    expect(q).toContain("commit { oid authoredDate }");
  });
});

describe("prefetchBlame", () => {
  it("sends one aliased GraphQL query per 5 files", async () => {
    expect(BLAME_BATCH_SIZE).toBe(5);
    const gql = graphqlFetch();
    await prefetchBlame({ fetch: gql.fetch, token: TOKEN }, REF, paths(23));
    expect(gql.calls).toHaveLength(5);
    for (const c of gql.calls) {
      expect(c.url).toBe("https://api.github.com/graphql");
      expect(c.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(c.body.variables).toMatchObject({ owner: "octocat", repo: "haunted-docs", sha: SHA });
    }
    const counts = gql.calls.map((c) => Object.keys(c.body.variables).filter((k) => /^p\d+$/.test(k)).length);
    expect(counts).toEqual([5, 5, 5, 5, 3]);
    expect(gql.calls.flatMap((c) => Object.entries(c.body.variables).filter(([k]) => /^p\d+$/.test(k)).map(([, v]) => v)))
      .toEqual(paths(23));
  });

  it("runs at most 6 queries at a time, so no more than 30 files are being blamed at once", async () => {
    expect(BLAME_CONCURRENCY).toBe(6);
    expect(BLAME_BATCH_SIZE * BLAME_CONCURRENCY).toBe(30);
    const gql = graphqlFetch();
    await prefetchBlame({ fetch: gql.fetch, token: TOKEN }, REF, paths(80));
    expect(gql.calls).toHaveLength(16);
    expect(gql.maxActive()).toBe(6);
  });

  it("halves the blame time of a 68-file repository when GitHub answers aliased fields one after another", async () => {
    vi.useFakeTimers();
    try {
      // 1 s per blamed file, served one field after another inside a query.
      const slow = (call: Call) => {
        const n = Object.keys(call.body.variables).filter((k) => /^p\d+$/.test(k)).length;
        return new Promise<Response>((resolve) => setTimeout(() => resolve(Response.json({ data: { repository: { object: {} } } })), n * 1000));
      };
      const timed = async (batchSize: number, concurrency: number) => {
        const gql = graphqlFetch(slow);
        const start = Date.now();
        const done = prefetchBlame({ fetch: gql.fetch, token: TOKEN }, REF, paths(68), { batchSize, concurrency });
        await vi.runAllTimersAsync();
        await done;
        return Date.now() - start;
      };
      const before = await timed(10, 3);
      const after = await timed(BLAME_BATCH_SIZE, BLAME_CONCURRENCY);
      expect(Math.floor(before / 1000)).toBe(28);
      expect(Math.floor(after / 1000)).toBe(15);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends nothing for no files", async () => {
    const gql = graphqlFetch();
    const blame = await prefetchBlame({ fetch: gql.fetch, token: TOKEN }, REF, []);
    expect(gql.calls).toHaveLength(0);
    expect(blame.failedFiles.size).toBe(0);
  });

  it("returns the range date and commit oid for a line, null outside the ranges", async () => {
    const fixture = readFileSync(join(FIXTURES, "two-files.json"), "utf8");
    const gql = graphqlFetch(() => new Response(fixture, { headers: { "content-type": "application/json" } }));
    const blame = await prefetchBlame({ fetch: gql.fetch, token: TOKEN }, REF, ["README.md", "docs/gone.md"]);
    expect(await blame.getLinkedAt("README.md", 3)).toEqual(new Date("2019-03-12T09:30:00Z"));
    expect(await blame.getLinkedAt("README.md", 6)).toEqual(new Date("2021-06-02T14:00:00Z"));
    expect(await blame.getLinkedAt("README.md", 10)).toBeNull();
    expect(blame.commitFor("README.md", 1)).toBe("abc1234def5678abc1234def5678abc1234def56");
    expect(blame.commitFor("README.md", 9)).toBe("fedcba9876543210fedcba9876543210fedcba98");
    expect(blame.commitFor("README.md", 10)).toBeUndefined();
    // The null alias marks only that file without blame.
    expect([...blame.failedFiles]).toEqual(["docs/gone.md"]);
    expect(await blame.getLinkedAt("docs/gone.md", 1)).toBeNull();
    expect(blame.commitFor("docs/gone.md", 1)).toBeUndefined();
    expect(await blame.getLinkedAt("never-asked.md", 1)).toBeNull();
  });

  it("marks every file of a failed query without blame and keeps the others", async () => {
    const gql = graphqlFetch((_call, i) => (i === 1 ? new Response("{}", { status: 502 }) : undefined));
    const blame = await prefetchBlame({ fetch: gql.fetch, token: TOKEN }, REF, paths(25));
    expect(blame.failedFiles.size).toBe(5);
    expect([...blame.failedFiles]).toEqual(paths(10).slice(5));
    expect(await blame.getLinkedAt("docs/f0.md", 2)).toEqual(new Date("2020-01-02T00:00:00Z"));
    expect(await blame.getLinkedAt("docs/f20.md", 1)).toEqual(new Date("2020-01-01T00:00:00Z"));
  });

  it("marks files without blame when the network fails or the body is not GraphQL data", async () => {
    const gql = graphqlFetch((_c, i) => {
      if (i === 0) throw new Error("socket hang up");
      return new Response("not json", { status: 200 });
    });
    const blame = await prefetchBlame({ fetch: gql.fetch, token: TOKEN }, REF, paths(15));
    expect(blame.failedFiles.size).toBe(15);
  });

  it("ignores malformed ranges", async () => {
    const gql = graphqlFetch(() =>
      Response.json({
        data: {
          repository: {
            object: {
              f0: {
                ranges: [
                  { startingLine: 1, endingLine: 2, commit: { oid: "a".repeat(40), authoredDate: "not a date" } },
                  { startingLine: "3", endingLine: 4, commit: { oid: "b".repeat(40), authoredDate: "2020-01-01T00:00:00Z" } },
                  { startingLine: 5, endingLine: 6, commit: { oid: "c".repeat(40), authoredDate: "2020-02-01T00:00:00Z" } },
                ],
              },
            },
          },
        },
      }),
    );
    const blame = await prefetchBlame({ fetch: gql.fetch, token: TOKEN }, REF, ["a.md"]);
    expect(await blame.getLinkedAt("a.md", 1)).toBeNull();
    expect(await blame.getLinkedAt("a.md", 3)).toBeNull();
    expect(await blame.getLinkedAt("a.md", 5)).toEqual(new Date("2020-02-01T00:00:00Z"));
  });

  it("marks a query slower than 20 s as failed", async () => {
    vi.useFakeTimers();
    const gql = graphqlFetch((call, i) =>
      i === 0
        ? new Promise<Response>((_resolve, reject) => {
            call.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          })
        : undefined,
    );
    const pending = prefetchBlame({ fetch: gql.fetch, token: TOKEN }, REF, paths(12));
    await vi.advanceTimersByTimeAsync(20_001);
    const blame = await pending;
    expect([...blame.failedFiles]).toEqual(paths(5));
    expect(await blame.getLinkedAt("docs/f11.md", 1)).toEqual(new Date("2020-01-01T00:00:00Z"));
  });

  it("stops at 60 s overall and marks unfinished and unsent files as failed", async () => {
    vi.useFakeTimers();
    // Every query takes 15 s: six run at a time, so three rounds (18 queries,
    // 90 files) finish before 60 s and the fourth round is cut off.
    const gql = graphqlFetch(
      (call) =>
        new Promise<Response | undefined>((resolveReply, reject) => {
          const t = setTimeout(() => resolveReply(undefined), 15_000);
          call.signal?.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new Error("aborted"));
          });
        }),
    );
    const pending = prefetchBlame({ fetch: gql.fetch, token: TOKEN }, REF, paths(200));
    await vi.advanceTimersByTimeAsync(60_100);
    const blame = await pending;
    expect(blame.failedFiles.size).toBe(110);
    expect(gql.calls).toHaveLength(24);
  });

  it("stops when the caller's signal aborts", async () => {
    const controller = new AbortController();
    const gql = graphqlFetch((call) => {
      controller.abort();
      return new Promise<Response>((_r, reject) => {
        if (call.signal?.aborted) reject(new Error("aborted"));
        call.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    });
    const blame = await prefetchBlame({ fetch: gql.fetch, token: TOKEN }, REF, paths(40), { signal: controller.signal });
    expect(blame.failedFiles.size).toBe(40);
    expect(gql.calls.length).toBeLessThanOrEqual(BLAME_CONCURRENCY);
  });
});
