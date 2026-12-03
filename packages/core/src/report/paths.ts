/**
 * Path and URI helpers shared by the report formatters.
 */

/**
 * POSIX-relative form of a scan path: forward slashes, no leading `./`,
 * no repeated separators. Reports always use this form so output and
 * baseline hashes are identical on every OS.
 */
export function toPosixPath(path: string): string {
  const p = path.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  let start = 0;
  while (p.startsWith("./", start)) start += 2;
  return p.slice(start);
}

/**
 * Relative URI reference for a scan path, as SARIF `artifactLocation.uri`
 * requires: the POSIX path with each segment percent-encoded (spaces,
 * non-ASCII characters, `#`, `?`, `%`, `:` and the like). Unpaired UTF-16
 * surrogates, which have no UTF-8 form, become U+FFFD.
 */
export function toRelativeUri(path: string): string {
  return toPosixPath(path)
    .split("/")
    .map((segment) => encodeURIComponent(toWellFormed(segment)))
    .join("/");
}

/** Display form of a finding's URL: canonical URL plus its fragment, if any. */
export function findingUrl(canonicalUrl: string, fragment: string | undefined): string {
  return fragment === undefined ? canonicalUrl : `${canonicalUrl}#${fragment}`;
}

function toWellFormed(s: string): string {
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");
}
