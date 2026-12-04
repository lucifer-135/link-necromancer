/**
 * Regenerates demo/saved-scan.json from a real scan of examples/haunted-docs,
 * the source of the demo repository. One command, run from apps/web:
 *
 *   NECRO_LIVE=1 node --experimental-transform-types scripts/save-demo.ts
 *
 * PowerShell: $env:NECRO_LIVE = "1"; node --experimental-transform-types scripts/save-demo.ts
 *
 * The files, the commit and the blame dates come from the local git history
 * at HEAD, so no GitHub token is needed. Everything after the plan runs the
 * app's own server handlers in-process with the core production ports: the
 * link checks, fix searches and archive recalls go to the live network. That
 * is why the script refuses to run unless NECRO_LIVE=1.
 *
 * NEXT_PUBLIC_DEMO_REPO (owner/repo) names the public copy of the folder.
 * Without it the result is recorded under octocat/haunted-docs: the octocat
 * account belongs to GitHub, so nobody can register that name.
 *
 * --source <folder> names a git checkout whose root is the demo folder itself,
 * the local clone of the public repository. Every git command then runs in
 * that checkout, paths have no examples/haunted-docs/ prefix, and the commit,
 * the branch and the blame dates come from it, so they exist in the public
 * repository:
 *
 *   NECRO_LIVE=1 NEXT_PUBLIC_DEMO_REPO=owner/haunted-docs node --experimental-transform-types scripts/save-demo.ts --source ../../../haunted-docs
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFile as fsWriteFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { Verdict } from "@link-necromancer/core/pure";
import type { RecallResponse } from "../lib/api-types";
import type { PrefetchedBlame } from "../lib/ports/blame";
import type { PlanTreeEntry } from "../lib/ports/github-plan";
import type { SavedScan } from "../lib/scan/demo";
import type { Entry, ScanState } from "../lib/scan/state";

/** The folder whose real scan becomes the saved result, relative to the repository root. */
export const DEMO_SOURCE = "examples/haunted-docs";
/** Used when NEXT_PUBLIC_DEMO_REPO is not set. GitHub owns the octocat account. */
export const DEFAULT_DEMO_REPO = { owner: "octocat", repo: "haunted-docs" } as const;

const OUT = fileURLToPath(new URL("../demo/saved-scan.json", import.meta.url));
/** Base URL the browser client uses against the in-process handlers; `.invalid` never resolves. */
export const BASE = "http://save-demo.invalid";
const DEAD: ReadonlySet<Verdict> = new Set<Verdict>(["vampire", "ghost", "zombie"]);

type Handler = (req: Request) => Promise<Response>;

/** A `fetch` for the browser API client that answers from the app's route handlers in this process. */
export function inProcessFetch(handlers: { plan: Handler; check: Handler; seance: Handler }) {
  return async (url: string, init?: RequestInit): Promise<Response> => {
    const req = new Request(url, init);
    const path = new URL(req.url).pathname;
    if (path === "/api/plan") return handlers.plan(req);
    if (path === "/api/check") return handlers.check(req);
    if (path === "/api/seance") return handlers.seance(req);
    return new Response(null, { status: 404 });
  };
}

export interface GitResult {
  stdout: Buffer;
}

export type RunGit = (args: string[]) => Promise<GitResult>;

export interface SaveDemoDeps {
  writeFile: (path: string, text: string) => Promise<void>;
  log: (line: string) => void;
  /** Runs git in the repository root; replaceable in tests. */
  git?: RunGit;
  /** Makes a git runner for a --source checkout; replaceable in tests. */
  gitIn?: (cwd: string) => RunGit;
}

function thenText(e: Entry): string | undefined {
  if (e.recall.status !== "done") return undefined;
  const r = e.recall.response;
  if (r.seance?.ran && r.seance.evidence?.archiveText) return r.seance.evidence.archiveText;
  if (r.then?.ran) return r.then.archiveText || undefined;
  return undefined;
}

function hasNowText(e: Entry): boolean {
  return e.recall.status === "done" && Boolean(e.recall.response.seance?.ran && e.recall.response.seance.evidence?.liveText);
}

/**
 * First by: vampire/domain-reregistered, then zombie/content-drift, then any
 * dead verdict; each with archived then text. Within a rule, a finding that
 * also has live text comes first (the comparison then shows both pages),
 * then plan order.
 */
export function pickFeatured(entries: Iterable<Entry>, order: readonly string[] = []): string | undefined {
  const rank = new Map(order.map((k, i) => [k, i]));
  const withText = [...entries]
    .filter((e) => thenText(e) !== undefined)
    .sort((a, b) => Number(hasNowText(b)) - Number(hasNowText(a)) || (rank.get(a.key) ?? Infinity) - (rank.get(b.key) ?? Infinity));
  const rules: ((e: Entry) => boolean)[] = [
    (e) => e.finding.verdict === "vampire" && e.finding.reasonCode === "domain-reregistered",
    (e) => e.finding.verdict === "zombie" && e.finding.reasonCode === "content-drift",
    (e) => DEAD.has(e.finding.verdict),
  ];
  for (const rule of rules) {
    const hit = withText.find(rule);
    if (hit) return hit.key;
  }
  return undefined;
}

export function toSavedScan(state: ScanState, savedAt: string, encode: (e: Entry) => SavedScan["findings"][number]["finding"]): SavedScan | undefined {
  const plan = state.plan;
  if (!plan) return undefined;
  const featuredKey = pickFeatured(state.entries.values(), plan.targets.map((t) => t.key));
  if (!featuredKey) return undefined;
  const { scanToken: _token, expiresAt: _expires, ...rest } = plan;
  const recalls: Record<string, RecallResponse> = {};
  for (const e of state.entries.values()) if (e.recall.status === "done") recalls[e.key] = e.recall.response;
  return {
    kind: "saved-scan",
    v: 2,
    savedAt,
    featuredKey,
    // Tags are worthless without the key that signed them; they are dropped.
    plan: { ...rest, targets: rest.targets.map((t) => ({ ...t, tag: "" })) },
    findings: [...state.entries.values()].map((e) => ({ finding: encode(e), checkedAt: e.checkedAt })),
    recalls,
  };
}

function runGitIn(cwd: string): RunGit {
  return (args) =>
    new Promise((resolve, reject) => {
      execFile("git", args, { cwd, encoding: "buffer", maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
        if (err) reject(err);
        else resolve({ stdout });
      });
    });
}

async function gitText(git: RunGit, args: string[]): Promise<string> {
  return (await git(args)).stdout.toString("utf8").trim();
}

/**
 * Where the demo files are, for git. In this repository they sit under
 * examples/haunted-docs; in a --source checkout the root is the folder itself.
 * `lsTree` is the argument list after `-r -l -z`, with `SHA` for the commit.
 */
export function demoPaths(source: string | undefined): { folder: string; file: (path: string) => string; lsTree: string[] } {
  if (source !== undefined) return { folder: "", file: (path) => path, lsTree: ["SHA"] };
  return { folder: DEMO_SOURCE, file: (path) => `${DEMO_SOURCE}/${path}`, lsTree: ["--full-tree", "SHA", "--", DEMO_SOURCE] };
}

/** `git ls-tree -r -l -z <commit> [-- <folder>]`: NUL-separated records with mode, type, size and an unquoted path. An empty folder means the tree root. */
export function parseLsTree(out: string, folder: string): PlanTreeEntry[] {
  const prefix = folder === "" ? "" : `${folder}/`;
  const entries: PlanTreeEntry[] = [];
  for (const line of out.split("\0")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, , size] = line.slice(0, tab).trim().split(/\s+/);
    const path = line.slice(tab + 1);
    if (!path.startsWith(prefix) || (type !== "blob" && type !== "tree" && type !== "commit")) continue;
    const entry: PlanTreeEntry = { path: path.slice(prefix.length), type, mode };
    const n = Number(size);
    if (Number.isInteger(n) && n >= 0) entry.size = n;
    entries.push(entry);
  }
  return entries;
}

interface BlameLine {
  oid: string;
  date: Date;
}

/** `git blame --porcelain`: final line number to commit oid and author time. */
export function parseBlame(out: string): Map<number, BlameLine> {
  const lines = new Map<number, BlameLine>();
  const times = new Map<string, Date>();
  let oid: string | undefined;
  let finalLine = 0;
  for (const raw of out.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (oid === undefined) {
      const m = /^([0-9a-f]{40}) \d+ (\d+)(?: \d+)?$/.exec(line);
      if (m) {
        oid = m[1];
        finalLine = Number(m[2]);
      }
      continue;
    }
    if (line.startsWith("author-time ")) times.set(oid, new Date(Number(line.slice(12)) * 1000));
    else if (line.startsWith("\t")) {
      const date = times.get(oid);
      if (date && !/^0+$/.test(oid)) lines.set(finalLine, { oid, date });
      oid = undefined;
    }
  }
  return lines;
}

async function localBlame(git: RunGit, sha: string, paths: string[], file: (path: string) => string): Promise<PrefetchedBlame> {
  const byFile = new Map<string, Map<number, BlameLine>>();
  const failed = new Set<string>();
  for (const path of paths) {
    try {
      const out = await git(["blame", "--porcelain", sha, "--", file(path)]);
      byFile.set(path, parseBlame(out.stdout.toString("utf8")));
    } catch {
      failed.add(path);
    }
  }
  return {
    failedFiles: failed,
    async getLinkedAt(file, line) {
      return byFile.get(file)?.get(line)?.date ?? null;
    },
    commitFor(file, line) {
      return byFile.get(file)?.get(line)?.oid;
    },
  };
}

function demoRepo(env: Record<string, string | undefined>): { owner: string; repo: string } | undefined {
  const value = env.NEXT_PUBLIC_DEMO_REPO?.trim();
  if (!value) return { ...DEFAULT_DEMO_REPO };
  const [owner, repo, ...rest] = value.split("/");
  if (!owner || !repo || rest.length > 0) return undefined;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo)) return undefined;
  return { owner, repo };
}

export async function main(env: Record<string, string | undefined>, deps: SaveDemoDeps, argv: string[] = []): Promise<number> {
  if (env.NECRO_LIVE !== "1") {
    deps.log("save-demo makes live network requests; set NECRO_LIVE=1 to run it.");
    return 1;
  }
  let source: string | undefined;
  try {
    source = parseArgs({ args: argv, options: { source: { type: "string" } }, strict: true, allowPositionals: false }).values.source;
  } catch (err) {
    deps.log(`${err instanceof Error ? err.message : String(err)} Usage: save-demo.ts [--source <folder>]`);
    return 1;
  }
  if (source !== undefined && source.trim() === "") {
    deps.log("--source needs a folder. Usage: save-demo.ts [--source <folder>]");
    return 1;
  }
  const repoName = demoRepo(env);
  if (!repoName) {
    deps.log("NEXT_PUBLIC_DEMO_REPO must be owner/repo.");
    return 1;
  }

  // Loaded only here, so the refusal above needs none of the live machinery.
  const [{ createHttpClient }, { createApiFetch, createApiBudget }, { createWebPorts }, { createRateLimiter }, serverConfig, plan, check, seance, apiClient, controller, state, wire] =
    await Promise.all([
      import("@link-necromancer/core"),
      import("../lib/ports/api-fetch"),
      import("../lib/ports/index"),
      import("../lib/rate-limit"),
      import("../lib/server-config"),
      import("../lib/server/plan"),
      import("../lib/server/check"),
      import("../lib/server/seance"),
      import("../lib/scan/api-client"),
      import("../lib/scan/controller"),
      import("../lib/scan/state"),
      import("../lib/wire"),
    ]);
  const { validateSavedScan } = await import("../lib/scan/demo");

  const scriptDir = fileURLToPath(new URL(".", import.meta.url));
  const paths = demoPaths(source);
  const where = source === undefined ? DEMO_SOURCE : resolve(source);
  const git =
    deps.git ??
    (source === undefined
      ? runGitIn(await gitText(runGitIn(scriptDir), ["rev-parse", "--show-toplevel"]))
      : (deps.gitIn ?? runGitIn)(where));
  if (source !== undefined) {
    // The checkout root must be the demo folder, or the paths would not match the public repository.
    const prefix = await gitText(git, ["rev-parse", "--show-prefix"]).catch(() => undefined);
    if (prefix !== "") {
      deps.log(`${where} is not the root of a git checkout.`);
      return 1;
    }
  }
  const sha = await gitText(git, ["rev-parse", "HEAD"]);
  const branch = await gitText(git, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const lsTreeArgs = paths.lsTree.map((a) => (a === "SHA" ? sha : a));
  const tree = parseLsTree(await gitText(git, ["ls-tree", "-r", "-l", "-z", ...lsTreeArgs]), paths.folder);
  if (tree.length === 0) {
    deps.log(`${where} has no committed files at ${sha.slice(0, 7)}.`);
    return 1;
  }

  // A fresh secret for this run only: the saved file keeps no token or tag.
  // No GitHub token: the GitHub client then asks without one.
  const config = {
    ok: true as const,
    githubToken: "",
    keys: serverConfig.deriveKeys(randomBytes(48).toString("base64")),
    demoRepo: `${repoName.owner}/${repoName.repo}`,
  };
  const limiter = () => createRateLimiter(100_000, 600_000);
  const apiFetch = createApiFetch();

  const planHandler = plan.createPlanHandler({
    config,
    limiter: limiter(),
    budget: createApiBudget(),
    github: {
      getRepo: async () => ({ defaultBranch: branch === "HEAD" ? "main" : branch }),
      getBranchSha: async () => sha,
      getTree: async () => ({ entries: tree, truncated: false }),
      refreshRateLimit: async () => undefined,
    },
    readFile: async (_ref, path, maxBytes) => {
      const bytes = (await git(["show", `${sha}:${paths.file(path)}`])).stdout;
      if (bytes.length > maxBytes) throw new Error(`${path} is over ${maxBytes} bytes`);
      return bytes;
    },
    blame: (_ref, blamePaths) => localBlame(git, sha, blamePaths, paths.file),
  });
  const makePorts = (scheduler: Parameters<typeof createWebPorts>[0]["scheduler"]) =>
    createWebPorts({ githubToken: "", apiFetch, scheduler, http: createHttpClient() });
  const checkHandler = check.createCheckHandler({ config, limiter: limiter(), makePorts });
  const seanceHandler = seance.createSeanceHandler({ config, limiter: limiter(), makePorts });
  const inProcess = inProcessFetch({ plan: planHandler, check: checkHandler, seance: seanceHandler });

  let s = state.initialScanState();
  let decided = 0;
  const dispatch = (e: Parameters<typeof state.scanReducer>[1]) => {
    s = state.scanReducer(s, e);
    if (e.type === "finding") deps.log(`${String(++decided).padStart(3)} ${e.finding.verdict.padEnd(8)} ${e.finding.reasonCode.padEnd(20)} ${e.key}`);
    if (e.type === "recall-done") deps.log(`    recall ${e.response.want} ${e.response.reason ?? "ok"} ${e.key}`);
  };
  deps.log(`Scanning ${where} at ${sha.slice(0, 7)} as ${repoName.owner}/${repoName.repo}.`);
  await controller.runScan({
    owner: repoName.owner,
    repo: repoName.repo,
    api: apiClient.createApiClient(inProcess, BASE),
    dispatch,
    getState: () => s,
    signal: new AbortController().signal,
  });
  if (s.phase !== "done") {
    deps.log(`The scan ended in the ${s.phase} state${s.error ? `: ${s.error.message}` : ""}.`);
    return 1;
  }
  const saved = toSavedScan(s, new Date().toISOString(), (e) => wire.encodeFinding({ ...e.finding, occurrences: [] }));
  if (!saved) {
    deps.log("No dead finding with archived text was found; the demo needs one.");
    return 1;
  }
  validateSavedScan(JSON.parse(JSON.stringify(saved)));
  await deps.writeFile(OUT, `${JSON.stringify(saved, null, 2)}\n`);
  deps.log(`Wrote ${OUT} with ${saved.findings.length} findings; featured ${saved.featuredKey}.`);
  return 0;
}

const CORE_SRC = new URL("../../../packages/core/src/", import.meta.url);
const CORE_ENTRIES: Readonly<Record<string, string>> = {
  "@link-necromancer/core": "index.ts",
  "@link-necromancer/core/pure": "pure.ts",
  "@link-necromancer/core/node": "node/index.ts",
};

/**
 * Lets plain Node run the app's TypeScript: extensionless relative imports
 * resolve to `.ts`, core's `.js` imports to their `.ts` sources, and the core
 * entry points to source, so no build is needed first.
 */
export function registerTypeScriptResolution(): void {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const core = CORE_ENTRIES[specifier];
      if (core !== undefined) return nextResolve(new URL(core, CORE_SRC).href, context);
      const relative = specifier.startsWith("./") || specifier.startsWith("../");
      const fromTs = context.parentURL?.endsWith(".ts") === true;
      if (!relative || !fromTs) return nextResolve(specifier, context);
      const candidates = specifier.endsWith(".js")
        ? [specifier.slice(0, -3) + ".ts", specifier]
        : /\.[a-z]+$/i.test(specifier.split("/").pop() ?? "")
          ? [specifier]
          : [`${specifier}.ts`, `${specifier}/index.ts`];
      let lastError: unknown;
      for (const candidate of candidates) {
        try {
          return nextResolve(candidate, context);
        } catch (err) {
          lastError = err;
        }
      }
      throw lastError;
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  registerTypeScriptResolution();
  void main(
    process.env,
    {
      writeFile: (path, text) => fsWriteFile(path, text, "utf8"),
      log: (line) => console.log(line),
    },
    process.argv.slice(2),
  ).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    },
  );
}
