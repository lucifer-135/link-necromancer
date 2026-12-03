import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Verdict } from "@link-necromancer/core/pure";
import type { PlanTarget } from "../../lib/api-types";
import { LIMITS } from "../../lib/config";
import { acceptWhileChecking, nextRecall, pickRecalls, recallMode } from "../../lib/scan/recall-queue";
import { LEDGER_ORDER } from "../../lib/scan/selectors";
import type { Entry, RecallState } from "../../lib/scan/state";
import { finding, occurrence, target } from "../helpers/scan-data";

const live = { source: "live" } as const;

function entry(key: string, over: { runsCode?: boolean; rereg?: boolean; recall?: RecallState; verdict?: Verdict } = {}): Entry {
  return {
    key,
    finding: finding({
      canonicalUrl: key.slice(0, -1),
      verdict: over.verdict ?? "ghost",
      reRegistrationSignal: over.rereg ?? false,
      occurrences: over.runsCode ? [occurrence({ kind: "code-command", execution: "git-clone" })] : [occurrence()],
    }),
    checkedAt: "2026-01-10T00:00:00.000Z",
    provenance: live,
    recall: over.recall ?? { status: "none" },
    fixes: "done",
  };
}

const spec = fc.record({
  linked: fc.option(fc.integer({ min: 0, max: 3650 }), { nil: undefined }),
  runsCode: fc.boolean(),
  rereg: fc.boolean(),
  recall: fc.constantFrom("none" as const, "queued" as const, "failed" as const),
  decided: fc.boolean(),
  verdict: fc.constantFrom<Verdict>(...LEDGER_ORDER),
});

describe("recallMode", () => {
  it("asks for both sides only when the page answers 200", () => {
    expect(recallMode(finding({ evidence: { httpStatus: 200 } }))).toBe("both");
    for (const status of [undefined, 0, 301, 404, 410, 500]) expect(recallMode(finding({ evidence: { httpStatus: status } }))).toBe("then");
  });
});

describe("pickRecalls", () => {
  it("property 8: at most the budget, only eligible keys, in the stated order", () => {
    fc.assert(
      fc.property(fc.array(spec, { maxLength: 40 }), fc.integer({ min: 0, max: 30 }), (specs, budget) => {
        const targets: PlanTarget[] = [];
        const entries = new Map<string, Entry>();
        specs.forEach((s, i) => {
          const key = `https://e${i}.example/#`;
          targets.push(target({ key, url: key.slice(0, -1), linkedAt: s.linked === undefined ? undefined : new Date(Date.UTC(2015, 0, 1 + s.linked)).toISOString() }));
          if (s.decided)
            entries.set(
              key,
              entry(key, { runsCode: s.runsCode, rereg: s.rereg, verdict: s.verdict, recall: s.recall === "failed" ? { status: "failed" } : { status: s.recall } }),
            );
        });
        const picked = pickRecalls(entries, targets, budget);
        expect(picked.length).toBeLessThanOrEqual(budget);
        const byKey = new Map(targets.map((t) => [t.key, t]));
        for (const k of picked) {
          expect(byKey.get(k)?.linkedAt).toBeDefined();
          expect(["none", "queued"]).toContain(entries.get(k)?.recall.status);
        }
        const eligible = targets.filter((t) => t.linkedAt !== undefined && ["none", "queued"].includes(entries.get(t.key)?.recall.status ?? ""));
        expect(picked.length).toBe(Math.min(budget, eligible.length));
        const sortKey = (k: string) => {
          const e = entries.get(k);
          const v = e?.finding.verdict ?? "alive";
          const tier = v !== "ghost" && (v === "zombie" || e?.finding.reRegistrationSignal) ? 0 : v === "vampire" ? 1 : v === "ghost" ? 2 : 3;
          return [
            tier,
            LEDGER_ORDER.indexOf(v),
            e?.finding.occurrences.some((o) => o.execution) ? 0 : 1,
            e?.finding.reRegistrationSignal ? 0 : 1,
            byKey.get(k)?.linkedAt ?? "",
            k,
          ] as const;
        };
        for (let i = 1; i < picked.length; i++) {
          const a = sortKey(picked[i - 1]);
          const b = sortKey(picked[i]);
          const at = a.findIndex((x, j) => x !== b[j]);
          expect(at).toBeGreaterThanOrEqual(0);
          expect(a[at] < b[at]).toBe(true);
        }
      }),
    );
  });

  it("orders the most severe first, then runs code, re-registration and the oldest link", () => {
    const keys = ["https://a.example/#", "https://b.example/#", "https://c.example/#", "https://d.example/#", "https://e.example/#"];
    const targets = [
      target({ key: keys[0], linkedAt: "2015-01-01T00:00:00.000Z" }),
      target({ key: keys[1], linkedAt: "2020-01-01T00:00:00.000Z" }),
      target({ key: keys[2], linkedAt: "2021-01-01T00:00:00.000Z" }),
      target({ key: keys[3], linkedAt: undefined }),
      target({ key: keys[4], linkedAt: "2022-01-01T00:00:00.000Z" }),
    ];
    const entries = new Map([
      [keys[0], entry(keys[0])],
      [keys[1], entry(keys[1], { rereg: true })],
      [keys[2], entry(keys[2], { runsCode: true })],
      [keys[3], entry(keys[3], { runsCode: true })],
      [keys[4], entry(keys[4], { verdict: "vampire" })],
    ]);
    expect(pickRecalls(entries, targets, 25)).toEqual([keys[4], keys[2], keys[1], keys[0]]);
    expect(pickRecalls(entries, targets, 1)).toEqual([keys[4]]);
    expect(pickRecalls(entries, targets, 25, (e) => e.finding.verdict === "ghost")).toEqual([keys[2], keys[1], keys[0]]);
  });

  it("puts zombies and re-registration signals before vampires and ghosts, and the rest last", () => {
    const at = (i: number) => `https://${"abcdefg"[i]}.example/#`;
    const targets = [2015, 2016, 2017, 2018, 2019, 2020, 2021].map((y, i) => target({ key: at(i), linkedAt: `${y}-01-01T00:00:00.000Z` }));
    const entries = new Map([
      [at(0), entry(at(0), { verdict: "alive" })],
      [at(1), entry(at(1))],
      [at(2), entry(at(2), { verdict: "vampire" })],
      [at(3), entry(at(3), { verdict: "zombie" })],
      [at(4), entry(at(4), { verdict: "alive", rereg: true })],
      [at(5), entry(at(5), { rereg: true })],
      [at(6), entry(at(6), { verdict: "wanderer" })],
    ]);
    expect(pickRecalls(entries, targets, 25)).toEqual([at(3), at(4), at(2), at(5), at(1), at(6), at(0)]);
  });
});

describe("acceptWhileChecking", () => {
  it("takes zombies, re-registration signals, vampires and ghosts, ghosts only until they used 10 recalls", () => {
    expect(LIMITS.recallGhostsWhileChecking).toBe(10);
    const k = "https://a.example/#";
    const verdicts: Verdict[] = ["vampire", "ghost", "zombie", "wanderer", "unknown", "alive"];
    const open = verdicts.filter((v) => acceptWhileChecking(9)(entry(k, { verdict: v })));
    expect(open).toEqual(["vampire", "ghost", "zombie"]);
    expect(verdicts.filter((v) => acceptWhileChecking(10)(entry(k, { verdict: v })))).toEqual(["vampire", "zombie"]);
    expect(acceptWhileChecking(10)(entry(k, { verdict: "alive", rereg: true }))).toBe(true);
    expect(acceptWhileChecking(10)(entry(k, { verdict: "ghost", rereg: true }))).toBe(false);
  });

  it("with 30 ghosts decided first and one zombie decided last, the zombie still gets a place", () => {
    const keys = Array.from({ length: 31 }, (_, i) => `https://g${i}.example/#`);
    const targets = keys.map((key, i) => target({ key, linkedAt: new Date(Date.UTC(2018, 0, 1 + i)).toISOString() }));
    const entries = new Map<string, Entry>();
    let used = 0;
    let ghosts = 0;
    const picked: string[] = [];
    const take = () => {
      for (;;) {
        const [key] = pickRecalls(entries, targets, LIMITS.recallAuto - used > 0 ? 1 : 0, acceptWhileChecking(ghosts));
        if (key === undefined) return;
        const e = entries.get(key);
        if (!e) return;
        used++;
        if (e.finding.verdict === "ghost") ghosts++;
        picked.push(key);
        entries.set(key, { ...e, recall: { status: "failed" } });
      }
    };
    for (const key of keys.slice(0, 30)) {
      entries.set(key, entry(key));
      take();
    }
    expect(picked.length).toBe(10);
    entries.set(keys[30], entry(keys[30], { verdict: "zombie" }));
    take();
    expect(picked.at(-1)).toBe(keys[30]);
    expect(LIMITS.recallAuto - used).toBe(14);
    expect(pickRecalls(entries, targets, LIMITS.recallAuto - used)).toEqual(keys.slice(10, 24));
  });
});

describe("nextRecall", () => {
  const a = "https://a.example/#";
  const b = "https://b.example/#";
  const c = "https://c.example/#";

  it("takes the queue in order, skipping recalls that ran", () => {
    const entries = new Map([
      [a, entry(a, { recall: { status: "running" } })],
      [b, entry(b, { recall: { status: "queued" } })],
    ]);
    expect(nextRecall([a, b], undefined, entries)).toBe(b);
    expect(nextRecall([a], undefined, entries)).toBeUndefined();
  });

  it("puts the selected row first, outside the budget", () => {
    const entries = new Map([
      [a, entry(a, { recall: { status: "queued" } })],
      [c, entry(c)],
    ]);
    expect(nextRecall([a], c, entries)).toBe(c);
    expect(nextRecall([a], c, entries, (k) => k !== c)).toBe(a);
    const ran = new Map([...entries, [c, entry(c, { recall: { status: "failed" } })]]);
    expect(nextRecall([a], c, ran)).toBe(a);
  });
});
