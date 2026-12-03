/**
 * One fixed sentence per reason code (requirement R2.4).
 *
 * Templates are filled only with numbers, HTTP statuses, ISO dates and the
 * fixed label of a hijack category, never with text from a page, a URL or a
 * file. A value that is not valid (NaN, out of range, an invalid date, an
 * unknown category) is left out and the sentence without it is used.
 */
import { NO_HISTORY_SENTENCE, type ReasonCode } from "@link-necromancer/core/pure";
import type { HijackCategory } from "./types.js";

export type { HijackCategory };

export interface SummaryInput {
  httpStatus?: number;
  rdapRegistrationDate?: Date;
  drift?: number;
  hops?: number;
  /** Set with page-hijacked: the spam category core found. */
  hijackCategory?: HijackCategory;
}

/** What each hijack category is called in a summary (as in core's report sentence). */
export const HIJACK_LABELS: Readonly<Record<HijackCategory, string>> = Object.freeze({
  gambling: "gambling content",
  adult: "adult content",
  pharmacy: "pharmacy spam",
  "payday-loans": "payday loan ads",
});

export function isHijackCategory(s: unknown): s is HijackCategory {
  return typeof s === "string" && Object.prototype.hasOwnProperty.call(HIJACK_LABELS, s);
}

const UNKNOWN_NOT_DEAD = "This is treated as unknown, not dead.";

function status(n: number | undefined): string | undefined {
  return n !== undefined && Number.isInteger(n) && n >= 100 && n <= 599 ? String(n) : undefined;
}

function isoDay(d: Date | undefined): string | undefined {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return undefined;
  const iso = d.toISOString();
  return /^\d{4}-\d{2}-\d{2}T/.test(iso) ? iso.slice(0, 10) : undefined;
}

function ratio(n: number | undefined): string | undefined {
  return n !== undefined && Number.isFinite(n) && n >= 0 && n <= 1 ? n.toFixed(2) : undefined;
}

function count(n: number | undefined): string | undefined {
  return n !== undefined && Number.isInteger(n) && n >= 0 && n <= 1000 ? String(n) : undefined;
}

export const SUMMARIES: Readonly<Record<ReasonCode, (e: SummaryInput) => string>> = Object.freeze({
  "domain-available": () => "The domain is not registered and anyone can buy it.",
  "domain-reregistered": (e: SummaryInput) => {
    const day = isoDay(e.rdapRegistrationDate);
    return day !== undefined
      ? `The domain was registered again on ${day}, after the link was added.`
      : "The domain was registered again after the link was added.";
  },
  parked: () => "The domain shows a parking page or uses parking name servers.",
  "hostile-redirect": () =>
    "The link redirects to an unrelated domain that looks parked or like a domain marketplace.",
  "page-hijacked": (e: SummaryInput) =>
    isHijackCategory(e.hijackCategory)
      ? `The page now shows ${HIJACK_LABELS[e.hijackCategory]} that the archived copy did not have, so someone else has taken it over.`
      : "The page now shows gambling, adult, pharmacy or payday-loan spam that the archived copy did not have, so someone else has taken it over.",
  "namespace-available": () =>
    "The GitHub owner name in this URL no longer exists and may be open to registration. GitHub blocks reuse of some names; this was not verified.",
  "http-404": () => "The server answered 404 Not Found.",
  "http-410": () => "The server answered 410 Gone.",
  "dns-nxdomain": () => "The domain name does not exist in DNS.",
  "connection-refused": () => "The server refused the connection.",
  "soft-404": () => "The page answers 200 but its text matches the site's error page.",
  "redirect-to-root": () => "The deep link now redirects to the site's home page.",
  "content-drift": (e: SummaryInput) => {
    const d = ratio(e.drift);
    return d !== undefined
      ? `The page text has changed since the link was added (drift ${d}, where 1.00 means completely different).`
      : "The page text has changed since the link was added.";
  },
  "fragment-missing": () =>
    "The page loads, but the anchor named by the fragment no longer exists on it.",
  "permanent-redirect": (e: SummaryInput) => {
    const n = count(e.hops);
    return n !== undefined
      ? `The link moved permanently to another page on the same site (redirect hops: ${n}).`
      : "The link moved permanently to another page on the same site.";
  },
  "https-upgrade": () => "The link redirects from http to https on the same site.",
  ok: () => "The link works.",
  "http-403": () =>
    `The server answered 403 Forbidden, which is often a bot wall. ${UNKNOWN_NOT_DEAD}`,
  "http-429": () => `The server answered 429 Too Many Requests. ${UNKNOWN_NOT_DEAD}`,
  "http-999": () =>
    `The server answered 999, which some sites use as a bot wall. ${UNKNOWN_NOT_DEAD}`,
  "http-5xx": (e: SummaryInput) => {
    const s = status(e.httpStatus);
    return s !== undefined
      ? `The server answered ${s}. ${UNKNOWN_NOT_DEAD}`
      : `The server answered with a server error. ${UNKNOWN_NOT_DEAD}`;
  },
  timeout: () => `The server did not answer in time. ${UNKNOWN_NOT_DEAD}`,
  "tls-error": () => `The secure connection failed with a TLS error. ${UNKNOWN_NOT_DEAD}`,
  skipped: () =>
    "The link was not checked: reserved name, private address, ignored by config, or DNS error.",
});

export function summarize(code: ReasonCode, input: SummaryInput): string {
  return SUMMARIES[code](input);
}

/**
 * The summary for a finding. When the Wayback Machine answered that it never
 * captured the page, the sentence `No record that this page ever existed.`
 * is appended (unbreakable-links R10.2, R10.5). A page without a capture may
 * still have been real, so no summary calls a link invented or fake.
 */
export function summarizeFinding(
  code: ReasonCode,
  input: SummaryInput,
  archiveHistory?: "captured" | "never-captured",
): string {
  const base = summarize(code, input);
  return archiveHistory === "never-captured" ? `${base} ${NO_HISTORY_SENTENCE}` : base;
}
