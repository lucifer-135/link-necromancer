/**
 * Publishes the Resurrection_PR through the Git Data API (R13.3–R13.5).
 *
 * The branch is touched only when every commit on it ahead of the default
 * branch carries our trailer, so a person's own work on the branch is never
 * overwritten. The new commit's parent is HEAD and its tree is HEAD's tree
 * with only the patched files replaced, keeping their file modes.
 */

import type { GitHubApi } from "./api.js";

export const BRANCH = "necromancer/resurrection";
export const TRAILER = "Link-Necromancer: patrol";

export interface ResurrectionFile {
  path: string;
  content: Buffer;
  mode: "100644" | "100755";
}

export type PublishResult = { status: "published"; url: string } | { status: "branch-not-ours" };

function hasTrailer(message: string): boolean {
  return message.split(/\r?\n/).some((line) => line.trim() === TRAILER);
}

export async function publishResurrection(
  api: GitHubApi,
  a: {
    headSha: string;
    headTree: string;
    defaultBranch: string;
    files: readonly ResurrectionFile[];
    title: string;
    body: string;
  },
): Promise<PublishResult> {
  const existing = await api.getBranchSha(BRANCH);
  if (existing !== null) {
    const ahead = await api.commitsAhead(a.defaultBranch, BRANCH);
    if (!ahead.every((c) => hasTrailer(c.message))) return { status: "branch-not-ours" };
  }

  const entries = [];
  for (const f of a.files) entries.push({ path: f.path, mode: f.mode, sha: await api.createBlob(f.content) });
  const tree = await api.createTree(a.headTree, entries);
  const commit = await api.createCommit(`${a.title}\n\n${TRAILER}\n`, tree, [a.headSha]);
  await api.setBranch(BRANCH, commit, existing !== null);

  const open = await api.findOpenPull(BRANCH, a.defaultBranch);
  if (open) {
    await api.updatePull(open.number, a.title, a.body);
    return { status: "published", url: open.url };
  }
  return { status: "published", url: await api.createPull(BRANCH, a.defaultBranch, a.title, a.body) };
}
