/**
 * A permanent redirect that only drops `.git`, adds or removes a trailing
 * slash, or changes the letter case of the host is not a finding: the link
 * is alive and needs no fix.
 */

import { describe, expect, it } from "vitest";
import { httpCheck } from "../src/check/http-check.js";
import { Scheduler } from "../src/scheduler/index.js";
import { fakeNet, html, page, redirect } from "./support/fake-net.js";

const noSleep = async (): Promise<void> => undefined;

async function candidatesFor(from: string, to: string, status = 301) {
  const net = fakeNet({ routes: { [from]: redirect(status, to), [to]: html(page("repo")) } });
  const result = await httpCheck(from, net.ports, new Scheduler(), { sleep: noSleep });
  return result.candidates;
}

describe("trivial permanent redirects", () => {
  it("github.com/owner/repo.git -> github.com/owner/repo is not a wanderer", async () => {
    expect(await candidatesFor("https://github.com/acme/tool.git", "https://github.com/acme/tool")).toEqual([]);
  });

  it("adding or removing a trailing slash is not a wanderer", async () => {
    expect(await candidatesFor("https://acme.dev/docs", "https://acme.dev/docs/")).toEqual([]);
    expect(await candidatesFor("https://acme.dev/docs/", "https://acme.dev/docs", 308)).toEqual([]);
  });

  it("a Location that also changes the host's letter case is not a wanderer", async () => {
    const net = fakeNet({
      routes: { "https://acme.dev/a/": redirect(301, "https://ACME.DEV/a"), "https://acme.dev/a": html(page("a")) },
    });
    const result = await httpCheck("https://acme.dev/a/", net.ports, new Scheduler(), { sleep: noSleep });
    expect(result.candidates).toEqual([]);
  });

  it(".git removal plus a trailing slash is still trivial", async () => {
    expect(await candidatesFor("https://github.com/acme/tool.git/", "https://github.com/acme/tool")).toEqual([]);
  });

  it("a real move on the same domain is still a wanderer", async () => {
    expect(await candidatesFor("https://acme.dev/old", "https://acme.dev/new")).toEqual([
      { verdict: "wanderer", reasonCode: "permanent-redirect", confidence: 0.9 },
    ]);
  });

  it("a path case change, a query change or http -> https is not trivial", async () => {
    expect(await candidatesFor("https://acme.dev/Docs", "https://acme.dev/docs")).toHaveLength(1);
    expect(await candidatesFor("https://acme.dev/a?x=1", "https://acme.dev/a")).toHaveLength(1);
    expect(await candidatesFor("http://acme.dev/a", "https://acme.dev/a")).toEqual([
      { verdict: "wanderer", reasonCode: "https-upgrade", confidence: 1 },
    ]);
  });
});
