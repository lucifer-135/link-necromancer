/**
 * The Sanitizer: turns Untrusted_Text into inert GitHub Markdown.
 *
 * Every value becomes one inline code span. Code spans produce no links,
 * autolinks, images, HTML, mentions or issue references, so a scanned URL
 * (possibly a Vampire) is never clickable, and text such as the hidden marker
 * comment stays plain text.
 */

export const MAX_CELL = 200;
export const MAX_BODY = 65_000;

const REMOVED = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** Line breaks and tabs become spaces, control and bidi characters go, then truncation. */
function clean(value: string, max: number): string {
  const flat = value.replace(/[\r\n\t]/g, " ").replace(REMOVED, "");
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : flat;
}

/**
 * Wraps text in a backtick fence one longer than its longest backtick run.
 * CommonMark strips one space from each side when content both starts and
 * ends with a space, and a backtick next to the fence would merge with it, so
 * such content is padded with one space on each side. All-space content is
 * never stripped and is left alone. Empty content becomes a single space.
 */
function fence(content: string): string {
  if (content === "") return "` `";
  const longest = Math.max(0, ...[...content.matchAll(/`+/g)].map((m) => m[0].length));
  const ticks = "`".repeat(longest + 1);
  const allSpaces = /^ +$/.test(content);
  const pad =
    !allSpaces &&
    (content.startsWith("`") || content.endsWith("`") || (content.startsWith(" ") && content.endsWith(" ")));
  return pad ? `${ticks} ${content} ${ticks}` : `${ticks}${content}${ticks}`;
}

/** Inline code span; for bullet lists and prose. */
export function code(value: string, max: number = MAX_CELL): string {
  return fence(clean(value, max));
}

/**
 * code() for GFM table cells: `|` becomes `\|` so it cannot close the cell.
 *
 * GFM splits table rows before inline parsing and treats `\\` as an escaped
 * pair, so in `\\|` the pipe would still end the cell. An odd run of
 * backslashes right before a pipe therefore gains one backslash; the reader
 * sees one extra `\` in that rare case, and the table stays intact.
 */
export function cell(value: string, max: number = MAX_CELL): string {
  const safe = clean(value, max)
    .replace(/(\\+)(?=\|)/g, (run) => (run.length % 2 === 1 ? `${run}\\` : run))
    .replaceAll("|", "\\|");
  return fence(safe);
}

/** Confidence with two decimals, clamped to [0, 1]. */
export function confidence(n: number): string {
  const clamped = Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
  return clamped.toFixed(2);
}

/**
 * Joins `head`, `rows` and `tail` with line feeds. When the result would
 * exceed MAX_BODY, keeps as many leading rows as fit and adds one line
 * `…and N more — see <runUrl>`. Rows are never cut in the middle.
 */
export function fitBody(head: string, rows: readonly string[], tail: string, runUrl: string): string {
  const full = [head, ...rows, tail].join("\n");
  if (full.length <= MAX_BODY) return full;

  const note = (omitted: number): string => `…and ${omitted} more — see ${runUrl}`;
  // Fixed cost: head, the note (sized for the worst case), tail and their separators.
  const fixed = head.length + note(rows.length).length + tail.length + 2;
  let used = fixed;
  let kept = 0;
  while (kept < rows.length && used + rows[kept]!.length + 1 <= MAX_BODY) {
    used += rows[kept]!.length + 1;
    kept++;
  }
  const body = [head, ...rows.slice(0, kept), note(rows.length - kept), tail].join("\n");
  return body.length <= MAX_BODY ? body : truncateUtf16(body, MAX_BODY);
}

/** Cuts to at most `max` UTF-16 units without leaving half of a surrogate pair. */
function truncateUtf16(s: string, max: number): string {
  let end = max;
  const last = s.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return s.slice(0, end);
}
