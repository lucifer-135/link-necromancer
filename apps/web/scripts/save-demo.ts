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
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { writeFile as fsWriteFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliDecompressSync, constants as zlibConstants, gunzipSync, inflateSync } from "node:zlib";
import type { HttpClient, Verdict } from "@link-necromancer/core/pure";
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
const BASE = "http://save-demo.invalid";
const DEAD: ReadonlySet<Verdict> = new Set<Verdict>(["vampire", "ghost", "zombie"]);

export interface GitResult {
  stdout: Buffer;
}

export type RunGit = (args: string[]) => Promise<GitResult>;

export interface SaveDemoDeps {
  writeFile: (path: string, text: string) => Promise<void>;
  log: (line: string) => void;
  /** Runs git in the repository root; replaceable in tests. */
  git?: RunGit;
}

// ── Featured finding and the saved file ─────────────────────────────────────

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

// ── The repository from local git ───────────────────────────────────────────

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

/** `git ls-tree -r -l -z HEAD -- <folder>`: NUL-separated records with mode, type, size and an unquoted path. */
export function parseLsTree(out: string, folder: string): PlanTreeEntry[] {
  const prefix = `${folder}/`;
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

async function localBlame(git: RunGit, sha: string, paths: string[]): Promise<PrefetchedBlame> {
  const byFile = new Map<string, Map<number, BlameLine>>();
  const failed = new Set<string>();
  for (const path of paths) {
    try {
      const out = await git(["blame", "--porcelain", sha, "--", `${DEMO_SOURCE}/${path}`]);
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

// ── Archived bodies ─────────────────────────────────────────────────────────

const DECODERS: Readonly<Record<string, (b: Buffer) => Buffer>> = {
  gzip: (b) => gunzipSync(b, { finishFlush: zlibConstants.Z_SYNC_FLUSH }),
  "x-gzip": (b) => gunzipSync(b, { finishFlush: zlibConstants.Z_SYNC_FLUSH }),
  deflate: (b) => inflateSync(b, { finishFlush: zlibConstants.Z_SYNC_FLUSH }),
  br: (b) => brotliDecompressSync(b, { finishFlush: zlibConstants.BROTLI_OPERATION_FLUSH }),
};

/**
 * Wayback `id_` captures come back with the archived Content-Encoding (gzip,
 * br) even when the request asks for none, and the core HTTP client returns
 * the bytes as they arrive. This wrapper decodes them, so the saved result
 * holds the page text and not compressed bytes. Responses keep every other
 * field, including `discard()`.
 */
export function decodingHttp(inner: HttpClient): HttpClient {
  return {
    async fetch(url, options) {
      const r = await inner.fetch(url, options);
      const name = Object.keys(r.headers).find((k) => k.toLowerCase() === "content-encoding");
      const decode = name === undefined ? undefined : DECODERS[r.headers[name].trim().toLowerCase()];
      if (name === undefined || decode === undefined) return r;
      const headers = { ...r.headers };
      delete headers[name];
      let decoded: Promise<Buffer> | undefined;
      const body = () => (decoded ??= r.bodyBuffer().then(decode));
      return { ...r, headers, bodyBuffer: body, bodyText: async () => (await body()).toString("utf8") };
    },
  };
}

// ── Running the scan ────────────────────────────────────────────────────────

export async function main(env: Record<string, string | undefined>, deps: SaveDemoDeps): Promise<number> {
  if (env.NECRO_LIVE !== "1") {
    deps.log("save-demo makes live network requests; set NECRO_LIVE=1 to run it.");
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
  const git = deps.git ?? runGitIn(await gitText(runGitIn(scriptDir), ["rev-parse", "--show-toplevel"]));
  const sha = await gitText(git, ["rev-parse", "HEAD"]);
  const branch = await gitText(git, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const tree = parseLsTree(await gitText(git, ["ls-tree", "-r", "-l", "-z", "--full-tree", sha, "--", DEMO_SOURCE]), DEMO_SOURCE);
  if (tree.length === 0) {
    deps.log(`${DEMO_SOURCE} has no committed files at ${sha.slice(0, 7)}.`);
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
      const bytes = (await git(["show", `${sha}:${DEMO_SOURCE}/${path}`])).stdout;
      if (bytes.length > maxBytes) throw new Error(`${path} is over ${maxBytes} bytes`);
      return bytes;
    },
    blame: (_ref, paths) => localBlame(git, sha, paths),
  });
  const makePorts = (scheduler: Parameters<typeof createWebPorts>[0]["scheduler"]) =>
    createWebPorts({ githubToken: "", apiFetch, scheduler, http: decodingHttp(createHttpClient()) });
  const checkHandler = check.createCheckHandler({ config, limiter: limiter(), makePorts });
  const seanceHandler = seance.createSeanceHandler({ config, limiter: limiter(), makePorts });

  const inProcess = async (url: string, init?: RequestInit): Promise<Response> => {
    const req = new Request(url, init);
    const path = new URL(req.url).pathname;
    if (path === "/api/plan") return planHandler(req);
    if (path === "/api/check") return checkHandler(req);
    if (path === "/api/seance") return seanceHandler(req);
    return new Response(null, { status: 404 });
  };

  let s = state.initialScanState();
  let decided = 0;
  const dispatch = (e: Parameters<typeof state.scanReducer>[1]) => {
    s = state.scanReducer(s, e);
    if (e.type === "finding") deps.log(`${String(++decided).padStart(3)} ${e.finding.verdict.padEnd(8)} ${e.finding.reasonCode.padEnd(20)} ${e.key}`);
    if (e.type === "recall-done") deps.log(`    recall ${e.response.want} ${e.response.reason ?? "ok"} ${e.key}`);
  };
  deps.log(`Scanning ${DEMO_SOURCE} at ${sha.slice(0, 7)} as ${repoName.owner}/${repoName.repo}.`);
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

// ── Running as a script ─────────────────────────────────────────────────────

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
function registerTypeScriptResolution(): void {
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
  void main(process.env, {
    writeFile: (path, text) => fsWriteFile(path, text, "utf8"),
    log: (line) => console.log(line),
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    },
  );
}
