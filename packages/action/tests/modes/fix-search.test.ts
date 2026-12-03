import { Scheduler, type FixCandidate, type ResurrectOptions } from "@link-necromancer/core";
import { parseConfigText } from "@link-necromancer/core/node";
import { describe, expect, it } from "vitest";
import { MAX_FIX_SEARCHES, FIX_SEARCH_TIME_LIMIT_MS, searchFixes, type SearchFn } from "../../src/modes/fix-search.js";
import { finding } from "../support/findings.js";
import { fakeNet } from "../support/net.js";

const { config } = parseConfigText("{}", "necromancer.config.json");
const ports = fakeNet().ports;
const PIN: FixCandidate = { url: "https://web.archive.org/web/2020/https://x.dev/", confidence: 0.9, source: "snapshot-pin", autoApply: true };

function ghosts(n: number, prefix = "g"): ReturnType<typeof finding>[] {
  return Array.from({ length: n }, (_, i) => finding("ghost", "http-404", `https://${prefix}${String(i).padStart(2, "0")}.dev/`));
}

describe("searchFixes", () => {
  it("uses the limits from the request", () => {
    expect(MAX_FIX_SEARCHES).toBe(25);
    expect(FIX_SEARCH_TIME_LIMIT_MS).toBe(90_000);
  });

  it("searches at most 25 findings, code-running and vampire findings first, and marks the rest not searched", async () => {
    const vampire = finding("vampire", "parked", "https://zz-parked.dev/");
    const runs = finding("ghost", "http-404", "https://zz-install.dev/x.sh", { runsCode: ["pipe-to-shell"] });
    const input = [...ghosts(30), vampire, runs];
    const asked: string[] = [];
    const search: SearchFn = async (f) => {
      asked.push(f.canonicalUrl);
      return [];
    };
    const r = await searchFixes(input, ports, config, { search });
    expect(asked).toHaveLength(25);
    expect(asked.slice(0, 2)).toEqual(["https://zz-install.dev/x.sh", "https://zz-parked.dev/"]);
    expect(r.findings).toHaveLength(32);
    expect(r.findings.map((f) => f.canonicalUrl)).toEqual(input.map((f) => f.canonicalUrl));
    expect(r.searched.size).toBe(25);
    expect(r.notSearched).toBe(7);
    const unsearched = r.findings.filter((f) => !r.searched.has(f)).map((f) => f.canonicalUrl);
    expect(unsearched).toHaveLength(7);
    expect(unsearched).not.toContain("https://zz-parked.dev/");
  });

  it("fills fixes from the search and starts every search before any finishes", async () => {
    let started = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const seenAtStart: number[] = [];
    const search: SearchFn = async () => {
      started++;
      if (started === 5) release();
      await gate;
      seenAtStart.push(started);
      return [PIN];
    };
    const r = await searchFixes(ghosts(5), ports, config, { search });
    expect(seenAtStart).toEqual([5, 5, 5, 5, 5]);
    expect(r.findings.every((f) => f.fixes[0]?.source === "snapshot-pin")).toBe(true);
    expect(r.searched.size).toBe(5);
    expect(r.notSearched).toBe(0);
  });

  it("passes one scheduler, one cache and an abort signal to every search", async () => {
    const scheduler = new Scheduler();
    const seen: ResurrectOptions[] = [];
    const search: SearchFn = async (_f, _p, _c, o) => {
      seen.push(o);
      return [];
    };
    await searchFixes(ghosts(3), ports, config, { search, scheduler });
    expect(seen).toHaveLength(3);
    for (const o of seen) {
      expect(o.scheduler).toBe(scheduler);
      expect(o.cache).toBe(seen[0]!.cache);
      expect(o.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("stops at the time limit; an unfinished search is not searched and the call still resolves", async () => {
    const [fast, slow, late] = ghosts(3);
    const search: SearchFn = async (f, _p, _c, o) => {
      if (f === fast) return [PIN];
      if (f === slow) return new Promise<FixCandidate[]>(() => {});
      // Resolves empty once aborted, as core's sources do when the signal cuts them off.
      return new Promise<FixCandidate[]>((resolve) => o.signal?.addEventListener("abort", () => resolve([]), { once: true }));
    };
    const r = await searchFixes([fast!, slow!, late!], ports, config, { search, timeLimitMs: 30 });
    const byUrl = new Map(r.findings.map((f) => [f.canonicalUrl, f]));
    expect(r.searched.has(byUrl.get(fast!.canonicalUrl)!)).toBe(true);
    expect(byUrl.get(fast!.canonicalUrl)!.fixes).toEqual([PIN]);
    expect(r.searched.has(byUrl.get(slow!.canonicalUrl)!)).toBe(false);
    expect(r.searched.has(byUrl.get(late!.canonicalUrl)!)).toBe(false);
    expect(r.notSearched).toBe(2);
    expect(r.stoppedByTimeLimit).toBe(true);
  });

  it("treats a failing search as not searched and never throws", async () => {
    const search: SearchFn = async () => {
      throw new Error("boom");
    };
    const r = await searchFixes(ghosts(2), ports, config, { search });
    expect(r.searched.size).toBe(0);
    expect(r.notSearched).toBe(2);
    expect(r.failed).toBe(2);
  });

  it("leaves alive, unknown and already fixed findings alone", async () => {
    const asked: string[] = [];
    const search: SearchFn = async (f) => {
      asked.push(f.canonicalUrl);
      return [];
    };
    const fixed = finding("ghost", "http-404", "https://fixed.dev/", { fixes: [PIN] });
    const input = [finding("alive", "ok", "https://ok.dev/"), finding("unknown", "http-403", "https://wall.dev/"), fixed, finding("wanderer", "https-upgrade", "http://w.dev/")];
    const r = await searchFixes(input, ports, config, { search });
    expect(asked).toEqual(["http://w.dev/"]);
    expect(r.findings[2]).toBe(fixed);
    expect(r.searched.has(fixed)).toBe(true);
    expect(r.notSearched).toBe(0);
  });
});
