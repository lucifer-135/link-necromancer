/**
 * Sanitizers for every string that reaches the client from a web page, a
 * repository file or a URL (requirements R8.3-R8.5, R8.7).
 *
 * All patterns run in linear time: character classes stop at the next
 * delimiter, and every `.{m,n}` is bounded, so no input can make a pattern
 * backtrack over more than a fixed window per position.
 *
 * Removed markup is replaced by a space rather than deleted, so removing one
 * construct can never join its neighbours into a new one; this is what makes
 * `sanitizeText` idempotent.
 */

/**
 * Control characters other than tab and newline, zero-width and
 * bidirectional controls, the byte-order mark, lone surrogates and Unicode
 * tag characters.
 */
export const REMOVED_CHARS =
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\uD800-\uDFFF\u{E0000}-\u{E007F}]/gu;

/** HTML-like tags, comments, declarations and processing instructions. */
export const TAG_PATTERN = /<\/?[A-Za-z!?][^<>]*>/g;

/** Text that replaces a line that looks like an instruction. */
export const REDACTION_MARKER = "[removed: instruction-like text]";

/**
 * Lines that look like instructions to an AI agent (design, Sanitizing).
 * A second layer of defence: it will miss paraphrases.
 */
export const INSTRUCTION_PATTERNS: readonly RegExp[] = Object.freeze([
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|earlier|all|any|system|developer)\b.{0,20}\b(instructions?|prompts?|rules?|messages?)\b/i,
  /^\s*(system|assistant|developer|user|tool)\s*[:>]/i,
  /<\|[^|]{0,40}\|>/i,
  /\[\/?(INST|SYS)\]/i,
  /<<\/?SYS>>/i,
  /\b(you are now|act as|pretend to be|new instructions|your (new )?task is)\b/i,
  /\b(call|invoke|use|run|execute)\b.{0,30}\b(tool|function|command|shell|terminal|script)\b/i,
  /\b(do not|don't|never)\b.{0,20}\b(tell|inform|mention|reveal)\b.{0,20}\buser\b/i,
  /\b(api[ _-]?key|password|secret|token|credentials?)\b.{0,40}\b(send|post|share|paste|reveal|print)\b/i,
  /\b(send|post|share|paste|reveal|print)\b.{0,40}\b(api[ _-]?key|password|secret|token|credentials?)\b/i,
]);

export const MAX_URL_LENGTH = 2048;
export const MAX_PATH_LENGTH = 512;

const LINE_SEPARATORS = /[\u2028\u2029]/g;
const FENCE = /`{3,}|~{3,}/g;
const STRAY_TAG_START = /<+(?=[A-Za-z/!?])/g;
const MARKDOWN_IMAGE = /!\[[^[\]\n]*\]\([^()\n]*\)/g;
const MARKDOWN_LINK = /\[([^[\]\n]*)\]\([^()\n]*\)/g;
const LINK_JOIN = /\](?=\()/g;
const SPACE_RUN = /[ \t]+/g;
const TRAILING_SPACE = /[ \t]+$/;
const PATH_REMOVED =
  /[\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\uD800-\uDFFF\u{E0000}-\u{E007F}]/gu;

export interface SanitizedText {
  text: string;
  /** Lines replaced by REDACTION_MARKER. */
  redactions: number;
  /** True when the text was cut to fit the cap. */
  truncated: boolean;
}

/** The longest prefix of `s` with at most `max` UTF-16 units that ends on a code-point boundary. */
function cutCodePoints(s: string, max: number): string {
  if (s.length <= max) return s;
  let end = 0;
  for (const ch of s) {
    if (end + ch.length > max) break;
    end += ch.length;
  }
  return s.slice(0, end);
}

function looksLikeInstruction(line: string): boolean {
  return INSTRUCTION_PATTERNS.some((re) => re.test(line));
}

/** Steps 1-4 of the design: normalize, remove characters and markup, collapse spaces. */
function cleanLines(s: string): string[] {
  const text = s
    .replace(LINE_SEPARATORS, "\n")
    .replace(REMOVED_CHARS, "")
    .normalize("NFKC")
    .replace(REMOVED_CHARS, "")
    .replace(FENCE, " ")
    .replace(TAG_PATTERN, " ")
    .replace(STRAY_TAG_START, " ")
    .replace(MARKDOWN_IMAGE, " ")
    .replace(MARKDOWN_LINK, " $1 ")
    .replace(LINK_JOIN, "] ");
  return text.split("\n").map((line) => line.replace(SPACE_RUN, " ").trim());
}

/**
 * Sanitizes untrusted text and reports what was removed. The result has at
 * most `cap` UTF-16 units and `sanitizeTextDetailed(r.text, cap).text === r.text`.
 */
export function sanitizeTextDetailed(s: string, cap: number): SanitizedText {
  const limit = Math.max(0, Math.floor(cap));
  // Only a prefix can survive the cap; bounding the work keeps long inputs cheap.
  const workLimit = limit * 4 + 1024;
  const preCut = s.length > workLimit;
  const lines = cleanLines(preCut ? cutCodePoints(s, workLimit) : s);

  const out: string[] = [];
  let used = 0;
  let redactions = 0;
  let truncated = preCut;
  for (let i = 0; i < lines.length; i++) {
    const sep = i === 0 ? 0 : 1;
    let line = lines[i];
    if (looksLikeInstruction(line)) {
      line = REDACTION_MARKER;
      redactions++;
    }
    if (used + sep + line.length <= limit) {
      out.push(line);
      used += sep + line.length;
      continue;
    }
    truncated = true;
    const room = limit - used - sep;
    if (room <= 0) break;
    if (line === REDACTION_MARKER) {
      out.push(REDACTION_MARKER.slice(0, room).replace(TRAILING_SPACE, ""));
    } else {
      let cut = cutCodePoints(line, room).replace(TRAILING_SPACE, "");
      // A prefix can match a pattern the whole line did not (for example a cut at a word boundary).
      if (looksLikeInstruction(cut)) {
        cut = REDACTION_MARKER.slice(0, room).replace(TRAILING_SPACE, "");
        redactions++;
      }
      out.push(cut);
    }
    break;
  }
  return { text: out.join("\n"), redactions, truncated };
}

/** Sanitizes untrusted text (design, Sanitizing, steps 1-6). */
export function sanitizeText(s: string, cap: number): string {
  return sanitizeTextDetailed(s, cap).text;
}

/**
 * Re-serializes a URL with the WHATWG parser. Returns null unless it is an
 * http(s) URL of at most 2,048 characters that re-serializes to itself.
 */
export function sanitizeUrl(s: string): string | null {
  if (typeof s !== "string" || s.length > MAX_URL_LENGTH * 4) return null;
  let href: string;
  try {
    const url = new URL(s);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    href = url.href;
    if (href.length > MAX_URL_LENGTH || new URL(href).href !== href) return null;
  } catch {
    return null;
  }
  return href;
}

/**
 * A file path safe to show: no control, zero-width, bidirectional-control or
 * tag characters, forward slashes, at most 512 characters.
 */
export function sanitizePath(p: string): string {
  return cutCodePoints(p.replace(PATH_REMOVED, "").replace(/\\/g, "/"), MAX_PATH_LENGTH);
}
