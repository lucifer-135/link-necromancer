/**
 * `pr` mode (R10, R11; unbreakable-links R5).
 *
 * Trusted data (config, baseline, links.lock) comes from Base_Commit, so a
 * pull request cannot weaken its own check. Only Candidate_Files that the
 * diff touches are scanned, and only their changed lines. A fork pull
 * request gets no API write; its summary goes to the step summary.
 */

import { createLockReference, formatReport, shouldFail, sortFindings, type Finding, type Ports } from "@link-necromancer/core";
import {
  RepoError,
  applyBaseline,
  changedLines,
  resolveCommit,
  selectFiles,
  type Git,
} from "@link-necromancer/core/node";
import { PermissionError, type GitHubApi } from "../github/api.js";
import { upsertSummaryComment } from "../github/comment.js";
import { bestFix, renderAllClear, renderPrComment } from "../render/pr-comment.js";
import type { Runner } from "../runner/commands.js";
import type { ActionContext } from "../runner/context.js";
import { ActionInputError } from "../runner/context.js";
import { FIX_SEARCH_TIME_LIMIT_MS, MAX_FIX_SEARCHES, searchFixes } from "./fix-search.js";
import { changedEntries, checkHeadLock, describeLockProblem, readBaseLock, readHeadLock } from "./lock.js";
import {
  buildPorts,
  filesInFilter,
  loadBaseline,
  loadTrustedConfig,
  runScan,
  schedulerFor,
  writeWorkspaceFile,
} from "./shared.js";

export interface ModeDeps {
  runner: Runner;
  api: GitHubApi;
  git: Git;
  now: () => Date;
  /** Injected in tests; default: core Node ports with the Action token. */
  ports?: Ports;
  /** Total time limit for the `pr` fix search; default 90 s. Tests set a short one. */
  fixSearchTimeLimitMs?: number;
}

export interface ModeResult {
  exitCode: 0 | 1;
  /** Visible findings other than `alive`. */
  findings: number;
  failed: boolean;
  resurrectionPr: string;
}

export const MAX_ANNOTATIONS_PER_LEVEL = 10;

const FETCH_DEPTH_HINT =
  "The commits needed to compare this pull request are not in the clone. Set `fetch-depth: 2` (or 0) on actions/checkout.";

function missingCommit(): RepoError {
  return new RepoError(FETCH_DEPTH_HINT, "MISSING_COMMIT");
}

/**
 * Base_Commit: `HEAD^1` when HEAD is a two-parent merge (the default
 * pull_request checkout), otherwise `git merge-base <base.sha> HEAD`.
 */
export async function pickBase(git: Git, head: string, baseSha: string): Promise<string> {
  const parents = await git.run(["rev-list", "--parents", "-n", "1", "--end-of-options", head]);
  if (parents.code !== 0) throw missingCommit();
  const shas = parents.stdout.toString("utf8").trim().split(/\s+/);
  if (shas.length === 3) {
    try {
      return await resolveCommit(git, shas[1]!);
    } catch (err) {
      if (err instanceof RepoError && err.code === "MISSING_COMMIT") throw missingCommit();
      throw err;
    }
  }
  try {
    await resolveCommit(git, baseSha);
  } catch (err) {
    if (err instanceof RepoError && (err.code === "MISSING_COMMIT" || err.code === "BAD_REF")) throw missingCommit();
    throw err;
  }
  const mb = await git.run(["merge-base", "--end-of-options", baseSha, head]);
  if (mb.code !== 0) throw missingCommit();
  return mb.stdout.toString("utf8").trim();
}

function displayUrl(f: Finding, url: string): string {
  return f.runsCode && f.runsCode.length > 0 ? `${url} (runs code: ${f.runsCode.join(", ")})` : url;
}

/** The best fix candidate, for an annotation; empty when there is none. */
function fixNote(f: Finding): string {
  const fix = bestFix(f.fixes);
  if (!fix) return "";
  const target = fix.source === "unlink" ? "remove the link, keep the text" : fix.url;
  return `. Suggested fix: ${target} (${fix.source}, confidence ${fix.confidence.toFixed(2)})`;
}

/**
 * `::error` for vampire and `::warning` for ghost and zombie occurrences,
 * at most 10 per level. Returns how many were left out per level.
 */
export function emitAnnotations(findings: readonly Finding[], runner: Runner): { error: number; warning: number } {
  const omitted = { error: 0, warning: 0 };
  const emitted = { error: 0, warning: 0 };
  for (const f of sortFindings(findings)) {
    const level = f.verdict === "vampire" ? "error" : f.verdict === "ghost" || f.verdict === "zombie" ? "warning" : null;
    if (level === null) continue;
    const occs = [...f.occurrences].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
    for (const o of occs) {
      if (emitted[level] >= MAX_ANNOTATIONS_PER_LEVEL) {
        omitted[level]++;
        continue;
      }
      emitted[level]++;
      const msg = `${f.verdict}/${f.reasonCode} (confidence ${f.confidence.toFixed(2)}): ${displayUrl(f, o.url)}${fixNote(f)}`;
      runner[level](msg, { file: o.file, line: o.line, title: `Link Necromancer: ${f.verdict}` });
    }
  }
  return omitted;
}

export async function runPrMode(ctx: ActionContext, deps: ModeDeps): Promise<ModeResult> {
  const { runner, git } = deps;
  const pr = ctx.pullRequest;
  if (pr === undefined) throw new ActionInputError("mode pr needs a pull_request event payload");

  const head = await resolveCommit(git, "HEAD");
  const base = await pickBase(git, head, pr.baseSha);
  runner.info(`Comparing ${head.slice(0, 12)} with base commit ${base.slice(0, 12)}`);

  const { config, warnings } = await loadTrustedConfig(git, base, ctx.workspace, ctx.configPath);
  for (const w of warnings) runner.warning(w);
  const baseline = await loadBaseline(git, base, ctx.workspace);
  const baseLock = await readBaseLock(git, base, deps.now());
  const headLock = baseLock !== null || ctx.lockCheck === true ? await readHeadLock(ctx.workspace, deps.now()) : null;

  const filter = await changedLines(git, base, head);
  const changed = filesInFilter(filter);
  const candidates = await selectFiles(ctx.workspace, [], { include: config.include, exclude: config.exclude }, git, {
    onSkip: (file, reason) => {
      if (changed.has(file)) runner.warning(`Skipped ${file}: ${reason}`);
    },
  });
  const files = candidates.filter((f) => changed.has(f));

  const built = deps.ports ? { ports: deps.ports, scheduler: schedulerFor(config) } : buildPorts(ctx, git, config);
  const result =
    files.length > 0
      ? await runScan(ctx, files, config, built.ports, {
          lineFilter: filter,
          ...(baseLock !== null ? { lockReference: createLockReference(baseLock) } : {}),
          scheduler: built.scheduler,
        })
      : { findings: [], skippedSeanceCount: 0, durationMs: 0 };
  const baselined = applyBaseline(result.findings, baseline);
  const { hiddenOccurrences } = baselined;

  // Fixes are searched before the SARIF, the annotations and the comment are written.
  const search = await searchFixes(baselined.visible, built.ports, config, {
    scheduler: built.scheduler,
    ...(deps.fixSearchTimeLimitMs !== undefined ? { timeLimitMs: deps.fixSearchTimeLimitMs } : {}),
  });
  const visible = search.findings;
  if (search.notSearched > 0) {
    const why = search.stoppedByTimeLimit
      ? `the search stopped at its ${Math.round((deps.fixSearchTimeLimitMs ?? FIX_SEARCH_TIME_LIMIT_MS) / 1000)} s limit`
      : search.failed > 0
        ? `${search.failed} search(es) failed`
        : `at most ${MAX_FIX_SEARCHES} findings are searched`;
    runner.info(`Fix search: ${search.notSearched} finding(s) not searched (${why}).`);
  }

  await writeWorkspaceFile(ctx.workspace, ctx.sarifFile, formatReport(visible, "sarif", config));
  const omittedAnnotations = emitAnnotations(visible, runner);

  const lockChanges = baseLock !== null ? changedEntries(baseLock, headLock?.lock ?? null) : [];
  const body = renderPrComment(visible, {
    hiddenOccurrences,
    omittedAnnotations,
    runUrl: ctx.runUrl,
    lockChanges,
    searched: search.searched,
  });
  const allClear = renderAllClear(ctx.runUrl);
  if (pr.isFork) {
    if (body !== null) runner.appendSummary(body);
    runner.warning(
      "This pull request comes from a fork, so the token is read-only (no pull-requests: write); the summary is in the job summary instead of a comment.",
    );
  } else {
    try {
      const outcome = await upsertSummaryComment(deps.api, pr.number, body, allClear);
      runner.info(`Summary comment: ${outcome}`);
    } catch (err) {
      if (!(err instanceof PermissionError)) throw err;
      if (body !== null) runner.appendSummary(body);
      runner.warning(
        `Could not write the summary comment: the token needs ${err.permission} (GitHub returned ${err.status}). The summary is in the job summary instead.`,
      );
    }
  }

  let lockFailed = false;
  if (ctx.lockCheck === true) {
    const problems = await checkHeadLock(ctx.workspace, candidates, config, built.ports.blame, headLock);
    if (problems.length > 0) {
      lockFailed = true;
      runner.error(`links.lock check failed with ${problems.length} problem(s)`);
      runner.untrusted(problems.map(describeLockProblem));
    }
  }

  const failed = shouldFail(visible, { ...config, failOn: ctx.failOn ?? config.failOn }) || lockFailed;
  return {
    exitCode: failed ? 1 : 0,
    findings: visible.filter((f) => f.verdict !== "alive").length,
    failed,
    resurrectionPr: "",
  };
}
