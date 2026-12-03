/**
 * Fragment anchor check (design Step 7, R6.3).
 *
 * Runs per occurrence against the page body that was already fetched for the
 * canonical URL. Each distinct fragment value gets its own result, so the
 * classifier can build one Finding per fragment.
 *
 * A fragment is "found" when the DOM has an element with:
 *   - `id` or `name` equal to the fragment (raw or percent-decoded);
 *   - `id` equal to `user-content-<fragment>` (GitHub-rendered Markdown);
 *   - `id` equal to the GitHub heading slug of the fragment, with or without
 *     the `user-content-` prefix (lowercase, non-alphanumerics replaced with
 *     hyphens, consecutive hyphens collapsed);
 *   - or a heading (h1-h6) whose text has the same slug.
 * On GitHub hosts the raw HTML is also searched for `user-content-<slug>`,
 * because file views ship rendered Markdown inside an embedded JSON payload.
 * The match must end there: the next character is a quote, an escaped quote,
 * whitespace, an angle bracket, an HTML entity or the end of the body, so
 * `#install` is not found by `user-content-installation`.
 *
 * Fragments that are not document anchors are "skipped", never "missing":
 *   - empty fragments and `#top` (HTML scrolls to the top for both);
 *   - text fragments (`#:~:text=...`); for `#id:~:text=...` only `id` is checked;
 *   - client-side routes (`#/path`, `#!path`);
 *   - state fragments made of key=value pairs (`#gid=0`, `#page=5`, `#t=30`);
 *   - line anchors: `#L10`, `#L10-L20`, `#L10C2-L12C5` (GitHub), `#L10-20`
 *     (GitLab), `#lines-10`, `#lines-10:20` (Bitbucket); code hosts
 *     highlight these with JavaScript, there is no element to find;
 *   - on GitHub hosts, comment, review, event and diff anchors
 *     (`#issuecomment-1`, `#discussion_r1`, `#diff-<hash>`, `#r123`, ...),
 *     whose targets are often loaded by JavaScript, and repository tab
 *     anchors (`#readme`, `#readme-ov-file`, `#MIT-1-ov-file`);
 * Pages whose anchors only exist after client-side rendering are not judged
 * either: pages with almost no server-rendered text, and single-page-app
 * shells (`isSpaShell`) without a single heading that carries an id.
 */

import type { VerdictCandidate } from "../types.js";
import { countWords, documentText, parsePage } from "../seance/readability.js";
import { isSpaShell } from "./soft-404.js";

/** Confidence assigned to `zombie/fragment-missing`. */
export const FRAGMENT_MISSING_CONFIDENCE = 0.95;
/** Pages with fewer visible words than this are treated as client-rendered. */
export const FRAGMENT_MIN_PAGE_WORDS = 10;

const USER_CONTENT = "user-content-";
const GITHUB_LINE_ANCHOR = /^L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?$/;
const GITLAB_LINE_ANCHOR = /^L\d+-\d+$/;
const BITBUCKET_LINE_ANCHOR = /^lines-\d+(?:[:,-]\d+)*$/;
const GITHUB_HOSTS = new Set(["github.com", "www.github.com", "gist.github.com"]);

/** Fragment prefixes of GitHub comment, review, event and diff anchors. */
export const GITHUB_DYNAMIC_PREFIXES: readonly string[] = [
  "issuecomment-",
  "issue-",
  "discussion_r",
  "discussioncomment-",
  "pullrequestreview-",
  "commitcomment-",
  "event-",
  "diff-",
  "ref-",
];

export type FragmentStatus = "found" | "missing" | "skipped";

export interface FragmentCheckResult {
  /** The fragment as written on the occurrence (without `#`). */
  fragment: string;
  status: FragmentStatus;
  /** `zombie/fragment-missing` when status is "missing". */
  candidate: VerdictCandidate | undefined;
}

/** Anchors found in one page; build once and reuse for every fragment. */
export interface AnchorIndex {
  ids: Set<string>;
  idsLower: Set<string>;
  names: Set<string>;
  headingSlugs: Set<string>;
  /** Lowercased raw HTML, for the GitHub embedded-payload search. */
  rawLower: string;
  /** Number of visible words on the page. */
  visibleWords: number;
  /** The page looks like a client-rendered single-page-app shell. */
  spaShell: boolean;
  /** Number of h1-h6 elements that carry an id. */
  headingIds: number;
  /** The page was too large to parse completely; later anchors are unknown. */
  truncated: boolean;
}

/**
 * GitHub heading slug: lowercase, non-alphanumerics replaced with hyphens,
 * consecutive hyphens collapsed, leading and trailing hyphens removed.
 */
export function githubSlug(text: string): string {
  return trimHyphens(untrimmedSlug(text));
}

function untrimmedSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]/gu, "-")
    .replace(/-+/g, "-");
}

/** Parse the page once and collect every anchor target. */
export function indexAnchors(html: string): AnchorIndex {
  const index: AnchorIndex = {
    ids: new Set(),
    idsLower: new Set(),
    names: new Set(),
    headingSlugs: new Set(),
    rawLower: html.toLowerCase(),
    visibleWords: 0,
    spaShell: false,
    headingIds: 0,
    truncated: false,
  };
  if (html.trim() === "") return index;
  index.spaShell = isSpaShell(html);

  try {
    const page = parsePage(html);
    const doc = page.doc;
    index.truncated = page.truncated;
    for (const el of Array.from(doc.querySelectorAll("[id]"))) {
      const id = el.getAttribute("id");
      if (id) {
        index.ids.add(id);
        index.idsLower.add(id.toLowerCase());
      }
    }
    for (const el of Array.from(doc.querySelectorAll("[name]"))) {
      const name = el.getAttribute("name");
      if (name) index.names.add(name);
    }
    for (const el of Array.from(doc.querySelectorAll("h1, h2, h3, h4, h5, h6"))) {
      if (el.getAttribute("id")) index.headingIds++;
      const slug = githubSlug(el.textContent ?? "");
      if (slug) index.headingSlugs.add(slug);
    }
    index.visibleWords = countWords(documentText(doc));
  } catch {
    // Unparseable page: leave the index empty; zero visible words means the
    // page is not judged.
  }
  return index;
}

/** Check one fragment against a page body (or a prebuilt index). */
export function checkFragment(
  fragment: string,
  page: string | AnchorIndex,
  pageUrl: string,
): FragmentCheckResult {
  const skipped: FragmentCheckResult = { fragment, status: "skipped", candidate: undefined };

  const target = elementPart(fragment);
  const github = isGitHubHost(pageUrl);
  if (target === undefined || isNonAnchorFragment(target, github)) return skipped;

  const index = typeof page === "string" ? indexAnchors(page) : page;
  if (anchorExists(target, index, github)) {
    return { fragment, status: "found", candidate: undefined };
  }
  if (index.visibleWords < FRAGMENT_MIN_PAGE_WORDS) return skipped;
  if (index.spaShell && index.headingIds === 0) return skipped;
  if (index.truncated) return skipped;

  return {
    fragment,
    status: "missing",
    candidate: {
      verdict: "zombie",
      reasonCode: "fragment-missing",
      confidence: FRAGMENT_MISSING_CONFIDENCE,
    },
  };
}

/**
 * Check every distinct fragment among the occurrences of one canonical URL.
 * `undefined` entries (occurrences without a fragment) are ignored. Results
 * keep first-seen order.
 */
export function checkFragments(
  fragments: Iterable<string | undefined>,
  html: string,
  pageUrl: string,
): FragmentCheckResult[] {
  const distinct: string[] = [];
  const seen = new Set<string>();
  for (const f of fragments) {
    if (f === undefined || seen.has(f)) continue;
    seen.add(f);
    distinct.push(f);
  }
  if (distinct.length === 0) return [];
  const index = indexAnchors(html);
  return distinct.map((f) => checkFragment(f, index, pageUrl));
}

/** The element-id part of a fragment, or undefined when there is none. */
function elementPart(fragment: string): string | undefined {
  const directive = fragment.indexOf(":~:");
  const target = directive >= 0 ? fragment.slice(0, directive) : fragment;
  return target === "" ? undefined : target;
}

function isNonAnchorFragment(target: string, github: boolean): boolean {
  if (target.toLowerCase() === "top") return true;
  if (target.startsWith("/") || target.startsWith("!")) return true;
  if (isLineAnchor(target)) return true;
  if (isStateFragment(target)) return true;
  if (github && isGitHubDynamicAnchor(target)) return true;
  return false;
}

function isLineAnchor(target: string): boolean {
  return (
    GITHUB_LINE_ANCHOR.test(target) ||
    GITLAB_LINE_ANCHOR.test(target) ||
    BITBUCKET_LINE_ANCHOR.test(target)
  );
}

/** `key=value` pairs separated by `&` (`#gid=0`, `#view=list&sort=desc`). */
function isStateFragment(target: string): boolean {
  if (!target.includes("=")) return false;
  return target.split("&").every((pair) => pair.indexOf("=") > 0);
}

function isGitHubDynamicAnchor(target: string): boolean {
  const lower = target.toLowerCase();
  if (GITHUB_DYNAMIC_PREFIXES.some((p) => lower.startsWith(p))) return true;
  // Repository tabs: `#readme` (npm's default homepage link) and
  // `#<name>-ov-file`; GitHub's script selects the tab, no element has the id.
  if (lower === "readme" || lower.endsWith("-ov-file")) return true;
  if (lower.length < 2 || lower.charCodeAt(0) !== 114 /* r */) return false;
  for (let i = 1; i < lower.length; i++) {
    const c = lower.charCodeAt(i);
    if (c < 48 || c > 57) return false;
  }
  return true;
}

function anchorExists(target: string, index: AnchorIndex, github: boolean): boolean {
  const forms = new Set([target]);
  const decoded = safeDecode(target);
  if (decoded !== undefined) forms.add(decoded);

  for (const form of forms) {
    if (index.ids.has(form) || index.names.has(form)) return true;

    const lower = form.toLowerCase();
    if (index.idsLower.has(USER_CONTENT + lower)) return true;

    const slugs = new Set([untrimmedSlug(form), githubSlug(form)]);
    for (const s of slugs) {
      if (s === "") continue;
      if (index.idsLower.has(s) || index.idsLower.has(USER_CONTENT + s)) return true;
      if (index.headingSlugs.has(s)) return true;
      if (github && rawHasId(index.rawLower, USER_CONTENT + s)) return true;
    }
    if (github && rawHasId(index.rawLower, USER_CONTENT + lower)) return true;
  }
  return false;
}

/** True when `id` occurs in `raw` and the id ends right after it. */
function rawHasId(raw: string, id: string): boolean {
  for (let at = raw.indexOf(id); at >= 0; at = raw.indexOf(id, at + 1)) {
    if (endsIdAt(raw, at + id.length)) return true;
  }
  return false;
}

/**
 * The id ends at `i`: end of input, a quote, whitespace, `<`, `>`, `&` (an
 * HTML entity such as `&quot;`) or a backslash-escaped quote (`\"`, `\'`,
 * `\u0022`, `\u0027`).
 */
function endsIdAt(raw: string, i: number): boolean {
  if (i >= raw.length) return true;
  const c = raw.charCodeAt(i);
  if (c === 34 || c === 39 || c === 60 || c === 62 || c === 38) return true;
  if (c === 32 || c === 9 || c === 10 || c === 12 || c === 13) return true;
  if (c === 92 /* \ */) {
    const next = raw.charCodeAt(i + 1);
    if (next === 34 || next === 39) return true;
    return raw.startsWith("u0022", i + 1) || raw.startsWith("u0027", i + 1);
  }
  return false;
}

function trimHyphens(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s.charCodeAt(start) === 45) start++;
  while (end > start && s.charCodeAt(end - 1) === 45) end--;
  return s.slice(start, end);
}

function safeDecode(s: string): string | undefined {
  try {
    return decodeURIComponent(s);
  } catch {
    return undefined;
  }
}

function isGitHubHost(pageUrl: string): boolean {
  try {
    return GITHUB_HOSTS.has(new URL(pageUrl).hostname.toLowerCase());
  } catch {
    return false;
  }
}
