import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseLock, serializeLock, type LockEntry, type LockFile } from "@link-necromancer/core";
import { createGit } from "@link-necromancer/core/node";
import { makeMockRdapClient } from "@link-necromancer/core/testing";
import { run } from "../src/main.js";
import {
  LOREM,
  fakePorts,
  git,
  harness,
  html,
  initRepo,
  noNetworkPorts,
  removeDir,
  tempDir,
  writeFiles,
  type FakePorts,
} from "./helpers.js";

const GUIDE = "https://docs.acme-tools.dev/guide";
const ABOUT = "https://docs.acme-tools.dev/about";
const GONE = "https://docs.acme-tools.dev/old";
const pages = { [GUIDE]: html("Guide", LOREM), [ABOUT]: html("About us", `${LOREM} About the team.`) };
const NOW = new Date("2026-06-01T12:00:00Z");
const wayback = {
  captures: [{ timestamp: "20210305080012", status: 200, url: GUIDE }],
  captureBody: "",
};
const LINKED = new Date("2021-03-04T10:22:31.000Z");

let root: string;
beforeEach(async () => {
  root = await tempDir();
  await initRepo(root);
  await writeFiles(root, {
    "README.md": `# Project\n\n[guide](${GUIDE})\n\n[about](${ABOUT}#team)\n\n[example](https://example.com/skip)\n`,
    "docs/b.md": `See [the guide](${GUIDE}).\n`,
  });
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "docs");
});
afterEach(async () => {
  await removeDir(root);
});

async function necro(args: string[], ports: FakePorts = fakePorts({ pages, wayback, linkedAt: LINKED })) {
  const h = harness(root, ports, { git: createGit(root), now: () => NOW });
  const code = await run(["lock", ...args], h.deps);
  return { code, out: h.stdout.text(), err: h.stderr.text(), ports };
}

async function lockBytes(): Promise<Buffer> {
  return readFile(join(root, "links.lock"));
}

async function readLock(): Promise<LockFile> {
  return parseLock(await lockBytes(), NOW);
}

function entry(partial: Partial<LockEntry> = {}): LockEntry {
  return { linkedAt: null, recordedAt: null, finalUrl: null, title: null, fingerprint: null, snapshot: null, ...partial };
}

async function writeLock(links: Record<string, LockEntry>): Promise<void> {
  await writeFiles(root, { "links.lock": serializeLock({ lockfileVersion: 1, links: new Map(Object.entries(links)) }) });
}

describe("necro lock", () => {
  it("records one entry per canonical URL, skipping reserved names", async () => {
    const { code, err } = await necro([]);
    expect(code).toBe(0);
    expect(err).toContain("links.lock");
    const lock = await readLock();
    expect([...lock.links.keys()]).toEqual([ABOUT, GUIDE]);
    const guide = lock.links.get(GUIDE)!;
    expect(guide.title).toBe("Guide");
    expect(guide.fingerprint?.algorithm).toBe("minhash-v1");
    expect(guide.recordedAt).toBe("2026-06-01");
    expect(guide.linkedAt).toBe(LINKED.toISOString());
    expect(guide.snapshot).toEqual({
      timestamp: "20210305080012",
      url: `https://web.archive.org/web/20210305080012/${GUIDE}`,
    });
    const text = (await lockBytes()).toString("utf8");
    expect(text).not.toContain("troubleshooting section");
  });

  it("a second run leaves the file byte-identical and does not rewrite it", async () => {
    await necro([]);
    const first = await lockBytes();
    const before = await stat(join(root, "links.lock"));
    await new Promise((r) => setTimeout(r, 30));
    const { code, err } = await necro([]);
    expect(code).toBe(0);
    expect(err).toContain("up to date");
    expect((await lockBytes()).equals(first)).toBe(true);
    expect((await stat(join(root, "links.lock"))).mtimeMs).toBe(before.mtimeMs);
  });

  it("--no-archive makes no Wayback request and leaves snapshot null", async () => {
    const { ports } = await necro(["--no-archive"]);
    expect(ports.cdx).toEqual([]);
    expect((await readLock()).links.get(GUIDE)!.snapshot).toBeNull();
  });

  it("prunes unused entries without paths, and only adds with paths", async () => {
    const STALE = "https://docs.acme-tools.dev/stale";
    await writeLock({ [STALE]: entry() });
    await necro(["docs"]);
    expect([...(await readLock()).links.keys()].sort()).toEqual([GUIDE, STALE].sort());
    await necro([]);
    expect([...(await readLock()).links.keys()]).toEqual([ABOUT, GUIDE]);
  });

  describe("--check", () => {
    it("exits 0 for a complete canonical lock, with no network", async () => {
      await necro([]);
      const ports = noNetworkPorts();
      const { code, out } = await necro(["--check"], ports);
      expect(code).toBe(0);
      expect(out).toContain("links.lock is complete");
      expect(ports.requests).toEqual([]);
    });

    it("exits 1 and lists every URL as missing when there is no lock", async () => {
      const before = await stat(join(root, "README.md"));
      const { code, out } = await necro(["--check"], noNetworkPorts());
      expect(code).toBe(1);
      expect(out).toContain(`missing: ${ABOUT}`);
      expect(out).toContain(`missing: ${GUIDE}`);
      expect(out).toContain("README.md:3");
      await expect(stat(join(root, "links.lock"))).rejects.toThrow();
      expect((await stat(join(root, "README.md"))).mtimeMs).toBe(before.mtimeMs);
    });

    it("leaves out reserved names and blocked IP literals, but keeps a public IP literal", async () => {
      await writeFiles(root, {
        "docs/hosts.md": [
          "<http://[::1]/admin>",
          "<http://10.0.0.1/admin>",
          "<http://169.254.169.254/latest>",
          "<https://docs.example.org/page>",
          "<https://api.service.test/x>",
          "<http://localhost:3000/>",
          "<http://8.8.8.8/dns>",
          "",
        ].join("\n"),
      });
      const { code, out } = await necro(["--check", "docs/hosts.md"], noNetworkPorts());
      expect(code).toBe(1);
      expect(out).toContain("missing: http://8.8.8.8/dns");
      expect(out.match(/missing: /g)).toHaveLength(1);
    });

    it("exits 1 for a missing entry", async () => {
      await writeLock({ [GUIDE]: entry() });
      const { code, out } = await necro(["--check"], noNetworkPorts());
      expect(code).toBe(1);
      expect(out).toContain(`missing: ${ABOUT}`);
      expect(out).not.toContain(`missing: ${GUIDE}`);
    });

    it("exits 1 for an unused entry only when no paths are given", async () => {
      const STALE = "https://docs.acme-tools.dev/stale";
      await writeLock({ [GUIDE]: entry(), [ABOUT]: entry(), [STALE]: entry() });
      const all = await necro(["--check"], noNetworkPorts());
      expect(all.code).toBe(1);
      expect(all.out).toContain(`unused: ${STALE}`);
      const some = await necro(["--check", "docs"], noNetworkPorts());
      expect(some.code).toBe(0);
    });

    it("exits 1 when the file is not in canonical form", async () => {
      await writeLock({ [GUIDE]: entry(), [ABOUT]: entry() });
      const text = (await lockBytes()).toString("utf8");
      await writeFiles(root, { "links.lock": text.replace(/\n/g, "\r\n") });
      const { code, out } = await necro(["--check"], noNetworkPorts());
      expect(code).toBe(1);
      expect(out).toContain("not in canonical form");
    });
  });

  describe("--update", () => {
    it("re-observes every entry and sets recordedAt to today", async () => {
      await writeLock({
        [GUIDE]: entry({ title: "Old title", finalUrl: GUIDE }),
        [ABOUT]: entry(),
      });
      const { code } = await necro(["--update", "--no-archive"]);
      expect(code).toBe(0);
      const guide = (await readLock()).links.get(GUIDE)!;
      expect(guide.title).toBe("Guide");
      expect(guide.recordedAt).toBe("2026-06-01");
    });

    it("--update <url> re-observes only that entry", async () => {
      await writeLock({
        [GUIDE]: entry({ title: "Old title" }),
        [ABOUT]: entry({ title: "Old about" }),
      });
      const { code, ports } = await necro(["--update", GUIDE, "--no-archive"]);
      expect(code).toBe(0);
      const lock = await readLock();
      expect(lock.links.get(GUIDE)!.title).toBe("Guide");
      expect(lock.links.get(ABOUT)!.title).toBe("Old about");
      expect(ports.requests.some((r) => r.includes("/about"))).toBe(false);
    });

    it("--update <url> for a URL in neither the lock nor the Selection exits 2", async () => {
      await writeLock({ [GUIDE]: entry() });
      const { code, err } = await necro(["--update", "https://other.acme-tools.dev/x"]);
      expect(code).toBe(2);
      expect(err).toContain("https://other.acme-tools.dev/x");
    });

    it("a failed re-observation keeps the old values, names the URL and exits 1", async () => {
      await writeFiles(root, { "docs/c.md": `[old](${GONE})\n` });
      await writeLock({ [GUIDE]: entry(), [ABOUT]: entry(), [GONE]: entry({ title: "Was here" }) });
      const { code, err } = await necro(["--update", "--no-archive"]);
      expect(code).toBe(1);
      expect(err).toContain(GONE);
      expect((await readLock()).links.get(GONE)!.title).toBe("Was here");
      expect((await readLock()).links.get(GUIDE)!.title).toBe("Guide");
    });
  });

  it("--check --update exits 2", async () => {
    const { code, err } = await necro(["--check", "--update"], noNetworkPorts());
    expect(code).toBe(2);
    expect(err).toContain("cannot be used together");
  });

  it("a hostile lock exits 2 before any request, naming the JSON path and rule", async () => {
    const hostile = `{"links":{"https://user:pw@docs.acme-tools.dev/":{}},"lockfileVersion":1}\n`;
    for (const args of [[], ["--check"], ["--update"]]) {
      await writeFiles(root, { "links.lock": hostile });
      const ports = noNetworkPorts();
      const { code, err } = await necro(args, ports);
      expect(code).toBe(2);
      expect(err).toContain("$.links");
      expect(ports.requests).toEqual([]);
      expect((await lockBytes()).toString("utf8")).toBe(hostile);
    }
  });

  describe("pages not verified as the one linked", () => {
    const then = html("Guide", LOREM).body!;
    const drifted = html(
      "Guide",
      "Completely different words now fill this page. It sells garden furniture, outdoor heaters and patio lights " +
        "at discount prices, with free delivery on large orders and a newsletter about seasonal offers every week.",
    );
    const driftPorts = (): FakePorts =>
      fakePorts({
        pages: { ...pages, [GUIDE]: drifted },
        wayback: { captures: [{ timestamp: "20210305080012", status: 200, url: GUIDE }], captureBody: then },
        linkedAt: LINKED,
      });
    const reRegisteredPorts = (): FakePorts => ({
      ...fakePorts({ pages, wayback, linkedAt: LINKED }),
      rdap: makeMockRdapClient({
        status: "registered",
        registrationDate: new Date("2024-01-01T00:00:00Z"),
        expirationDate: null,
        nameservers: [],
      }),
    });

    it("--update <url> records a drifted page as it is now", async () => {
      await writeLock({ [GUIDE]: entry({ title: "Old title" }), [ABOUT]: entry() });
      const { code } = await necro(["--update", GUIDE], driftPorts());
      expect(code).toBe(0);
      const guide = (await readLock()).links.get(GUIDE)!;
      expect(guide.title).toBe("Guide");
      expect(guide.fingerprint).not.toBeNull();
      expect(guide.recordedAt).toBe("2026-06-01");
    });

    it("--update without a URL keeps the previous values of a drifted page and says why", async () => {
      await writeLock({ [GUIDE]: entry({ title: "Old title" }), [ABOUT]: entry() });
      const { code, err } = await necro(["--update"], driftPorts());
      expect(code).toBe(1);
      expect(err).toContain(`${GUIDE} is zombie/content-drift`);
      expect(err).toContain(`necro lock --update ${GUIDE}`);
      const lock = await readLock();
      expect(lock.links.get(GUIDE)).toEqual(entry({ title: "Old title" }));
      expect(lock.links.get(ABOUT)!.fingerprint).not.toBeNull();
    });

    it("an unverified re-registration is not recorded, and --update <url> refuses it", async () => {
      const first = await necro(["--no-archive"], reRegisteredPorts());
      expect(first.code).toBe(0);
      expect(first.err).toContain(`${GUIDE} is vampire/domain-reregistered`);
      expect(first.err).not.toContain(`necro lock --update ${GUIDE} records`);
      expect((await readLock()).links.get(GUIDE)).toMatchObject({ fingerprint: null, title: null, recordedAt: null });

      const forced = await necro(["--update", GUIDE, "--no-archive"], reRegisteredPorts());
      expect(forced.code).toBe(1);
      expect(forced.err).toContain(`${GUIDE} is vampire/domain-reregistered`);
      expect((await readLock()).links.get(GUIDE)!.fingerprint).toBeNull();
    });
  });

  it("a scan after necro lock still reports a page that changed since its link date", async () => {
    const then = html("Guide", LOREM).body!;
    const changed = html(
      "Guide",
      "Completely different words now fill this page. It sells garden furniture, outdoor heaters and patio lights " +
        "at discount prices, with free delivery on large orders and a newsletter about seasonal offers every week.",
    );
    const ports = (): FakePorts =>
      fakePorts({
        pages: { ...pages, [GUIDE]: changed },
        wayback: { captures: [{ timestamp: "20210305080012", status: 200, url: GUIDE }], captureBody: then },
        linkedAt: LINKED,
      });

    const locked = await necro([], ports());
    expect(locked.code).toBe(0);
    expect(locked.err).toContain(`${GUIDE} is zombie/content-drift`);
    expect(locked.err).toContain(`necro lock --update ${GUIDE}`);
    const guide = (await readLock()).links.get(GUIDE)!;
    expect(guide).toMatchObject({ recordedAt: null, finalUrl: null, title: null, fingerprint: null });
    expect(guide.linkedAt).toBe(LINKED.toISOString());
    expect((await readLock()).links.get(ABOUT)!.fingerprint).not.toBeNull();

    // A second run, with the snapshot now filled, still runs the séance.
    const again = await necro([], ports());
    expect(again.err).toContain(`${GUIDE} is zombie/content-drift`);
    expect((await readLock()).links.get(GUIDE)!.fingerprint).toBeNull();

    const h = harness(root, ports(), { git: createGit(root), now: () => NOW });
    const code = await run(["scan", "--format", "json", "--fail-on", "zombie"], h.deps);
    const report = JSON.parse(h.stdout.text()) as Array<{ canonicalUrl: string; verdict: string; reasonCode: string }>;
    expect(report.find((f) => f.canonicalUrl === GUIDE)).toMatchObject({
      verdict: "zombie",
      reasonCode: "content-drift",
    });
    expect(code).toBe(1);
  });

  it("scan uses the lock as the drift reference", async () => {
    await necro([]);
    const changed = html("Guide", "Completely different words now fill this page about cooking pasta and baking bread at home every day.");
    const ports = fakePorts({ pages: { ...pages, [GUIDE]: changed } });
    const h = harness(root, ports, { git: createGit(root), now: () => NOW });
    const code = await run(["scan", "--format", "json", "--fail-on", "zombie"], h.deps);
    expect(h.stdout.text()).toContain("content-drift");
    expect(h.stdout.text()).toContain("links.lock");
    expect(code).toBe(1);
  });
});
