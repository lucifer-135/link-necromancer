/**
 * Source 4: GitHub file moved to a new path.
 *
 * For `github.com/<owner>/<repo>/blob|tree/<ref>/<path>` links, lists the
 * default-branch tree and looks for an entry with the same file name at a
 * different path. Only a single best match is considered; ties mean the
 * move is ambiguous and nothing is proposed. Never auto-applied.
 */

import type { FixSourceFn } from "./types.js";
import { cachedLookup } from "./cache.js";
import { GITHUB_API_HOST, buildGitHubUrl, parseGitHubRepoUrl, repoKey, resolveRepo } from "./github-rename.js";
import { isAcceptableTarget, withFindingFragment } from "./url-utils.js";

export const GITHUB_MOVE_CONFIDENCE = 0.75;

/** Tree ref that GitHub resolves to the default branch. */
const DEFAULT_BRANCH_REF = "HEAD";

/** Number of trailing path segments two paths share. */
function sharedSuffix(a: string[], b: string[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

/** Number of path segments two paths share as a prefix. */
function sharedPrefix(a: string[], b: string[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

export const githubMove: FixSourceFn = async (ctx) => {
  const parsed = parseGitHubRepoUrl(ctx.finding.canonicalUrl);
  if (!parsed) return null;
  const [kind, ref, ...pathSegments] = parsed.rest;
  if ((kind !== "blob" && kind !== "tree") || !ref || pathSegments.length === 0) return null;

  let { owner, repo } = parsed;
  try {
    ({ owner, repo } = await resolveRepo(ctx, owner, repo));
  } catch {
    // Keep the original names; the tree call below decides whether they work.
  }

  const tree = await cachedLookup(ctx.cache.repoTrees, `${repoKey(owner, repo)}@${DEFAULT_BRANCH_REF}`, () =>
    ctx.scheduler.run(GITHUB_API_HOST, () => ctx.ports.github.repoTree(owner, repo, DEFAULT_BRANCH_REF)),
  );

  const decoded = pathSegments.map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  const fileName = decoded[decoded.length - 1];
  const originalPath = decoded.join("/");
  const wantedType = kind === "blob" ? "blob" : "tree";

  let best: { segments: string[]; score: number } | null = null;
  let tied = false;
  for (const entry of tree) {
    if (entry.type !== wantedType || entry.path === originalPath) continue;
    const segments = entry.path.split("/");
    if (segments[segments.length - 1] !== fileName) continue;
    // Prefer the most shared trailing directories, then shared leading ones.
    const score = sharedSuffix(segments, decoded) * 1000 + sharedPrefix(segments, decoded);
    if (!best || score > best.score) {
      best = { segments, score };
      tied = false;
    } else if (score === best.score) {
      tied = true;
    }
  }
  if (!best || tied) return null;

  const encoded = best.segments.map((s) => encodeURIComponent(s));
  for (const tryRef of ref === DEFAULT_BRANCH_REF ? [ref] : [ref, DEFAULT_BRANCH_REF]) {
    const target = buildGitHubUrl(owner, repo, [kind, tryRef, ...encoded], parsed.url.search);
    if (await isAcceptableTarget(ctx, target)) {
      return {
        url: withFindingFragment(target, ctx.finding),
        confidence: GITHUB_MOVE_CONFIDENCE,
        source: "github-move",
        autoApply: false,
      };
    }
  }
  return null;
};
