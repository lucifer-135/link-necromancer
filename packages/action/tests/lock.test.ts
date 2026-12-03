/**
 * Base-branch links.lock in pr mode (unbreakable-links task 11).
 */

import { LockError, extractMainText, serializeLock, sketchText } from "@link-necromancer/core";
import { createGit, type Git } from "@link-necromancer/core/node";
import type { LockEntry, LockFile } from "@link-necromancer/core/pure";
import { makeMockBlameProvider } from "@link-necromancer/core/testing";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { changedEntries, readBaseLock } from "../src/modes/lock.js";
import { runPrMode } from "../src/modes/pr.js";
import { renderPrComment } from "../src/render/pr-comment.js";
import { gfmParser, walk, type MdNode } from "./render/markdown-ast.js";
import { testContext } from "./support/context.js";
import { fakeApi } from "./support/fake-api.js";
import { fakeNet, html, page } from "./support/net.js";
import { tempRepo, type TempRepo } from "./support/repo.js";
import { fakeRunner } from "./support/runner.js";

const NOW = new Date("2026-06-01T00:00:00.000Z");

let repo: TempRepo | undefined;
let parse: (text: string) => MdNode;

beforeAll(async () => {
  parse = await gfmParser();
});

afterEach(() => {
  repo?.remove();
  repo = undefined;
});

function lockEntry(html: string, title: string | null = "Old title"): LockEntry {
  return {
    linkedAt: "2021-03-04T10:22:31.000Z",
    recordedAt: "2021-03-05",
    finalUrl: null,
    title,
    fingerprint: sketchText(extractMainText(html)),
    snapshot: null,
  };
}

function lockOf(entries: Record<string, LockEntry>): LockFile {
  return { lockfileVersion: 1, links: new Map(Object.entries(entries)) };
}

const A = "https://acme.dev/a";
const B = "https://acme.dev/b";
const C = "https://acme.dev/c";
const PAGE = "<html><body><main><p>one two three four five six seven</p></main></body></html>";

describe("readBaseLock", () => {
  it("returns null when the base commit has no links.lock", async () => {
    repo = tempRepo();
    const base = repo.commit({ "README.md": "x" });
    expect(await readBaseLock(createGit(repo.dir), base, NOW)).toBeNull();
  });

  it("parses the lock at the base commit, not the working tree", async () => {
    repo = tempRepo();
    const base = repo.commit({ "links.lock": serializeLock(lockOf({ [A]: lockEntry(PAGE) })) });
    repo.write({ "links.lock": serializeLock(lockOf({ [B]: lockEntry(PAGE) })) });
    const lock = await readBaseLock(createGit(repo.dir), base, NOW);
    expect([...lock!.links.keys()]).toEqual([A]);
  });

  it("throws LockError for an invalid base lock", async () => {
    repo = tempRepo();
    const base = repo.commit({ "links.lock": '{"lockfileVersion":2,"links":{}}' });
    await expect(readBaseLock(createGit(repo.dir), base, NOW)).rejects.toBeInstanceOf(LockError);
  });

  it("throws LockError for a blob over 16 MiB before reading it", async () => {
    const calls: string[][] = [];
    const git: Git = {
      cwd: "/w",
      async run(args) {
        calls.push([...args]);
        if (args.includes("-t")) return { code: 0, stdout: Buffer.from("blob\n"), stderr: "" };
        if (args.includes("-s")) return { code: 0, stdout: Buffer.from(`${16 * 1024 * 1024 + 1}\n`), stderr: "" };
        throw new Error("the blob must not be read");
      },
    };
    const err = await readBaseLock(git, "a".repeat(40), NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LockError);
    expect((err as LockError).rule).toBe("max-bytes");
    expect(calls.some((c) => c.includes("blob"))).toBe(false);
  });
});

describe("changedEntries", () => {
  it("lists changed and removed base entries, sorted, and ignores added ones", () => {
    const base = lockOf({ [B]: lockEntry(PAGE), [A]: lockEntry(PAGE), [C]: lockEntry(PAGE) });
    const head = lockOf({ [A]: lockEntry(PAGE), [B]: lockEntry(PAGE, "New title"), "https://acme.dev/new": lockEntry(PAGE) });
    expect(changedEntries(base, head)).toEqual([B, C]);
  });

  it("lists every base entry when the head has no lock", () => {
    expect(changedEntries(lockOf({ [B]: lockEntry(PAGE), [A]: lockEntry(PAGE) }), null)).toEqual([A, B]);
  });
});

describe("summary comment", () => {
  it("lists changed lock entries through the Sanitizer", () => {
    const evil = "https://acme.dev/@octocat<img src=x>|#1";
    const body = renderPrComment([], {
      hiddenOccurrences: 0,
      omittedAnnotations: { error: 0, warning: 0 },
      runUrl: "https://github.com/o/r/actions/runs/1",
      lockChanges: [A, evil],
    })!;
    expect(body).toContain("Lock entries changed in this pull request");
    const codes: string[] = [];
    walk(parse(body), (n) => {
      if (n.type === "inlineCode") codes.push(n.value ?? "");
      expect(n.type).not.toBe("image");
    });
    expect(codes).toContain(A);
    expect(codes).toContain(evil);
  });
});

describe("pr mode with links.lock", () => {
  const OLD_PAGE = page("before", 80, "Old title");
  const NEW_PAGE = page("after", 80, "New title");
  const URL_ = "https://acme.dev/post";

  function prRepo(baseFiles: Record<string, string>, headFiles: Record<string, string>): { dir: string; base: string; head: string } {
    repo = tempRepo();
    const base = repo.commit(baseFiles, "base");
    repo.git("checkout", "-q", "-b", "feature");
    repo.commit(headFiles, "feature");
    repo.git("checkout", "-q", "main");
    repo.git("merge", "-q", "--no-ff", "-m", "merge", "feature");
    return { dir: repo.dir, base, head: repo.git("rev-parse", "HEAD") };
  }

  async function run(p: { dir: string; base: string; head: string }, lockCheck = false, linkedAt: Date | null = null) {
    const runner = fakeRunner();
    const api = fakeApi();
    const net = fakeNet({ [URL_]: html(NEW_PAGE) });
    net.ports.blame = makeMockBlameProvider(linkedAt);
    const ctx = testContext({
      mode: "pr",
      eventName: "pull_request",
      workspace: p.dir,
      sha: p.head,
      pullRequest: { number: 1, baseSha: p.base, isFork: false },
      lockCheck,
    });
    const result = await runPrMode(ctx, { runner, api, git: createGit(p.dir), now: () => NOW, ports: net.ports });
    return { result, runner, api, net };
  }

  it("judges drift against the base lock, not the head lock, and lists the changed entry", async () => {
    const p = prRepo(
      { "links.lock": serializeLock(lockOf({ [URL_]: lockEntry(OLD_PAGE) })), "a.md": "intro\n" },
      { "links.lock": serializeLock(lockOf({ [URL_]: lockEntry(NEW_PAGE, "New title") })), "a.md": `intro\n[post](${URL_})\n` },
    );
    const { api, net } = await run(p);
    const body = api.comments[0]!.body;
    expect(body).toContain("content-drift");
    expect(body).toContain("Lock entries changed in this pull request");
    expect(body).toContain(`\`${URL_}\``);
    // The séance did not run: its first CDX query (seanceCdxOptions) is the only one with windowDays.
    // The history check and the fix search query CDX too, without it.
    expect(net.cdxQueries.length).toBeGreaterThan(0);
    expect(net.cdxQueries.every((q) => q.options.windowDays === undefined)).toBe(true);
  });

  it("falls back to the Wayback séance when the base commit has no links.lock", async () => {
    const p = prRepo({ "a.md": "intro\n" }, { "links.lock": serializeLock(lockOf({ [URL_]: lockEntry(NEW_PAGE) })), "a.md": `intro\n[post](${URL_})\n` });
    const { net, api } = await run(p, false, new Date("2021-03-04T10:22:31.000Z"));
    expect(net.cdxQueries.length).toBeGreaterThan(0);
    expect(net.cdxQueries.some((q) => q.options.windowDays !== undefined)).toBe(true);
    expect(api.comments.every((c) => !c.body.includes("Lock entries changed"))).toBe(true);
  });

  it("with lock-check fails the run when the head lock is missing a linked URL", async () => {
    const p = prRepo({ "a.md": "intro\n" }, { "links.lock": serializeLock(lockOf({})), "a.md": `intro\n[post](${URL_})\n` });
    const { result, runner } = await run(p, true);
    expect(result).toMatchObject({ exitCode: 1, failed: true });
    expect(runner.of("untrusted").join("\n")).toContain(`missing from links.lock: ${URL_}`);
  });

  it("with lock-check passes when the head lock is complete and canonical", async () => {
    const p = prRepo({ "a.md": "intro\n" }, { "links.lock": serializeLock(lockOf({ [URL_]: lockEntry(NEW_PAGE) })), "a.md": `intro\n[post](${URL_})\n` });
    const { result } = await run(p, true);
    expect(result.exitCode).toBe(0);
  });

  it("rejects an oversize base lock with LockError before parsing it", async () => {
    const p = prRepo({ "links.lock": " ".repeat(16 * 1024 * 1024 + 1) }, { "a.md": `[post](${URL_})\n` });
    const err = await run(p).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LockError);
    expect((err as LockError).rule).toBe("max-bytes");
  }, 60_000);
});
