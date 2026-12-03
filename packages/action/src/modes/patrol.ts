/**
 * `patrol` mode (R13): scan everything on the default branch, apply the
 * fixes that pass core's guards, and open or update one Resurrection_PR.
 *
 * Config, baseline and lock come from the working tree, which is the
 * default branch. `fail-on` does not apply; the exit code is 0 unless a
 * tool error occurs.
 */

import {
  applyFixes,
  createLockReference,
  createResurrectCache,
  formatReport,
  planFileEdits,
  resurrect,
  type AppliedFix,
  type Finding,
  type FixCandidate,
  type FixConfig,
  type PatchIo,
} from "@link-necromancer/core";
import { MAX_FILE_BYTES, RepoError, applyBaseline, readContained, resolveCommit, selectFiles } from "@link-necromancer/core/node";
import { PermissionError } from "../github/api.js";
import { BRANCH, publishResurrection } from "../github/resurrection.js";
import { renderResurrectionBody, renderReviewList, resurrectionTitle } from "../render/resurrection-body.js";
import type { ActionContext } from "../runner/context.js";
import { ActionInputError } from "../runner/context.js";
import { readHeadLock } from "./lock.js";
import type { ModeDeps, ModeResult } from "./pr.js";
import {
  buildPorts,
  fileModes,
  loadBaseline,
  loadTrustedConfig,
  revParse,
  runScan,
  schedulerFor,
  writeWorkspaceFile,
} from "./shared.js";

const ACTIONABLE = new Set(["vampire", "ghost", "zombie", "wanderer"]);

const PR_PERMISSION_HELP =
  'The token needs contents: write and pull-requests: write, and the repository setting "Allow GitHub Actions to create and approve pull requests" must be on (Settings → Actions → General).';

/** Patch I/O inside the workspace that also keeps the bytes it read and wrote. */
function capturingIo(workspace: string): PatchIo & { originals: Map<string, Buffer>; written: Map<string, Buffer> } {
  const originals = new Map<string, Buffer>();
  const written = new Map<string, Buffer>();
  return {
    originals,
    written,
    async readFile(file) {
      const r = await readContained(workspace, file, { maxBytes: MAX_FILE_BYTES });
      if (r.status !== "ok") throw new RepoError(`${file} cannot be patched (${r.reason})`, "INVALID_PATH");
      originals.set(file, r.content);
      return r.content;
    },
    async writeFile(file, data) {
      await writeWorkspaceFile(workspace, file, data);
      written.set(file, data);
    },
  };
}

/** The candidate an occurrence edit wrote, recognised from the edit bytes. */
function candidateFor(fixes: readonly FixCandidate[], text: string): FixCandidate | undefined {
  let best: FixCandidate | undefined;
  for (const c of fixes) {
    if (c.source === "unlink" || c.url === "" || !text.includes(c.url)) continue;
    if (!best || c.url.length > best.url.length) best = c;
  }
  return best ?? fixes.find((c) => c.source === "unlink");
}

/**
 * The fixes written, one per occurrence. Uses `PatchSummary.applied` when
 * core provides it; otherwise rebuilds the list from the patcher's own plan
 * for each patched file (`planFileEdits`, same selection and guards).
 */
function appliedFixes(
  fromCore: AppliedFix[] | undefined,
  patchedFiles: readonly string[],
  originals: ReadonlyMap<string, Buffer>,
  findings: Finding[],
  fix: FixConfig,
): AppliedFix[] {
  if (fromCore !== undefined) return fromCore;
  const out: AppliedFix[] = [];
  for (const file of patchedFiles) {
    const content = originals.get(file);
    if (!content) continue;
    const byOccurrence = new Map<object, { finding: Finding; occ: Finding["occurrences"][number]; text: string }>();
    for (const e of planFileEdits(content, file, findings, fix)) {
      const entry = byOccurrence.get(e.occurrence) ?? { finding: e.finding, occ: e.occurrence, text: "" };
      entry.text += e.bytes.toString("utf8");
      byOccurrence.set(e.occurrence, entry);
    }
    for (const { finding, occ, text } of byOccurrence.values()) {
      const c = candidateFor(finding.fixes, text);
      if (!c) continue;
      out.push({
        file: occ.file,
        line: occ.line,
        oldUrl: occ.rawUrl,
        newUrl: c.source === "unlink" ? "" : c.url,
        source: c.source,
        confidence: c.confidence,
        verdict: finding.verdict,
        reasonCode: finding.reasonCode,
      });
    }
  }
  return out;
}

function withPermissionHelp(err: unknown): unknown {
  if (err instanceof PermissionError) {
    return new PermissionError(`${err.message}. ${PR_PERMISSION_HELP}`, err.status, err.permission);
  }
  return err;
}

export async function runPatrolMode(ctx: ActionContext, deps: ModeDeps): Promise<ModeResult> {
  const { runner, git, api } = deps;
  const defaultBranch = await api.getDefaultBranch();
  if (ctx.ref !== `refs/heads/${defaultBranch}`) {
    throw new ActionInputError("mode patrol runs only on the default branch (GITHUB_REF must be refs/heads/<default branch>)");
  }

  const { config, warnings } = await loadTrustedConfig(git, "worktree", ctx.workspace, ctx.configPath);
  for (const w of warnings) runner.warning(w);
  const baseline = await loadBaseline(git, "worktree", ctx.workspace);
  const lock = await readHeadLock(ctx.workspace, deps.now());

  const files = await selectFiles(ctx.workspace, [], { include: config.include, exclude: config.exclude }, git, {
    onSkip: (file, reason) => runner.warning(`Skipped ${file}: ${reason}`),
  });
  const built = deps.ports ? { ports: deps.ports, scheduler: schedulerFor(config) } : buildPorts(ctx, git, config);
  const result = await runScan(ctx, files, config, built.ports, {
    ...(lock ? { lockReference: createLockReference(lock.lock) } : {}),
    scheduler: built.scheduler,
  });
  const { visible } = applyBaseline(result.findings, baseline);

  // All searches run at once; the shared scheduler keeps the global, per-host and Wayback limits.
  const cache = createResurrectCache();
  const findings: Finding[] = await Promise.all(
    visible.map(async (f) => {
      if (!ACTIONABLE.has(f.verdict) || f.fixes.length > 0) return f;
      const fixes = await resurrect(f, built.ports, config, { cache, scheduler: built.scheduler });
      return { ...f, fixes };
    }),
  );

  const io = capturingIo(ctx.workspace);
  const summary = await applyFixes(findings, config.fix, false, io);
  const applied = appliedFixes(summary.applied, summary.patchedFiles, io.originals, findings, config.fix);
  await writeWorkspaceFile(ctx.workspace, ctx.sarifFile, formatReport(findings, "sarif", config));

  // resolveConfig fills this; 0.9 is the core default (verdict-rules.md).
  const minConfidence = config.fix.minConfidence ?? 0.9;
  const body = renderResurrectionBody(applied, findings, { runUrl: ctx.runUrl, minConfidence });
  const review = renderReviewList(findings, applied, minConfidence);
  const count = findings.filter((f) => f.verdict !== "alive").length;
  let resurrectionPr = "";

  if (summary.patchedFiles.length > 0) {
    const modes = await fileModes(git, summary.patchedFiles);
    const head = await resolveCommit(git, "HEAD");
    const headTree = await revParse(git, "HEAD^{tree}");
    const patched = summary.patchedFiles.map((path) => {
      const content = io.written.get(path);
      if (!content) throw new RepoError(`${path} was reported as patched but not written`, "GIT_FAILED");
      return { path, content, mode: modes.get(path) ?? ("100644" as const) };
    });
    const title = resurrectionTitle(applied.length);
    const published = await publishResurrection(api, {
      headSha: head,
      headTree,
      defaultBranch,
      files: patched,
      title,
      body,
    }).catch((err: unknown) => {
      throw withPermissionHelp(err);
    });
    if (published.status === "branch-not-ours") {
      runner.warning(
        `The branch ${BRANCH} has commits without the Link Necromancer trailer, so someone else is using it; it was left unchanged.`,
      );
      runner.appendSummary(body);
    } else {
      resurrectionPr = published.url;
      runner.info(`Resurrection pull request: ${published.url}`);
      runner.appendSummary(`Resurrection pull request: ${published.url}\n\n${review.join("\n")}`);
    }
  } else {
    try {
      const open = await api.findOpenPull(BRANCH, defaultBranch);
      if (open) {
        await api.updatePull(open.number, undefined, body);
        resurrectionPr = open.url;
      }
    } catch (err) {
      throw withPermissionHelp(err);
    }
    runner.appendSummary(review.length > 0 ? review.join("\n") : "Link Necromancer patrol: nothing to fix and nothing to review.");
  }

  return { exitCode: 0, findings: count, failed: false, resurrectionPr };
}
