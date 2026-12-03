/**
 * `uses:` lines in GitHub Actions workflow files (unbreakable-links R7.4).
 * Line by line and lexical; no YAML parser. Each line is scanned with plain
 * index loops so the cost is linear in the input length.
 */

import { isOwnerName } from "./github-owner.js";
import type { CodeRunMatch } from "./types.js";

const REPO_RE = /^[A-Za-z0-9_.-]{1,100}$/;

function isSpace(c: number): boolean {
  // space, tab, CR, vertical tab, form feed
  return c === 32 || c === 9 || c === 13 || c === 11 || c === 12;
}

/** End of the value: stop at a quote, whitespace or `#`, like `[^'"\s#]+`. */
function valueEnd(text: string, from: number, lineEnd: number): number {
  let i = from;
  while (i < lineEnd) {
    const c = text.charCodeAt(i);
    if (c === 39 || c === 34 || c === 35 || isSpace(c)) break;
    i++;
  }
  return i;
}

/**
 * Parse `owner/repo[/path]@ref` into the repository URL, or undefined when the
 * value is local, a Docker image, has no ref, or names no valid owner.
 */
export function repoUrlOfUses(value: string): string | undefined {
  if (value.startsWith("./") || value.startsWith("docker://")) return undefined;
  const at = value.indexOf("@");
  if (at <= 0 || at === value.length - 1) return undefined;
  const parts = value.slice(0, at).split("/");
  const [owner, repo] = parts;
  if (owner === undefined || repo === undefined) return undefined;
  if (!isOwnerName(owner)) return undefined;
  if (!REPO_RE.test(repo) || repo === "." || repo === "..") return undefined;
  return `https://github.com/${owner}/${repo}`;
}

/** Find every `uses: owner/repo[/path]@ref` in a workflow file. */
export function findWorkflowUses(text: string): CodeRunMatch[] {
  const matches: CodeRunMatch[] = [];
  let lineStart = 0;
  while (lineStart <= text.length) {
    let lineEnd = text.indexOf("\n", lineStart);
    if (lineEnd === -1) lineEnd = text.length;
    const m = matchLine(text, lineStart, lineEnd);
    if (m !== undefined) matches.push(m);
    lineStart = lineEnd + 1;
  }
  return matches;
}

function matchLine(text: string, start: number, end: number): CodeRunMatch | undefined {
  let i = start;
  while (i < end && isSpace(text.charCodeAt(i))) i++;
  if (text.charCodeAt(i) === 45 /* - */) {
    i++;
    while (i < end && isSpace(text.charCodeAt(i))) i++;
  }
  if (!text.startsWith("uses:", i)) return undefined;
  i += 5;
  while (i < end && isSpace(text.charCodeAt(i))) i++;
  const q = text.charCodeAt(i);
  if (q === 39 || q === 34) i++;
  const vEnd = valueEnd(text, i, end);
  if (vEnd === i || vEnd - i > 2048) return undefined;
  const rawUrl = text.slice(i, vEnd);
  const url = repoUrlOfUses(rawUrl);
  if (url === undefined) return undefined;
  return { url, rawUrl, start: i, end: vEnd, execution: "workflow-uses" };
}
