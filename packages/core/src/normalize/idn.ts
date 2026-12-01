/**
 * IDN / punycode helpers and BOM-aware byte-offset conversion.
 *
 * Node's `url.domainToASCII` converts a Unicode hostname to its ACE (punycode)
 * form using the platform's ICU data — no extra dependency needed.
 */

import { domainToASCII } from "node:url";

/**
 * Convert a hostname to its ACE (punycode) form.
 *
 * - ASCII-only labels (including already-ACE `xn--` labels) pass through
 *   unchanged (domainToASCII is a no-op for them).
 * - Unicode labels (e.g. `münchen.de`) are converted to `xn--mnchen-3ya.de`.
 * - Returns the input unchanged if `domainToASCII` returns an empty string
 *   (which it does for invalid input).
 */
export function toACE(hostname: string): string {
  const ace = domainToASCII(hostname);
  // domainToASCII returns "" for invalid input; fall back to original.
  return ace.length > 0 ? ace : hostname;
}

/**
 * Convert a UTF-16 character index (as produced by JavaScript string operations
 * and most parser source-location APIs) to the corresponding UTF-8 byte offset.
 *
 * BOM-aware: a U+FEFF BOM at position 0 is counted as 3 UTF-8 bytes (EF BB BF),
 * which is correct because the BOM is kept in the decoded string so that parser
 * character indices remain valid.
 *
 * Usage:
 *   const decoded = fileBuffer.toString('utf8');
 *   const byteOffset = charIndexToByteOffset(decoded, charIndex);
 */
export function charIndexToByteOffset(str: string, charIndex: number): number {
  // `Buffer.byteLength` counts the UTF-8 encoding length of a JS string.
  // Slicing to `charIndex` gives us exactly the prefix whose byte length we need.
  return Buffer.byteLength(str.slice(0, charIndex), "utf8");
}
