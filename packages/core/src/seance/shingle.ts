/**
 * Word shingling and Jaccard similarity.
 *
 * Text is tokenised to lowercase words (Unicode letters and digits), grouped
 * into overlapping k-word shingles (default k = 5) and compared as sets:
 *
 *   J(A, B) = |A ∩ B| / |A ∪ B|
 *
 * J(empty, empty) is defined as 1, so two pages with no text are "identical".
 * A text with at least one word but fewer than k words produces a single
 * shingle made of all its words, so short texts can still be compared.
 */

/** Default shingle size in words. */
export const DEFAULT_SHINGLE_SIZE = 5;

const WORD_RE = /[\p{L}\p{N}\p{M}]+/gu;

/** Split text into lowercase words. Punctuation and whitespace are separators. */
export function tokenize(text: string): string[] {
  return text.toLowerCase().match(WORD_RE) ?? [];
}

/** Build the set of k-word shingles for `text`. */
export function shingles(text: string, k: number = DEFAULT_SHINGLE_SIZE): Set<string> {
  assertShingleSize(k);
  const words = tokenize(text);
  const out = new Set<string>();
  if (words.length === 0) return out;
  if (words.length < k) {
    out.add(words.join(" "));
    return out;
  }
  for (let i = 0; i + k <= words.length; i++) {
    out.add(words.slice(i, i + k).join(" "));
  }
  return out;
}

/**
 * Jaccard similarity of the k-word shingle sets of `a` and `b`.
 * Symmetric, always in [0, 1], and 1 for identical inputs (including empty).
 */
export function shingleJaccard(
  a: string,
  b: string,
  k: number = DEFAULT_SHINGLE_SIZE,
): number {
  const sa = shingles(a, k);
  const sb = shingles(b, k);
  if (sa.size === 0 && sb.size === 0) return 1;
  if (sa.size === 0 || sb.size === 0) return 0;

  const [small, large] = sa.size <= sb.size ? [sa, sb] : [sb, sa];
  let intersection = 0;
  for (const s of small) {
    if (large.has(s)) intersection++;
  }
  const union = sa.size + sb.size - intersection;
  return intersection / union;
}

function assertShingleSize(k: number): void {
  if (!Number.isInteger(k) || k < 1) {
    throw new RangeError(`Shingle size must be a positive integer, got ${k}`);
  }
}
