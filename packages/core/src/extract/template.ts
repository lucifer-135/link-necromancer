/**
 * Template text inside an address (core-engine R2.10). An address built from
 * a shell, CI or template variable is not a link anybody can follow, so the
 * extractor drops it. A dollar sign or a bracket can be legal in a real
 * address, so only clear template forms count:
 *
 * - `${...}`, `$(...)`, `{{...}}` anywhere (also cut short by whitespace);
 * - `{name}` and `<name>` anywhere;
 * - `$NAME` in the path at the start of a segment or after `v`, `-`, `_`
 *   or `.` (a query such as `?$format=zip` or `?price=$5`, a `$` inside a
 *   word, and OData segments such as `/$metadata` are real addresses);
 * - a whole path segment in square brackets, `/[component-name]`;
 * - the same forms percent-encoded (`%24%7BNAME%7D`, `%7B%7Bname%7D%7D`);
 * - a sed expression, `old|https://new|g`: a second address after a `|`.
 */

/** Percent-escapes of the characters the template forms use. */
const ENCODED_TEMPLATE_CHAR = /%(24|28|29|3C|3E|5B|5D|7B|7D)/gi;

const ANYWHERE = /\$\{|\$\(|\{\{|\}\}|\{[A-Za-z_][\w.-]*\}|<[A-Za-z_][\w.-]*>/;
/**
 * `$NAME` at the start of a path segment, after a `v` version prefix, or
 * after `-`, `_` or `.`: `/$GITHUB_REPOSITORY`, `/v$VERSION`, `-$ARCH.tar.gz`.
 */
const SHELL_NAME = /(?:\/v?|[-_.])\$([A-Za-z_][A-Za-z0-9_]*)/g;
/** OData system path segments, which are real addresses: `/Service.svc/$metadata`. */
const ODATA_SEGMENTS: ReadonlySet<string> = new Set([
  "all", "batch", "count", "crossjoin", "each", "entity", "metadata", "query", "ref", "value",
]);
const SED_EXPRESSION = /\|https?:\/\//i;

/** Element names that can directly follow a URL in HTML text: `https://a.dev/<br>`. */
const HTML_INLINE_TAGS = new Set([
  "a", "b", "br", "code", "div", "em", "hr", "i", "img", "kbd", "li", "p", "s", "small", "span", "strong",
  "sub", "sup", "u", "wbr",
]);

function decodeTemplateChars(s: string): string {
  return s.replace(ENCODED_TEMPLATE_CHAR, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** True when a path segment is wholly in square brackets (the last one may be cut short). */
function hasBracketSegment(path: string): boolean {
  const segments = path.split("/");
  return segments.some(
    (seg, i) => /^\[[^[\]]+\]$/.test(seg) || (i === segments.length - 1 && /^\[[^[\]]+$/.test(seg)),
  );
}

/** True when the path has a shell `$NAME` that is not an OData system segment. */
function hasShellName(hostAndPath: string): boolean {
  for (const m of hostAndPath.matchAll(SHELL_NAME)) {
    const name = m[1] ?? "";
    const wholeSegment = m[0].startsWith("/") && !m[0].startsWith("/v");
    const after = hostAndPath.charAt((m.index ?? 0) + m[0].length);
    const segmentEnds = after === "" || after === "/" || after === "(";
    if (wholeSegment && segmentEnds && ODATA_SEGMENTS.has(name)) continue;
    return true;
  }
  return false;
}

/** True when `url` contains template text and is not a followable address. */
export function hasTemplateText(url: string): boolean {
  if (SED_EXPRESSION.test(url)) return true;
  const decoded = decodeTemplateChars(url);
  if (ANYWHERE.test(decoded)) return true;
  // Host and path only: everything before the query or fragment.
  const rest = decoded.replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, "");
  const hostAndPath = rest.split(/[?#]/, 1)[0] ?? "";
  if (hasShellName(hostAndPath)) return true;
  const slash = hostAndPath.indexOf("/");
  return slash !== -1 && hasBracketSegment(hostAndPath.slice(slash));
}

/**
 * True when the text right after a URL is a `<name>` placeholder, which the
 * bare-URL pattern stops before: `https://api.acme.dev/<version>/users`.
 * Common inline HTML tags such as `<br>` do not count.
 */
export function followedByPlaceholder(textAfter: string): boolean {
  const m = /^<([A-Za-z_][\w.-]*)>/.exec(textAfter);
  return m !== null && !HTML_INLINE_TAGS.has((m[1] ?? "").toLowerCase());
}
