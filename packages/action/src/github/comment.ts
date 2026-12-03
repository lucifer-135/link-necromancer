/**
 * Keeps exactly one Summary_Comment per pull request (R10.5).
 *
 * A comment is ours only when it starts with the hidden marker and its
 * author is Identity, so a marker pasted by someone else is never edited.
 */

import { SUMMARY_MARKER } from "../render/pr-comment.js";
import type { GitHubApi } from "./api.js";

export type UpsertResult = "created" | "updated" | "unchanged" | "skipped";

/**
 * `body` null means all clear: an existing comment is updated to
 * `allClearBody`, and no comment is created.
 */
export async function upsertSummaryComment(
  api: GitHubApi,
  issue: number,
  body: string | null,
  allClearBody: string,
): Promise<UpsertResult> {
  const identity = await api.identity();
  let existing: { id: number; body: string } | undefined;
  for await (const c of api.listIssueComments(issue)) {
    if (c.author === identity && c.body.startsWith(SUMMARY_MARKER)) {
      existing = c;
      break;
    }
  }

  if (existing === undefined) {
    if (body === null) return "skipped";
    await api.createIssueComment(issue, body);
    return "created";
  }
  const next = body ?? allClearBody;
  if (existing.body === next) return "unchanged";
  await api.updateIssueComment(existing.id, next);
  return "updated";
}
