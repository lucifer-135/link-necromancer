/**
 * vampire/namespace-available (core changes C4, C5; unbreakable-links task 7).
 */

import { readFileSync } from "node:fs";
import { MockAgent, fetch as undiciFetch } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkUrls } from "../src/check/index.js";
import { formatMarkdown } from "../src/report/markdown.js";
import { formatSarif } from "../src/report/sarif.js";
import { createGitHubClient } from "../src/ports/github-impl.js";
import type { GitHubClient, GitHubOwnerStatus } from "../src/ports/github.js";
import { makeMockGitHubClient } from "../src/ports/mocks/github.js";
import type { Finding } from "../src/types.js";
import { fakeNet, html, page, redirect, type Route } from "./support/fake-net.js";

const FIXTURES = new URL("../../../fixtures/unbreakable-links/github/", import.meta.url);

interface Recorded {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

function fixture(name: string): Recorded {
  return JSON.parse(readFileSync(new URL(name, FIXTURES), "utf8")) as Recorded;
}

const NOT_FOUND: Route = {
  status: 404,
  headers: { "content-type": "text/html" },
  body: "<html><body>Not Found</body></html>",
};

function net(routes: Record<string, Route>, github: GitHubClient) {
  const n = fakeNet({ routes, fallback: NOT_FOUND });
  n.ports.github = github;
  return n;
}

function mock(statuses: Record<string, GitHubOwnerStatus>, calls: string[] = []): GitHubClient {
  return makeMockGitHubClient({ ownerStatuses: statuses, ownerCalls: calls });
}

const label = (f: Finding): string => `${f.verdict}/${f.reasonCode}`;

// GitHub itself holds octocat; the mocked port pretends it is missing, so no
// name here is one a reader could register. `github` cannot stand in: core
// treats it as a site route and never looks it up.

describe("namespace-available in the classifier", () => {
  it("404 plus a missing owner gives vampire/namespace-available, 0.6, unverified", async () => {
    const n = net({}, mock({ octocat: "missing" }));
    const [f] = await checkUrls([{ url: "https://github.com/octocat/tool" }], {}, n.ports);
    expect(label(f!)).toBe("vampire/namespace-available");
    expect(f!.confidence).toBe(0.6);
    expect(f!.unverified).toBe(true);
    expect(f!.evidence.githubOwner).toEqual({ name: "octocat", status: "missing" });
    expect(f!.candidates.map((c) => c.reasonCode)).toContain("http-404");
  });

  it("covers raw.githubusercontent.com and www.github.com", async () => {
    const calls: string[] = [];
    const n = net({}, mock({ octocat: "missing" }, calls));
    const found = await checkUrls(
      [
        { url: "https://raw.githubusercontent.com/octocat/tool/main/install.sh" },
        { url: "https://www.github.com/octocat/other" },
      ],
      {},
      n.ports,
    );
    expect(found.map(label)).toEqual([
      "vampire/namespace-available",
      "vampire/namespace-available",
    ]);
    expect(calls).toEqual(["octocat"]);
  });

  it("an owner lookup that fails, is rate limited or answers 200 gives no candidate", async () => {
    for (const status of ["unknown", "exists"] as const) {
      const calls: string[] = [];
      const n = net({}, mock({ octocat: status }, calls));
      const [f] = await checkUrls([{ url: "https://github.com/octocat/tool" }], {}, n.ports);
      expect(label(f!)).toBe("ghost/http-404");
      expect(f!.evidence.githubOwner).toBeUndefined();
      expect(calls).toEqual(["octocat"]);
    }
    const throwing: GitHubClient = {
      ...mock({}),
      ownerStatus: () => Promise.reject(new Error("boom")),
    };
    const [f] = await checkUrls(
      [{ url: "https://github.com/octocat/tool" }],
      {},
      net({}, throwing).ports,
    );
    expect(label(f!)).toBe("ghost/http-404");
  });

  it("lower-cases owners and looks each one up once per call", async () => {
    const calls: string[] = [];
    const n = net({}, mock({ octocat: "missing" }, calls));
    const found = await checkUrls(
      [
        { url: "https://github.com/OctoCat/a" },
        { url: "https://github.com/octocat/b" },
        { url: "https://github.com/OCTOCAT/c#readme" },
      ],
      {},
      n.ports,
    );
    expect(found.every((f) => f.reasonCode === "namespace-available")).toBe(true);
    expect(found[0]!.evidence.githubOwner!.name).toBe("octocat");
    expect(calls).toEqual(["octocat"]);
  });

  it("does not report a renamed owner whose link still answers through a redirect", async () => {
    const calls: string[] = [];
    const n = net(
      {
        "https://github.com/old-name/tool": redirect(301, "https://github.com/new-name/tool"),
        "https://github.com/new-name/tool": html(page("tool")),
      },
      mock({ "old-name": "missing" }, calls),
    );
    const [f] = await checkUrls([{ url: "https://github.com/old-name/tool" }], {}, n.ports);
    expect(f!.verdict).not.toBe("vampire");
    expect(f!.evidence.githubOwner).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it("reports a redirect to a new owner that ends in 404 when the old owner is missing", async () => {
    const n = net(
      { "https://github.com/old-name/tool": redirect(301, "https://github.com/new-name/tool") },
      mock({ "old-name": "missing" }),
    );
    const [f] = await checkUrls([{ url: "https://github.com/old-name/tool" }], {}, n.ports);
    expect(label(f!)).toBe("vampire/namespace-available");
    expect(f!.evidence.githubOwner!.name).toBe("old-name");
  });

  it("never treats route names or invalid names as owners", async () => {
    const calls: string[] = [];
    const n = net({}, mock({}, calls));
    await checkUrls(
      [
        { url: "https://github.com/features/actions" },
        { url: "https://github.com/orgs/acme" },
        { url: "https://github.com/-bad-/x" },
        { url: "https://gitlab.com/octocat/tool" },
      ],
      {},
      n.ports,
    );
    expect(calls).toEqual([]);
  });
});

describe("namespace-available with the production GitHub client", () => {
  let agent: MockAgent;
  const API = "https://api.github.com";

  beforeEach(() => {
    agent = new MockAgent();
    agent.disableNetConnect();
  });

  afterEach(async () => {
    await agent.close();
  });

  function client(): GitHubClient {
    const fetch = ((input: string | URL | Request, init?: RequestInit) =>
      undiciFetch(input as Parameters<typeof undiciFetch>[0], {
        ...(init as Parameters<typeof undiciFetch>[1]),
        dispatcher: agent,
      })) as unknown as typeof globalThis.fetch;
    return createGitHubClient({ fetch });
  }

  function reply(owner: string, name: string): void {
    const r = fixture(name);
    agent
      .get(API)
      .intercept({ path: `/users/${owner}`, method: "GET" })
      .reply(r.status, JSON.stringify(r.body), { headers: r.headers });
  }

  it("a recorded 404 from GET /users gives the candidate, with one GET only", async () => {
    reply("octocat", "owner-404.json");
    const n = net({}, client());
    const found = await checkUrls(
      [{ url: "https://github.com/OctoCat/tool" }, { url: "https://github.com/octocat/x" }],
      {},
      n.ports,
    );
    expect(found.map(label)).toEqual([
      "vampire/namespace-available",
      "vampire/namespace-available",
    ]);
    agent.assertNoPendingInterceptors();
  });

  it("recorded 403 and 429 answers give no candidate", async () => {
    for (const name of ["owner-403.json", "owner-429.json"]) {
      reply("someone", name);
      const [f] = await checkUrls(
        [{ url: "https://github.com/someone/tool" }],
        {},
        net({}, client()).ports,
      );
      expect(label(f!), name).toBe("ghost/http-404");
    }
  });

  it("an organisation (200) gives no candidate", async () => {
    reply("acme-org", "owner-200.json");
    const [f] = await checkUrls(
      [{ url: "https://github.com/acme-org/gone" }],
      {},
      net({}, client()).ports,
    );
    expect(label(f!)).toBe("ghost/http-404");
  });
});

describe("namespace-available wording", () => {
  it("says the name may be open to registration, that GitHub blocks reuse of some names, and that this was not verified", async () => {
    const n = net({}, mock({ octocat: "missing" }));
    const [f] = await checkUrls([{ url: "https://github.com/octocat/tool" }], {}, n.ports);
    const withOccurrence: Finding = {
      ...f!,
      occurrences: [
        {
          url: "https://github.com/octocat/tool",
          rawUrl: "https://github.com/octocat/tool",
          canonicalUrl: "https://github.com/octocat/tool",
          fragment: undefined,
          file: "README.md",
          line: 1,
          col: 1,
          byteRange: { start: 0, end: 31 },
          nodeRange: { start: 0, end: 31 },
          kind: "bare-url",
          linkText: "",
          linkedAt: undefined,
        },
      ],
    };
    for (const out of [formatMarkdown([withOccurrence]), formatSarif([withOccurrence])]) {
      expect(out).toContain("octocat");
      expect(out).toContain("may be open to registration");
      expect(out).toContain("GitHub blocks reuse of some names");
      expect(out).toContain("not verified");
    }
  });
});
