/**
 * IDN / punycode helpers and BOM-aware byte-offset conversion.
 *
 * Browser-safe: the WHATWG URL parser converts a Unicode hostname to its
 * ACE (punycode) form, and UTF-8 lengths are counted with TextEncoder, so
 * no Node built-in is needed.
 */

const encoder = new TextEncoder();

/**
 * Convert a hostname to its ACE (punycode) form.
 *
 * - ASCII-only labels (including already-ACE `xn--` labels) pass through
 *   unchanged apart from lowercasing.
 * - Unicode labels (e.g. `münchen.de`) are converted to `xn--mnchen-3ya.de`.
 * - Returns the input unchanged when it is not a valid hostname.
 */
export function toACE(hostname: string): string {
  if (hostname === "") return hostname;
  // Only a bare hostname may go into the URL; anything else would be read
  // as userinfo, port, path or query.
  const delimiters = hostname.startsWith("[") ? /[/?#@\\]/ : /[/?#@\\:]/;
  if (delimiters.test(hostname)) return hostname;
  try {
    const ace = new URL(`http://${hostname}/`).hostname;
    return ace.length > 0 ? ace : hostname;
  } catch {
    return hostname;
  }
}

/**
 * Convert a UTF-16 character index (as produced by JavaScript string operations
 * and most parser source-location APIs) to the corresponding UTF-8 byte offset.
 *
 * BOM-aware: a U+FEFF BOM at position 0 is counted as 3 UTF-8 bytes (EF BB BF),
 * which is correct because the BOM is kept in the decoded string so that parser
 * character indices remain valid. A lone surrogate counts as the 3 bytes of
 * U+FFFD, which is what the encoder writes for it.
 */
export function charIndexToByteOffset(str: string, charIndex: number): number {
  return encoder.encode(str.slice(0, charIndex)).length;
}
