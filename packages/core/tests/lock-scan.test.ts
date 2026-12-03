/**
 * Lock drift in scan (core change C7; unbreakable-links task 6).
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scan } from "../src/scan.js";
import { checkUrls } from "../src/check/index.js";
import { sketchText } from "../src/lock/minhash.js";
import { createLockReference } from "../src/lock/reference.js";
import type { LockEntry, LockFile } from "../src/lock/types.js";
import { extractMainText } from "../src/seance/readability.js";
import { fakeNet, html, page, type FakeNetOptions, type Route } from "./support/fake-net.js";
import { lockFile } from "./lock-arbitraries.js";

let root: string;
let n = 0;

function dir(files: Record<string, string>): { dir: string; paths: string[] } {
  const d = join(root, `case-${n++}`);
  mkdirSync(d, { recursive: true });
  const paths: string[] = [];
  for (const [rel, text] of Object.entries(files)) {
    writeFileSync(join(d, rel), text);
    paths.push(join(d, rel));
  }
  return { dir: d, paths };
}

function net(routes: Record<string, Route>, extra: FakeNetOptions = {}) {
  return fakeNet({ routes, fallback: { status: 404 }, ...extra });
}

const OLD = page("before", 80, "Old title");
const NEW = page("after", 80, "New title");

function entryFor(htmlText: string, title: string | null = "Old title"): LockEntry {
  return {
    linkedAt: "2021-03-04T10:22:31.000Z",
    recordedAt: "2021-03-05",
    finalUrl: null,
    title,
    fingerprint: sketchText(extractMainText(htmlText)),
    snapshot: null,
  };
}

function lockOf(entries: Record<string, LockEntry>): LockFile {
  return { lockfileVersion: 1, links: new Map(Object.entries(entries)) };
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "necro-lock-scan-"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("scan with a links.lock reference", () => {
  it("gives zombie/content-drift from the lock, 0.5 + 0.5 x drift, and makes no CDX call", async () => {
    const { dir: d, paths } = dir({ "a.md": "[post](https://acme.dev/post)\n" });
    const fp = net({ "https://acme.dev/post": html(NEW) });
    const lockReference = createLockReference(lockOf({ "https://acme.dev/post": entryFor(OLD) }));
    // No blame date: the confidence must not depend on how close linkedAt is.
    const result = await scan(paths, {}, fp.ports, { rootDir: d, lockReference });
    const f = result.findings[0]!;
    expect(`${f.verdict}/${f.reasonCode}`).toBe("zombie/content-drift");
    expect(f.evidence.reference).toMatchObject({
      source: "links.lock",
      recordedAt: "2021-03-05",
      titleThen: "Old title",
      titleNow: "New title",
    });
    const drift = f.evidence.reference!.drift;
    expect(drift).toBeGreaterThanOrEqual(0.6);
    expect(f.confidence).toBeCloseTo(0.5 + 0.5 * drift, 10);
    expect(f.evidence.seance).toBeUndefined();
    // No séance query; the only CDX call is the History_Check for the dead finding.
    expect(fp.cdxQueries).toEqual([{ url: "https://acme.dev/post", options: { limit: 1 } }]);
  });

  it("stays alive when the page matches its fingerprint", async () => {
    const { dir: d, paths } = dir({ "a.md": "[post](https://acme.dev/post)\n" });
    const fp = net({ "https://acme.dev/post": html(OLD) });
    const lockReference = createLockReference(lockOf({ "https://acme.dev/post": entryFor(OLD) }));
    const result = await scan(paths, {}, fp.ports, { rootDir: d, lockReference });
    expect(result.findings[0]!.verdict).toBe("alive");
    expect(result.findings[0]!.evidence.reference!.drift).toBe(0);
  });

  it("falls back to the Wayback séance when the fingerprint is null", async () => {
    const { dir: d, paths } = dir({ "a.md": "[post](https://acme.dev/post)\n" });
    const fp = net({ "https://acme.dev/post": html(NEW) }, { cdx: () => [] });
    fp.ports.blame = { getLinkedAt: async () => new Date("2021-03-04T10:22:31.000Z") };
    const entry: LockEntry = { ...entryFor(OLD), fingerprint: null, recordedAt: null };
    const result = await scan(paths, {}, fp.ports, {
      rootDir: d,
      lockReference: createLockReference(lockOf({ "https://acme.dev/post": entry })),
    });
    expect(result.findings[0]!.evidence.reference).toBeUndefined();
    expect(fp.cdxQueries.length).toBeGreaterThan(0);
  });

  it("does not count lock drift against seance.maxLinks", async () => {
    const { dir: d, paths } = dir({ "a.md": "[a](https://acme.dev/a)\n[b](https://acme.dev/b)\n" });
    const fp = net(
      { "https://acme.dev/a": html(NEW), "https://acme.dev/b": html(NEW) },
      { cdx: () => [] },
    );
    fp.ports.blame = { getLinkedAt: async () => new Date("2021-03-04T10:22:31.000Z") };
    const lockReference = createLockReference(lockOf({ "https://acme.dev/a": entryFor(OLD) }));
    const result = await scan(paths, { seance: { maxLinks: 1 } }, fp.ports, {
      rootDir: d,
      lockReference,
    });
    expect(result.skippedSeanceCount).toBe(0);
    const seanceQueries = fp.cdxQueries.filter((q) => q.options.statusFilter !== undefined);
    expect(seanceQueries.map((q) => q.url)).toEqual(["https://acme.dev/b"]);
  });

  it("lock drift >= 0.8 verifies domain-reregistered", async () => {
    const { dir: d, paths } = dir({ "a.md": "[x](https://acme.dev/x)\n" });
    const fp = net(
      { "https://acme.dev/x": html(page("casino", 80)) },
      {
        rdap: {
          "acme.dev": {
            status: "registered",
            registrationDate: new Date("2024-01-01T00:00:00Z"),
            expirationDate: null,
            nameservers: [],
          },
        },
      },
    );
    fp.ports.blame = { getLinkedAt: async () => new Date("2020-01-01T00:00:00Z") };
    const lockReference = createLockReference(lockOf({ "https://acme.dev/x": entryFor(OLD) }));
    const result = await scan(paths, {}, fp.ports, { rootDir: d, lockReference });
    const f = result.findings[0]!;
    expect(f.evidence.reference!.drift).toBeGreaterThanOrEqual(0.8);
    expect(`${f.verdict}/${f.reasonCode}`).toBe("vampire/domain-reregistered");
    expect(f.confidence).toBe(0.9);
    expect(f.unverified).toBe(false);
    expect(fp.cdxQueries.filter((q) => q.options.statusFilter !== undefined)).toEqual([]);
  });

  it("checkUrls uses the lock reference too", async () => {
    const fp = net({ "https://acme.dev/post": html(NEW) });
    const lockReference = createLockReference(lockOf({ "https://acme.dev/post": entryFor(OLD) }));
    const [f] = await checkUrls([{ url: "https://acme.dev/post" }], {}, fp.ports, {
      lockReference,
    });
    expect(`${f!.verdict}/${f!.reasonCode}`).toBe("zombie/content-drift");
    expect(f!.confidence).toBeCloseTo(0.5 + 0.5 * f!.evidence.reference!.drift, 10);
  });

  it("property 7: a URL only in the lock is never requested", async () => {
    const files = "[a](https://acme.dev/a)\n[b](https://acme.dev/b#top)\n";
    await fc.assert(
      fc.asyncProperty(lockFile, async (lock) => {
        const { dir: d, paths } = dir({ "a.md": files });
        const fp = net({ "https://acme.dev/a": html(OLD) });
        await scan(paths, { seance: { enabled: false } }, fp.ports, {
          rootDir: d,
          lockReference: createLockReference(lock),
        });
        const extracted = new Set(["acme.dev"]);
        for (const url of fp.requests) expect(extracted.has(new URL(url).hostname), url).toBe(true);
        for (const key of lock.links.keys()) {
          if (new URL(key).hostname !== "acme.dev") expect(fp.requests).not.toContain(key);
        }
      }),
      { numRuns: 40 },
    );
  });
});
