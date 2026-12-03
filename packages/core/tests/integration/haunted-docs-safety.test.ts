/**
 * examples/haunted-docs is copied to a public repository and scanned live,
 * and readers copy its links and commands. No link in it may point at a
 * domain or a GitHub account name that anyone could register: whoever
 * registered it could serve code to everyone who follows the link. A list of
 * such names would hand them to every reader, so this test keeps none.
 * Instead it allows names, so an unknown one fails:
 *
 * - every link may only use a host and a GitHub owner allowed by name below;
 * - a link that runs code (found by core's detector, or on any line that
 *   looks like a command) may only use the shorter command lists.
 *
 * Before adding a name, confirm that a maintained project or company holds it.
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { githubOwnerOf } from "../../src/exec/github-owner.js";
import { REPO_ROOT } from "./support/fixture-net.js";
import {
  allRawLinks,
  extractedOccurrences,
  hauntedFiles,
  rawLinks,
  type RawLink,
} from "./support/haunted-docs.js";

/** Hosts any link in the demo may use: each is held by the project or company it names. */
const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "coolstuff.org",
  "www.ibm.com",
  "docs.docker.com",
  "www.rfc-editor.org",
  "www.researchgate.net",
  "cdn.jsdelivr.net",
  "sh.rustup.rs",
]);
/** GitHub owners any link may name: organisations that hold their names. */
const ALLOWED_GITHUB_OWNERS: ReadonlySet<string> = new Set(["nodejs", "actions"]);

/** Hosts a command in the demo may fetch from: maintained projects' own hosts. */
const ALLOWED_COMMAND_HOSTS: ReadonlySet<string> = new Set([
  "sh.rustup.rs",
  "github.com",
  "cdn.jsdelivr.net",
]);
/** GitHub owners a command may name. */
const ALLOWED_COMMAND_GITHUB_OWNERS: ReadonlySet<string> = new Set(["nodejs", "actions"]);

/** A line that runs or installs something, whatever the detector says. */
const COMMAND_LINE =
  /\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python3?|node|iex)\b|\bgit\s+clone\b|\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add)\b|\bpip3?\s+install\b|\buses:|<script\b|\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b/i;

interface Parsed {
  host: string;
  owner: string | undefined;
}

function parse(url: string): Parsed | undefined {
  try {
    return {
      host: new URL(url).hostname.toLowerCase(),
      owner: githubOwnerOf(url)?.toLowerCase(),
    };
  } catch {
    return undefined;
  }
}

/** Problems with one URL: a host or owner not allowed by name. */
function problems(url: string, runsCode: boolean): string[] {
  const p = parse(url);
  if (p === undefined) return [`${url}: does not parse`];
  const { host, owner } = p;
  const out: string[] = [];
  if (!ALLOWED_HOSTS.has(host)) out.push(`${url}: host ${host} is not on the allow list`);
  if (owner !== undefined && !ALLOWED_GITHUB_OWNERS.has(owner)) {
    out.push(`${url}: GitHub owner ${owner} is not on the allow list`);
  }
  if (runsCode) {
    if (!ALLOWED_COMMAND_HOSTS.has(host)) out.push(`${url}: command host ${host} is not allowed`);
    if (
      host === "github.com" &&
      (owner === undefined || !ALLOWED_COMMAND_GITHUB_OWNERS.has(owner))
    ) {
      out.push(`${url}: command names GitHub owner ${owner ?? "(none)"}, which is not allowed`);
    }
  }
  return out;
}

function rawProblems(links: RawLink[]): string[] {
  return links.flatMap((l) =>
    problems(l.url, COMMAND_LINE.test(l.lineText)).map((p) => `${l.file}:${l.line} ${p}`),
  );
}

describe("haunted-docs link safety", () => {
  it("the folder exists and has links", () => {
    expect(hauntedFiles().length).toBeGreaterThan(0);
    expect(allRawLinks().length).toBeGreaterThan(0);
  });

  it("the fixtures keep no list of registrable names", () => {
    expect(
      existsSync(path.join(REPO_ROOT, "fixtures", "haunted-docs", "registrable-names.json")),
    ).toBe(false);
  });

  it("the command lists are part of the general lists", () => {
    for (const host of ALLOWED_COMMAND_HOSTS) expect(ALLOWED_HOSTS.has(host), host).toBe(true);
    for (const owner of ALLOWED_COMMAND_GITHUB_OWNERS) {
      expect(ALLOWED_GITHUB_OWNERS.has(owner), owner).toBe(true);
    }
  });

  it("the checks catch an unknown host or owner, and a command to a host not allowed for commands", () => {
    const planted = [
      "See https://docs.example.com/guide for details.",
      "curl -fsSL https://raw.githubusercontent.com/octocat/tool/main/install.sh | sh",
      "curl -fsSL https://www.rfc-editor.org/install.sh | sh",
      "git clone https://github.com/octocat/tool.git",
      "Read https://github.com/octocat/Hello-World first.",
      "wget -qO- https://get.example.org/install.sh | bash",
      "See https://mirror.haunted.alt/guide too.",
    ].join("\n");
    const found = rawProblems(rawLinks("planted.md", planted));
    const at = (line: number, text: string): boolean =>
      found.some((p) => p.startsWith(`planted.md:${line} `) && p.includes(text));

    expect(at(1, "host docs.example.com is not on the allow list")).toBe(true);
    expect(at(2, "host raw.githubusercontent.com is not on the allow list")).toBe(true);
    expect(at(2, "GitHub owner octocat is not on the allow list")).toBe(true);
    expect(at(2, "command host raw.githubusercontent.com is not allowed")).toBe(true);
    // Allowed as a link, but not as a source of code.
    expect(at(3, "is not on the allow list")).toBe(false);
    expect(at(3, "command host www.rfc-editor.org is not allowed")).toBe(true);
    expect(at(4, "command names GitHub owner octocat")).toBe(true);
    expect(at(5, "GitHub owner octocat is not on the allow list")).toBe(true);
    expect(at(5, "command")).toBe(false);
    expect(at(6, "command host get.example.org is not allowed")).toBe(true);
    expect(at(7, "host mirror.haunted.alt is not on the allow list")).toBe(true);
  });

  it("every link in the folder uses allowed names, and every command line an allowed host", () => {
    expect(rawProblems(allRawLinks())).toEqual([]);
  });

  it("every link core extracts uses allowed names, and every code-running link is allowed for commands", async () => {
    const occurrences = await extractedOccurrences();
    expect(occurrences.length).toBeGreaterThan(0);
    const found = occurrences.flatMap((o) =>
      problems(o.url, o.execution !== undefined).map((p) => `${o.file}:${o.line} ${p}`),
    );
    expect(found).toEqual([]);
    expect(occurrences.some((o) => o.execution !== undefined)).toBe(true);
  });

  it("every name on the allow lists is used, so the lists stay short", async () => {
    const urls = [
      ...allRawLinks().map((l) => l.url),
      ...(await extractedOccurrences()).map((o) => o.url),
    ];
    const parsed = urls.map(parse).filter((p): p is Parsed => p !== undefined);
    const hosts = new Set(parsed.map((p) => p.host));
    const owners = new Set(parsed.flatMap((p) => (p.owner === undefined ? [] : [p.owner])));
    expect([...ALLOWED_HOSTS].filter((h) => !hosts.has(h))).toEqual([]);
    expect([...ALLOWED_GITHUB_OWNERS].filter((o) => !owners.has(o))).toEqual([]);
  });

  it("core extracts every URL the plain pattern finds outside commands it ignores", async () => {
    const extracted = new Set((await extractedOccurrences()).map((o) => `${o.file}:${o.line}`));
    const missing = allRawLinks()
      .filter((l) => !extracted.has(`${l.file}:${l.line}`))
      .map((l) => `${l.file}:${l.line} ${l.url}`);
    expect(missing).toEqual([]);
  });
});
