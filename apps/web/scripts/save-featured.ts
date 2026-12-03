/**
 * Saves the landing page's featured comparison, demo/featured.json: one link
 * of one public GitHub repository, checked with the hosted code path. Run
 * from apps/web:
 *
 *   NECRO_LIVE=1 node --experimental-transform-types scripts/save-featured.ts
 *
 * PowerShell: $env:NECRO_LIVE = "1"; node --experimental-transform-types scripts/save-featured.ts
 *
 * Options (all optional; the defaults are the featured link):
 *   --repo owner/repo  --file path/in/repo.md  --line 89  --url https://...  --label "A popular ..."
 *
 * The app's own plan, check and séance handlers run in this process with the
 * production ports: GitHub REST for the repository, branch and tree, raw
 * file reads through the SSRF guard, GraphQL blame for the date, then the
 * link check, the fix search and the archive recall on the live network.
 * The plan is limited to the one file, so it costs a handful of requests.
 *
 * GITHUB_TOKEN is read from the environment and only ever sent to
 * api.github.com; it is never logged or written. Without it the GitHub API
 * allows 60 requests an hour and no GraphQL at all, so the date comes from
 * the file's commit history instead: the oldest commit, walking back from
 * the newest and through renames of the file, whose copy still has the
 * linked line as it is now. That is the commit git blame names for the line.
 * Page texts are cut to their first 2,000 characters, so the file stays small.
 */

import { randomBytes } from "node:crypto";
import { writeFile as fsWriteFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Verdict } from "@link-necromancer/core/pure";
import type { PlanResponse, PlanTarget, RecallResponse } from "../lib/api-types";
import type { PrefetchedBlame } from "../lib/ports/blame";
import type { FeaturedLink } from "../lib/scan/demo";
import type { Entry, ScanState } from "../lib/scan/state";
import type { WireFinding } from "../lib/wire";

export const FEATURED_DEFAULTS = {
  owner: "yangshun",
  repo: "tech-interview-handbook",
  file: "apps/website/experimental/topics.md",
  line: 89,
  url: "http://blog.gainlo.co/index.php/2015/10/22/8-things-you-need-to-know-before-system-design-interviews/",
  label: "A popular interview guide on GitHub",
} as const;

const OUT = fileURLToPath(new URL("../demo/featured.json", import.meta.url));

export interface FeaturedArgs {
  owner: string;
  repo: string;
  file: string;
  line: number;
  url: string;
  label: string;
}

/** Reads `--name value` options over the defaults; undefined when one is malformed. */
export function parseArgs(argv: readonly string[]): FeaturedArgs | undefined {
  const out: FeaturedArgs = { ...FEATURED_DEFAULTS };
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    const value = argv[i + 1];
    if (value === undefined) return undefined;
    if (name === "--repo") {
      const [owner, repo, ...rest] = value.split("/");
      if (!owner || !repo || rest.length > 0) return undefined;
      out.owner = owner;
      out.repo = repo;
    } else if (name === "--file") out.file = value;
    else if (name === "--line") {
      const n = Number(value);
      if (!Number.isSafeInteger(n) || n < 1) return undefined;
      out.line = n;
    } else if (name === "--url") out.url = value;
    else if (name === "--label") out.label = value;
    else return undefined;
  }
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(out.owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(out.repo)) return undefined;
  if (!/^https?:\/\//i.test(out.url) || out.label.trim() === "") return undefined;
  return out;
}

export interface HistoryCommit {
  oid: string;
  authoredDate: Date;
}

/**
 * The commit that gave a line its current text, from the file's history
 * (newest first): the oldest commit of the unbroken run, from the newest
 * back, whose copy of the file has the line. Undefined when no copy has it.
 */
export async function introducingCommit(
  history: readonly HistoryCommit[],
  lineText: string,
  contentAt: (oid: string) => Promise<string>,
): Promise<HistoryCommit | undefined> {
  let found: HistoryCommit | undefined;
  for (const c of history) {
    const lines = (await contentAt(c.oid)).split("\n").map((l) => l.replace(/\r$/, ""));
    if (!lines.includes(lineText)) break;
    found = c;
  }
  return found;
}

/** Blame for one line of one file, as the plan route's `PrefetchedBlame`. */
export function oneLineBlame(file: string, line: number, commit: HistoryCommit | undefined): PrefetchedBlame {
  return {
    failedFiles: new Set(commit === undefined ? [file] : []),
    async getLinkedAt(f, l) {
      return commit !== undefined && f === file && l === line ? new Date(commit.authoredDate.getTime()) : null;
    },
    commitFor(f, l) {
      return commit !== undefined && f === file && l === line ? commit.oid : undefined;
    },
  };
}

/** Page text kept per side in the saved file; the landing page shows about 60 words, and the drift was measured on the full text. */
export const FEATURED_TEXT_CHARS = 2000;

/** The first `max` characters of a text, cut at the last space before the limit. */
export function cutText(text: string, max = FEATURED_TEXT_CHARS): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const space = head.search(/\s\S*$/);
  return (space > 0 ? head.slice(0, space) : head).trimEnd();
}

type SeanceEvidenceLike = { archiveText: string; liveText: string; wordDiff: string };

function smaller<T extends SeanceEvidenceLike>(e: T): T {
  return { ...e, archiveText: cutText(e.archiveText), liveText: cutText(e.liveText), wordDiff: "" };
}

/** The saved file: this link's plan target (no tag), occurrences, commits, finding and recall, with page texts cut short. */
export function toFeatured(state: ScanState, key: string, label: string, savedAt: string, encode: (e: Entry) => WireFinding): FeaturedLink | undefined {
  const plan: PlanResponse | undefined = state.plan;
  const entry = state.entries.get(key);
  if (!plan || !entry) return undefined;
  const target = plan.targets.find((t) => t.key === key);
  if (!target) return undefined;
  const occurrences = plan.occurrences.filter((o) => `${o.canonicalUrl}#${o.fragment ?? ""}` === key);
  const commits: Record<string, string> = {};
  for (const o of occurrences) {
    const oid = plan.commits[`${o.file}:${o.line}`];
    if (oid !== undefined) commits[`${o.file}:${o.line}`] = oid;
  }
  // Tags are worthless without the key that signed them; it is dropped.
  const savedTarget: PlanTarget = { ...target, tag: "" };
  const finding = encode(entry);
  if (finding.evidence.seance) finding.evidence = { ...finding.evidence, seance: smaller(finding.evidence.seance) };
  const out: FeaturedLink = {
    kind: "featured-link",
    v: 1,
    savedAt,
    label,
    repo: { owner: plan.repo.owner, repo: plan.repo.repo, commitSha: plan.repo.commitSha },
    key,
    plan: { occurrences, commits, targets: [savedTarget] },
    finding,
    checkedAt: entry.checkedAt,
  };
  if (entry.previousVerdict !== undefined) out.previousVerdict = entry.previousVerdict;
  if (entry.recall.status === "done") {
    const r = entry.recall.response;
    out.recall = r.seance?.ran && r.seance.evidence ? { ...r, seance: { ...r.seance, evidence: smaller(r.seance.evidence) } } : r;
    if (r.then?.ran) out.recall = { ...out.recall, then: { ...r.then, archiveText: cutText(r.then.archiveText) } };
  }
  return out;
}

export interface SaveFeaturedDeps {
  writeFile: (path: string, text: string) => Promise<void>;
  log: (line: string) => void;
}

type Fetch = typeof globalThis.fetch;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Leaves out the Authorization header when there is no token, so GitHub answers as for anyone. */
function withoutEmptyAuth(inner: Fetch): Fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    if (headers.get("authorization")?.trim() === "Bearer") headers.delete("authorization");
    return inner(input, { ...init, headers });
  };
}

export async function main(env: Record<string, string | undefined>, argv: readonly string[], deps: SaveFeaturedDeps): Promise<number> {
  if (env.NECRO_LIVE !== "1") {
    deps.log("save-featured makes live network requests; set NECRO_LIVE=1 to run it.");
    return 1;
  }
  const args = parseArgs(argv);
  if (!args) {
    deps.log("Usage: save-featured.ts [--repo owner/repo] [--file path] [--line N] [--url https://...] [--label text]");
    return 1;
  }
  const token = env.GITHUB_TOKEN?.trim() ?? "";

  const [core, apiFetchMod, blameMod, githubPlan, portsMod, rawMod, rateLimit, serverConfig, plan, check, seance, apiClient, recallQueue, state, wire, saveDemo] =
    await Promise.all([
      import("@link-necromancer/core"),
      import("../lib/ports/api-fetch"),
      import("../lib/ports/blame"),
      import("../lib/ports/github-plan"),
      import("../lib/ports/index"),
      import("../lib/ports/raw"),
      import("../lib/rate-limit"),
      import("../lib/server-config"),
      import("../lib/server/plan"),
      import("../lib/server/check"),
      import("../lib/server/seance"),
      import("../lib/scan/api-client"),
      import("../lib/scan/recall-queue"),
      import("../lib/scan/state"),
      import("../lib/wire"),
      import("./save-demo"),
    ]);
  const { validateFeatured } = await import("../lib/scan/demo");

  // Without a token GitHub allows 60 REST requests an hour: keep a small reserve instead of 500.
  const apiFetch = apiFetchMod.createApiFetch(token === "" ? { reserve: 5, fetch: withoutEmptyAuth(globalThis.fetch) } : {});
  const raw = { http: core.createHttpClient(), dns: core.createDnsResolver(), scheduler: new core.Scheduler() };
  const github = githubPlan.createGitHubPlan({ fetch: apiFetch, token });
  const keep = new Set([args.file, plan.LOCK_PATH]);
  const signal = new AbortController().signal;

  const apiGet = async (url: string): Promise<unknown> => {
    const res = await apiFetch(url, { headers: { accept: "application/vnd.github+json", "user-agent": "link-necromancer-web", authorization: `Bearer ${token}` } });
    if (res.status !== 200) throw new Error(`GitHub answered ${res.status} for ${new URL(url).pathname}.`);
    return res.json();
  };
  const repoApi = (ref: { owner: string; repo: string }) => `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;

  /** Commits that touched `path`, newest first, from `sha` back. */
  const listHistory = async (ref: { owner: string; repo: string }, path: string, sha: string): Promise<HistoryCommit[]> => {
    const body = await apiGet(`${repoApi(ref)}/commits?sha=${sha}&path=${encodeURIComponent(path)}&per_page=100`);
    const history: HistoryCommit[] = [];
    const items: unknown[] = Array.isArray(body) ? body : [];
    for (const c of items) {
      const commit = isRecord(c) && isRecord(c.commit) ? c.commit : undefined;
      const author = commit && isRecord(commit.author) ? commit.author : undefined;
      const oid = isRecord(c) ? c.sha : undefined;
      const date = author?.date;
      if (typeof oid === "string" && typeof date === "string" && !Number.isNaN(Date.parse(date))) history.push({ oid, authoredDate: new Date(date) });
    }
    return history;
  };

  /** The path a file had before commit `oid` renamed it, and that commit's parent. */
  const renamedFrom = async (ref: { owner: string; repo: string }, oid: string, path: string): Promise<{ path: string; parent: string } | undefined> => {
    const body = await apiGet(`${repoApi(ref)}/commits/${oid}`);
    if (!isRecord(body) || !Array.isArray(body.files) || !Array.isArray(body.parents)) return undefined;
    const parent: unknown = isRecord(body.parents[0]) ? body.parents[0].sha : undefined;
    const files: unknown[] = body.files;
    const file = files.find((f): f is Record<string, unknown> => isRecord(f) && f.filename === path && f.status === "renamed");
    const previous = file?.previous_filename;
    return typeof previous === "string" && typeof parent === "string" ? { path: previous, parent } : undefined;
  };

  // Like git blame, the line is followed back through renames of the file (at most 5).
  const historyBlame = async (ref: { owner: string; repo: string; sha: string }, path: string): Promise<PrefetchedBlame> => {
    const text = (await rawMod.readRawFile(raw, ref, path, 1_048_576, signal)).toString("utf8");
    const lineText = (text.split("\n")[args.line - 1] ?? "").replace(/\r$/, "");
    let commit: HistoryCommit | undefined;
    let at = { path, sha: ref.sha };
    for (let hop = 0; hop < 5; hop++) {
      const history = await listHistory(ref, at.path, at.sha);
      const current = at.path;
      const found = await introducingCommit(history, lineText, async (oid) =>
        (await rawMod.readRawFile(raw, { ...ref, sha: oid }, current, 1_048_576, signal).catch(() => Buffer.alloc(0))).toString("utf8"),
      );
      if (found === undefined) break;
      commit = found;
      if (found !== history[history.length - 1] || history.length >= 100) break;
      const before = await renamedFrom(ref, found.oid, current);
      if (before === undefined) break;
      at = { path: before.path, sha: before.parent };
    }
    return oneLineBlame(path, args.line, commit);
  };

  // A fresh secret for this run only: the saved file keeps no token or tag.
  const config = { ok: true as const, githubToken: token, keys: serverConfig.deriveKeys(randomBytes(48).toString("base64")), demoRepo: "" };
  const limiter = () => rateLimit.createRateLimiter(100_000, 600_000);
  const planHandler = plan.createPlanHandler({
    config,
    limiter: limiter(),
    budget: apiFetch.budget,
    github: {
      ...github,
      // Without a token GraphQL has no allowance at all, which the budget check would read as spent.
      refreshRateLimit: token === "" ? async () => undefined : github.refreshRateLimit,
      // Only the featured file (and links.lock) is read and blamed.
      getTree: async (owner, repo, sha, s) => {
        const tree = await github.getTree(owner, repo, sha, s);
        return { ...tree, entries: tree.entries.filter((e) => keep.has(e.path)) };
      },
    },
    readFile: (ref, path, maxBytes, s) => rawMod.readRawFile(raw, ref, path, maxBytes, s),
    blame: (ref, paths, s) =>
      token === ""
        ? paths.includes(args.file)
          ? historyBlame(ref, args.file)
          : Promise.resolve(oneLineBlame(args.file, args.line, undefined))
        : blameMod.prefetchBlame({ fetch: apiFetch, token }, ref, paths, { signal: s }),
  });
  const makePorts = (scheduler: Parameters<typeof portsMod.createWebPorts>[0]["scheduler"]) =>
    portsMod.createWebPorts({ githubToken: token, apiFetch, scheduler, http: core.createHttpClient() });
  const api = apiClient.createApiClient(
    saveDemo.inProcessFetch({
      plan: planHandler,
      check: check.createCheckHandler({ config, limiter: limiter(), makePorts }),
      seance: seance.createSeanceHandler({ config, limiter: limiter(), makePorts }),
    }),
    saveDemo.BASE,
  );

  deps.log(`Planning ${args.owner}/${args.repo} ${args.file} (${token === "" ? "no GITHUB_TOKEN: dates from the commit history" : "GitHub GraphQL blame"}).`);
  let s = state.initialScanState();
  const dispatch = (e: Parameters<typeof state.scanReducer>[1]) => {
    s = state.scanReducer(s, e);
  };
  let planned: PlanResponse;
  try {
    planned = await api.plan(`https://github.com/${args.owner}/${args.repo}`, signal);
  } catch (err) {
    deps.log(`The plan failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  dispatch({ type: "plan-ready", plan: planned });
  const occurrence = planned.occurrences.find((o) => o.file === args.file && o.line === args.line && o.url === args.url);
  if (!occurrence) {
    deps.log(`${args.file} line ${args.line} has no link to ${args.url} at ${planned.repo.commitSha.slice(0, 7)}.`);
    return 1;
  }
  const key = wire.findingKey(occurrence.canonicalUrl, occurrence.fragment ?? undefined);
  const target = planned.targets.find((t) => t.key === key);
  if (!target) {
    deps.log(`The plan has no target for ${key}.`);
    return 1;
  }
  deps.log(`Linked ${target.linkedAt ?? "on an unknown date"}${planned.commits[`${args.file}:${args.line}`] ? ` (commit ${planned.commits[`${args.file}:${args.line}`].slice(0, 7)})` : ""}.`);

  for await (const e of api.check({ scanToken: planned.scanToken, targets: [{ key, url: target.url, linkedAt: target.linkedAt, tag: target.tag }] }, signal)) {
    if (e.type === "finding") dispatch({ type: "finding", key: e.key, finding: wire.decodeFinding(e.finding), checkedAt: e.checkedAt, provenance: { source: "live" } });
    else if (e.type === "fixes") dispatch({ type: "fixes", key: e.key, fixes: e.fixes });
    else if (e.type === "fix-timeout") dispatch({ type: "fix-timeout", key: e.key });
    else if (e.type === "unchecked") dispatch({ type: "unchecked", key: e.key, reason: e.reason });
  }
  const checked = s.entries.get(key);
  if (!checked) {
    deps.log("The check did not decide the link in time.");
    return 1;
  }
  deps.log(`Check: ${checked.finding.verdict}/${checked.finding.reasonCode}, HTTP ${checked.finding.evidence.httpStatus ?? "none"}.`);

  if (target.linkedAt !== undefined) {
    const want = recallQueue.recallMode(checked.finding);
    const response: RecallResponse = await api.recall(
      { url: target.url, date: target.linkedAt, key, scan: planned.scanToken, tag: target.tag, want },
      signal,
    );
    dispatch({ type: "recall-done", key, response, provenance: { source: "live" } });
    deps.log(`Recall (${want}): ${response.reason ?? "ok"}.`);
  }

  const saved = toFeatured(s, key, args.label, new Date().toISOString(), (e) => wire.encodeFinding({ ...e.finding, occurrences: [] }));
  if (!saved) {
    deps.log("Nothing to save.");
    return 1;
  }
  validateFeatured(JSON.parse(JSON.stringify(saved)));
  const text = `${JSON.stringify(saved, null, 2)}\n`;
  if (token !== "" && text.includes(token)) {
    deps.log("Refusing to write a file that contains the token.");
    return 1;
  }
  await deps.writeFile(OUT, text);
  const final = wire.decodeFinding(saved.finding);
  const verdict: Verdict = final.verdict;
  deps.log(`Wrote ${OUT}: ${verdict}/${final.reasonCode}${saved.previousVerdict ? ` (was ${saved.previousVerdict})` : ""}.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The shared resolver lets plain Node run the app's TypeScript; it must be registered before the app's modules load.
  const saveDemo: typeof import("./save-demo") = await import(new URL("./save-demo.ts", import.meta.url).href);
  saveDemo.registerTypeScriptResolution();
  void main(process.env, process.argv.slice(2), {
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
