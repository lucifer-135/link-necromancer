/**
 * applyFixes with a root directory (cli-and-action C1) and the applied-fix
 * list (C4). The patcher writes only regular files inside `rootDir`, never
 * through a symbolic link, and lists every URL replacement it writes.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyFixes, type PatchIo } from "../src/patch/index.js";
import { extractUrls } from "../src/extract/index.js";
import { makeMockBlameProvider } from "../src/ports/mocks/blame.js";
import type { FixCandidate, Finding, Occurrence } from "../src/types.js";

const noBlame = makeMockBlameProvider(null);
const OLD = "https://old.acme.dev/1";
const NEW = "https://new.acme.dev/1";
const TEXT = `[x](${OLD})\n`;

async function occurrencesOf(text: string, file: string): Promise<Occurrence[]> {
  return extractUrls(Buffer.from(text, "utf8"), file, noBlame, {});
}

function fix(url: string, over: Partial<FixCandidate> = {}): FixCandidate {
  return { url, confidence: 0.98, source: "live-redirect", autoApply: true, ...over };
}

function finding(occurrences: Occurrence[], fixes: FixCandidate[]): Finding {
  const first = occurrences[0]!;
  return {
    canonicalUrl: first.canonicalUrl,
    fragment: first.fragment,
    occurrences,
    verdict: "ghost",
    reasonCode: "http-404",
    confidence: 1,
    unverified: false,
    evidence: {},
    fixes,
    candidates: [],
    reRegistrationSignal: false,
  };
}

/** The occurrences of TEXT, as if it had been scanned at `file`. */
async function at(file: string): Promise<Occurrence[]> {
  return (await occurrencesOf(TEXT, "a.md")).map((o) => ({ ...o, file }));
}

let base: string;
let root: string;
let outside: string;

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "necro-patch-")));
  root = path.join(base, "root");
  outside = path.join(base, "outside");
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function read(p: string): string {
  return fs.readFileSync(p, "utf8");
}

/** Creates a symbolic link, or returns false where the OS does not allow it. */
function trySymlink(target: string, link: string, type?: "file" | "dir" | "junction"): boolean {
  try {
    fs.symlinkSync(target, link, type);
    return true;
  } catch {
    return false;
  }
}

describe("applyFixes with rootDir", () => {
  it("patches a file inside rootDir", async () => {
    fs.mkdirSync(path.join(root, "docs"));
    fs.writeFileSync(path.join(root, "docs", "a.md"), TEXT);
    const summary = await applyFixes([finding(await at("docs/a.md"), [fix(NEW)])], {}, false, { rootDir: root });
    expect(summary.patchedFiles).toEqual(["docs/a.md"]);
    expect(summary.skippedFixes).toBe(0);
    expect(read(path.join(root, "docs", "a.md"))).toBe(`[x](${NEW})\n`);
  });

  it("refuses a path outside rootDir and writes nothing there", async () => {
    fs.writeFileSync(path.join(outside, "a.md"), TEXT);
    const occs = await at("../outside/a.md");
    const summary = await applyFixes([finding(occs, [fix(NEW)])], {}, false, { rootDir: root });
    expect(summary.patchedFiles).toEqual([]);
    expect(summary.skippedFixes).toBe(1);
    expect(summary.applied).toEqual([]);
    expect(read(path.join(outside, "a.md"))).toBe(TEXT);
  });

  it("refuses an absolute path, even one inside rootDir", async () => {
    fs.writeFileSync(path.join(root, "a.md"), TEXT);
    const occs = await at(path.join(root, "a.md"));
    const summary = await applyFixes([finding(occs, [fix(NEW)])], {}, false, { rootDir: root });
    expect(summary.patchedFiles).toEqual([]);
    expect(summary.skippedFixes).toBe(1);
    expect(read(path.join(root, "a.md"))).toBe(TEXT);
  });

  it("refuses a symbolic link to a file", async (ctx) => {
    const target = path.join(outside, "a.md");
    fs.writeFileSync(target, TEXT);
    if (!trySymlink(target, path.join(root, "link.md"), "file")) ctx.skip();
    const summary = await applyFixes([finding(await at("link.md"), [fix(NEW)])], {}, false, { rootDir: root });
    expect(summary.patchedFiles).toEqual([]);
    expect(summary.skippedFixes).toBe(1);
    expect(read(target)).toBe(TEXT);
  });

  it("refuses a file reached through a linked directory", async (ctx) => {
    const target = path.join(outside, "a.md");
    fs.writeFileSync(target, TEXT);
    const type = process.platform === "win32" ? "junction" : "dir";
    if (!trySymlink(outside, path.join(root, "docs"), type)) ctx.skip();
    const summary = await applyFixes([finding(await at("docs/a.md"), [fix(NEW)])], {}, false, { rootDir: root });
    expect(summary.patchedFiles).toEqual([]);
    expect(read(target)).toBe(TEXT);
  });

  it("still patches the other files when one is refused", async () => {
    fs.writeFileSync(path.join(root, "a.md"), TEXT);
    fs.writeFileSync(path.join(outside, "a.md"), TEXT);
    const occs = [...(await at("a.md")), ...(await at("../outside/a.md"))];
    const summary = await applyFixes([finding(occs, [fix(NEW)])], {}, false, { rootDir: root });
    expect(summary.patchedFiles).toEqual(["a.md"]);
    expect(summary.skippedFixes).toBe(1);
    expect(read(path.join(root, "a.md"))).toBe(`[x](${NEW})\n`);
    expect(read(path.join(outside, "a.md"))).toBe(TEXT);
  });

  it("dry run reads but never writes", async () => {
    fs.writeFileSync(path.join(root, "a.md"), TEXT);
    const summary = await applyFixes([finding(await at("a.md"), [fix(NEW)])], {}, true, { rootDir: root });
    expect(summary.patchedFiles).toEqual(["a.md"]);
    expect(read(path.join(root, "a.md"))).toBe(TEXT);
  });
});

describe("applyFixes with a PatchIo", () => {
  it("never asks the io for a path outside the root", async () => {
    const asked: string[] = [];
    const io: PatchIo = {
      async readFile(file) {
        asked.push(file);
        return Buffer.from(TEXT, "utf8");
      },
      async writeFile(file) {
        asked.push(`write ${file}`);
      },
    };
    const occs = [
      ...(await at("../a.md")),
      ...(await at("/etc/a.md")),
      ...(await at("C:/a.md")),
      ...(await at("docs/../../a.md")),
      ...(await at("ok.md")),
    ];
    const summary = await applyFixes([finding(occs, [fix(NEW)])], {}, false, io);
    expect(asked).toEqual(["ok.md", "write ok.md"]);
    expect(summary.patchedFiles).toEqual(["ok.md"]);
    expect(summary.skippedFixes).toBe(4);
  });
});

describe("PatchSummary.applied", () => {
  function memoryIo(files: Record<string, string>): PatchIo {
    const store = new Map<string, Buffer>(Object.entries(files).map(([k, v]) => [k, Buffer.from(v, "utf8")]));
    return {
      async readFile(file) {
        const b = store.get(file);
        if (!b) throw new Error(`ENOENT ${file}`);
        return b;
      },
      async writeFile(file, data) {
        store.set(file, data);
      },
    };
  }

  it("lists every URL replacement written, in file and position order", async () => {
    const a = `[x](${OLD})\n\n[y](https://old.acme.dev/2)\n`;
    const b = `[z](${OLD})\n`;
    const occsA = await occurrencesOf(a, "a.md");
    const occsB = await occurrencesOf(b, "b.md");
    const one = finding([occsA[0]!, occsB[0]!], [fix(NEW)]);
    const two: Finding = {
      ...finding([occsA[1]!], [fix("https://old.acme.dev/unused", { confidence: 0.95, source: "sitemap" })]),
      verdict: "zombie",
      reasonCode: "soft-404",
      confidence: 0.8,
    };
    const summary = await applyFixes([one, two], {}, false, memoryIo({ "a.md": a, "b.md": b }));
    expect(summary.applied).toEqual([
      { file: "a.md", line: 1, oldUrl: OLD, newUrl: NEW, source: "live-redirect", confidence: 0.98, verdict: "ghost", reasonCode: "http-404" },
      {
        file: "a.md",
        line: 3,
        oldUrl: "https://old.acme.dev/2",
        newUrl: "https://old.acme.dev/unused",
        source: "sitemap",
        confidence: 0.95,
        verdict: "zombie",
        reasonCode: "soft-404",
      },
      { file: "b.md", line: 1, oldUrl: OLD, newUrl: NEW, source: "live-redirect", confidence: 0.98, verdict: "ghost", reasonCode: "http-404" },
    ]);
  });

  it("is filled in a dry run too", async () => {
    const summary = await applyFixes([finding(await at("a.md"), [fix(NEW)])], {}, true, memoryIo({ "a.md": TEXT }));
    expect(summary.applied).toHaveLength(1);
  });

  it("has an empty newUrl for an unlink and leaves out fixes already in the file", async () => {
    const text = `[keep me](${OLD}) and [done](${NEW})\n`;
    const occs = await occurrencesOf(text, "a.md");
    const unlink = finding([occs[0]!], [{ url: "", confidence: 0.99, source: "unlink", autoApply: true }]);
    unlink.verdict = "vampire";
    unlink.reasonCode = "domain-available";
    // Its URL is already the fix target: nothing is written for it.
    const already = finding([{ ...occs[1]!, rawUrl: OLD }], [fix(NEW)]);
    const summary = await applyFixes([unlink, already], {}, false, memoryIo({ "a.md": text }));
    expect(summary.applied).toEqual([
      {
        file: "a.md",
        line: 1,
        oldUrl: OLD,
        newUrl: "",
        source: "unlink",
        confidence: 0.99,
        verdict: "vampire",
        reasonCode: "domain-available",
      },
    ]);
  });

  it("is empty when nothing applies", async () => {
    const summary = await applyFixes(
      [finding(await at("a.md"), [fix(NEW, { confidence: 0.5 })])],
      {},
      false,
      memoryIo({ "a.md": TEXT }),
    );
    expect(summary).toEqual({ patchedFiles: [], skippedFixes: 1, applied: [] });
  });
});
