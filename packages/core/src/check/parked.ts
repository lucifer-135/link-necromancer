/**
 * Parked-domain check (design Step 7, R7.7).
 *
 * Two independent signals; either one gives `vampire/parked` (confidence 0.9):
 *
 *   1. Nameservers: `dns.resolveNs(eTLD+1)` returns a host under a known
 *      parking provider (Sedo, Bodis, ParkingCrew, Above, Afternic, Dan, ...).
 *   2. Page signature: the buffered body is a parking page. A for-sale or
 *      parked phrase alone is not enough, because articles quote those
 *      phrases. The phrase must sit in the title or a top heading of a short
 *      page, or in the body of a very thin page; or the page must load a
 *      script, frame, icon or stylesheet from a parking provider, or the
 *      Google AdSense for domains script. Scripts, frames and the title
 *      are read from the parsed document, and the phrase checks see at most
 *      PARKING_TEXT_CAP characters, so a 2 MB body is checked in linear time.
 *
 * The check is also used on cross-domain redirect destinations (Step 6) to
 * decide `vampire/hostile-redirect`. It never throws: an NS lookup failure
 * counts as "no NS match" and the body check still runs.
 */

import { registrableDomainOf } from "../domain.js";
import type { DnsResolver } from "../ports/dns.js";
import type { Evidence, VerdictCandidate } from "../types.js";
import {
  collapseWhitespace,
  countWords,
  documentText,
  documentTitle,
  parseDocument,
} from "../seance/readability.js";
import type { SchedulerLike } from "./ssrf.js";

/** Confidence assigned to `vampire/parked`. */
export const PARKED_CONFIDENCE = 0.9;

/**
 * Registrable domains whose nameservers indicate a parked domain.
 * Only parking-only nameserver operators belong here; a general registrar's
 * nameservers would mark live sites as parked.
 */
export const PARKING_NAMESERVER_SUFFIXES: readonly string[] = [
  "sedoparking.com",
  "bodis.com",
  "parkingcrew.net",
  "above.com",
  "afternic.com",
  "dan.com",
];

/** Hosts that serve parking-page landers (scripts, frames, icons and stylesheets). */
export const PARKING_ASSET_HOSTS: readonly string[] = [
  "parkingcrew.net",
  "sedoparking.com",
  "bodis.com",
  "above.com",
  "afternic.com",
  "dan.com",
];

/**
 * Google AdSense for domains (`caf.js`), which only parked domains load.
 * Normal AdSense comes from pagead2.googlesyndication.com and is not matched.
 */
const ADSENSE_FOR_DOMAINS_HOST = "www.google.com";
const ADSENSE_FOR_DOMAINS_PATH = "/adsense/domains/";

/** Phrases that parking and for-sale landers use. Matched on lowercase text. */
const PARKING_PHRASES: readonly RegExp[] = [
  /\b(?:this|the) domain(?: name)?(?: [a-z0-9.-]+)? (?:is|may be|might be) for sale\b/,
  /\bbuy this domain\b/,
  /\bthis domain (?:is|has been) parked\b/,
  /\bthis (?:web )?page is parked\b/,
  /\bparked free,? courtesy of\b/,
  /\bthis domain (?:name )?is available for (?:purchase|sale)\b/,
  /\bmake an offer on this domain\b/,
  // German: "this website / domain is for sale".
  /\bdiese (?:website|webseite|domain) (?:steht|ist) zum verkauf\b/,
];

/** ` is for sale` / ` may be for sale`, preceded by a host name. */
const HOST_FOR_SALE = / (?:is|may be) for sale\b/g;
const HOST_NAME = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/**
 * Characters of title, heading and body text given to the phrase checks.
 * A lander is short, so its phrases sit near the start; the cap keeps the
 * checks cheap on 2 MB bodies.
 */
export const PARKING_TEXT_CAP = 4_000;

/** Visible-text size limits for a page to count as a parking lander. */
const MAX_WORDS_PHRASE_IN_HEADING = 400;
const MAX_WORDS_PHRASE_IN_BODY = 150;

export interface ParkedInput {
  /** URL of the page (its eTLD+1 is used for the NS lookup). */
  url: string;
  /** Buffered page body. */
  body: string;
}

export interface ParkedResult {
  candidate: VerdictCandidate | undefined;
  evidence: Required<Pick<Evidence, "parkingNs" | "pageSignatureMatch">>;
}

/** True when `ns` is a nameserver host under a known parking provider. */
export function isParkingNameserver(ns: string): boolean {
  const host = ns.trim().toLowerCase().replace(/\.+$/, "");
  if (host === "") return false;
  return PARKING_NAMESERVER_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

/** True when the HTML body looks like a parking or for-sale lander. */
export function hasParkingSignature(html: string): boolean {
  if (html.trim() === "") return false;
  let doc: Document;
  try {
    doc = parseDocument(html);
  } catch {
    return false;
  }
  return documentHasParkingSignature(doc);
}

/** `hasParkingSignature` for an already parsed document. */
export function documentHasParkingSignature(doc: Document): boolean {
  try {
    if (loadsParkingAsset(doc)) return true;

    const visibleFull = documentText(doc);
    const words = countWords(visibleFull);
    if (words > MAX_WORDS_PHRASE_IN_HEADING) return false;

    const parts = [documentTitle(doc)];
    let length = parts[0]!.length;
    for (const h of Array.from(doc.querySelectorAll("h1, h2"))) {
      if (length > PARKING_TEXT_CAP) break;
      const text = h.textContent ?? "";
      parts.push(text);
      length += text.length + 1;
    }
    const headings = phraseText(parts.join(" "));
    if (matchesPhrase(headings)) return true;
    return words <= MAX_WORDS_PHRASE_IN_BODY && matchesPhrase(phraseText(visibleFull));
  } catch {
    return false;
  }
}

/** Run both parked signals for one page. Never throws. */
export async function checkParked(
  input: ParkedInput,
  dns: Pick<DnsResolver, "resolveNs">,
  scheduler?: SchedulerLike,
): Promise<ParkedResult> {
  const etld1 = registrableDomain(input.url);

  let parkingNs = false;
  if (etld1) {
    try {
      const lookup = (): Promise<string[]> => dns.resolveNs(etld1);
      const ns = scheduler ? await scheduler.run(etld1, lookup) : await lookup();
      parkingNs = ns.some(isParkingNameserver);
    } catch {
      parkingNs = false;
    }
  }

  const pageSignatureMatch = hasParkingSignature(input.body);
  const evidence = { parkingNs, pageSignatureMatch };
  if (!parkingNs && !pageSignatureMatch) return { candidate: undefined, evidence };
  return {
    candidate: { verdict: "vampire", reasonCode: "parked", confidence: PARKED_CONFIDENCE },
    evidence,
  };
}

function phraseText(text: string): string {
  return collapseWhitespace(text.slice(0, PARKING_TEXT_CAP * 2)).toLowerCase().slice(0, PARKING_TEXT_CAP);
}

function matchesPhrase(text: string): boolean {
  if (text === "") return false;
  return PARKING_PHRASES.some((re) => re.test(text)) || hostIsForSale(text);
}

/** `acme.com is for sale`: the word before the phrase is a whole host name. */
function hostIsForSale(text: string): boolean {
  HOST_FOR_SALE.lastIndex = 0;
  for (let m = HOST_FOR_SALE.exec(text); m; m = HOST_FOR_SALE.exec(text)) {
    let start = m.index;
    while (start > 0 && isHostChar(text.charCodeAt(start - 1))) start--;
    while (start < m.index && (text.charCodeAt(start) === 46 || text.charCodeAt(start) === 45)) start++;
    if (HOST_NAME.test(text.slice(start, m.index))) return true;
  }
  return false;
}

function isHostChar(c: number): boolean {
  return (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45 || c === 46;
}

/**
 * A script, iframe or frame loaded from a parking provider's host, a script
 * from Google AdSense for domains, or an icon or stylesheet link from a
 * parking provider's host.
 */
function loadsParkingAsset(doc: Document): boolean {
  for (const el of Array.from(doc.querySelectorAll("script[src], iframe[src], frame[src]"))) {
    const url = assetUrl(el.getAttribute("src") ?? "");
    if (url === undefined) continue;
    if (isParkingHost(url.hostname)) return true;
    if (
      el.tagName.toLowerCase() === "script" &&
      url.hostname === ADSENSE_FOR_DOMAINS_HOST &&
      url.pathname.toLowerCase().startsWith(ADSENSE_FOR_DOMAINS_PATH)
    ) {
      return true;
    }
  }
  for (const el of Array.from(doc.querySelectorAll("link[href][rel]"))) {
    const rel = (el.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
    if (!rel.includes("icon") && !rel.includes("stylesheet")) continue;
    const url = assetUrl(el.getAttribute("href") ?? "");
    if (url && isParkingHost(url.hostname)) return true;
  }
  return false;
}

function isParkingHost(host: string): boolean {
  return PARKING_ASSET_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** An absolute or protocol-relative URL, host lowercased; undefined for relative ones. */
function assetUrl(src: string): URL | undefined {
  const s = src.trim();
  const absolute = /^https?:\/\//i.test(s) ? s : s.startsWith("//") ? `https:${s}` : undefined;
  if (absolute === undefined) return undefined;
  try {
    return new URL(absolute);
  } catch {
    return undefined;
  }
}

/** ICANN eTLD+1 of the URL's host (the name NS records hang off); undefined for IPs. */
function registrableDomain(url: string): string | undefined {
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return undefined;
  }
  return registrableDomainOf(hostname, { privateSuffixes: false });
}
