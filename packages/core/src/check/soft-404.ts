/**
 * Soft-404 check (design Step 7, R6.1).
 *
 * A page that answers 200 is a soft-404 when a request for a random path on
 * the same scheme and host also answers 200 with the same main text: the
 * server returns one generic page for anything, so the linked page is most
 * likely that generic page too.
 *
 * Procedure:
 *   1. Build a probe URL: `<scheme>//<host[:port]>/<20 random alphanumerics>`.
 *   2. Fetch it through `guardedFetch` (SSRF guard on every hop, Scheduler).
 *   3. If the probe's final status is 200, extract the main text of the page
 *      and of the probe and compute the 5-word shingle Jaccard similarity.
 *   4. Similarity >= 0.9 gives a `zombie/soft-404` candidate (confidence 0.85),
 *      subject to the false-alarm guards below.
 *
 * False-alarm guards (a live page must never be reported dead):
 *   - Site root pages (`/`) are not probed: a home page is not a soft-404 of
 *     itself, and many sites send unknown paths to the home page.
 *   - When the probe was redirected onto the linked page itself and the link
 *     was not redirected, the probe says nothing about the page.
 *   - Short pages (fewer than MIN_WORDS words of main text on either side),
 *     JavaScript-rendered pages whose served body is nearly empty, and
 *     single-page-app shells are never flagged on similarity alone. They are
 *     flagged only when the page text itself reads as a not-found page.
 *   - Sign-in walls (a password field, a sign-in title or a sign-in URL),
 *     cookie consent pages and bot challenges (for example a Cloudflare
 *     interstitial) give no verdict: a site that answers every path with one
 *     of them says nothing about the linked page. See `detectWall`. Challenge
 *     wording in the title or a heading counts only on a page with fewer than
 *     CHALLENGE_TEXT_MAX_WORDS words of body text; challenge elements,
 *     scripts and inline markers count on any page. A password field and
 *     sign-in or consent wording count only on such a short page that does
 *     not read as a not-found page outside its forms and is not spam.
 *   - Any probe failure (network error, SSRF rejection, too many redirects)
 *     or non-200 probe status yields no candidate. The check never throws.
 *
 * The page title, scripts and form fields are read from the parsed document,
 * never with a regex over the raw body, so a hostile 2 MB body is handled in
 * linear time.
 */

import { randomInt } from "node:crypto";
import type { HttpClient, HttpRequestOptions } from "../ports/http.js";
import type { Ports } from "../ports/index.js";
import type { Evidence, VerdictCandidate } from "../types.js";
import {
  collapseWhitespace,
  countWords,
  documentText,
  documentTitle,
  extractMainText,
  nodeText,
  pageMainText,
  parseDocument,
  parsePage,
  type ParsedPage,
} from "../seance/readability.js";
import { spamMatch } from "../seance/hijack.js";
import { shingleJaccard, tokenize } from "../seance/shingle.js";
import { guardedFetch, type SchedulerLike } from "./ssrf.js";
import { BROWSER_ACCEPT } from "./browser-accept.js";

/** Main-text Jaccard similarity at or above which a page counts as a soft-404. */
export const SOFT_404_SIMILARITY_THRESHOLD = 0.9;
/** Confidence assigned to `zombie/soft-404`. */
export const SOFT_404_CONFIDENCE = 0.85;
/** Pages with less main text than this are not judged on similarity alone. */
export const SOFT_404_MIN_WORDS = 25;
/** Length of the random probe path segment. */
export const PROBE_SEGMENT_LENGTH = 20;

const DEFAULT_TIMEOUT_MS = 10_000;
const ALPHANUMERIC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Wording that marks a page as an error / not-found page. */
const NOT_FOUND_WORDING =
  /\b(?:404|page not found|not found|could not be found|cannot be found|can't be found|couldn't find|could not find|can ?not find|can't find|does not exist|doesn't exist|no longer exists|no longer available|page is missing|nothing (?:was )?found here)\b/i;

/**
 * Markers of a client-rendered single-page app: a mount-point element or a
 * framework attribute. The served HTML of such pages is the same shell for
 * every route, so similarity to a probe is expected and not evidence.
 */
const SPA_MARKERS = [
  /\bid\s*=\s*["']?(?:root|app|__next|__nuxt|___gatsby|svelte|q-app|react-root|main-app)["'\s>]/i,
  /<app-root[\s>]/i,
  /\bng-version\s*=/i,
  /\bdata-reactroot\b/i,
  /\bdata-v-app\b/i,
  /\bdata-server-rendered\b/i,
];

export interface Soft404Input {
  /** Final URL of the page that answered 200 (after any redirects). */
  url: string;
  /** Buffered body of that page. */
  body: string;
  /** True when the linked URL was redirected to `url`. */
  redirected?: boolean;
}

export interface Soft404Options {
  /** Request headers for the probe (e.g. User-Agent). */
  headers?: Record<string, string>;
  /** Per-request timeout. Default 10 000 ms. */
  timeoutMs?: number;
  /** Caller abort signal, combined with the timeout. */
  signal?: AbortSignal;
  /** Override the random segment generator (tests). */
  randomSegment?: () => string;
}

export interface Soft404Result {
  candidate: VerdictCandidate | undefined;
  evidence: Pick<Evidence, "softProbeStatus" | "softProbeSimilarity">;
}

/** A cryptographically random 20-character alphanumeric segment. */
export function randomProbeSegment(): string {
  let out = "";
  for (let i = 0; i < PROBE_SEGMENT_LENGTH; i++) {
    out += ALPHANUMERIC[randomInt(ALPHANUMERIC.length)];
  }
  return out;
}

/** `<scheme>//<host[:port]>/<segment>` for the page URL. */
export function probeUrlFor(pageUrl: string, segment: string): string {
  const u = new URL(pageUrl);
  return `${u.protocol}//${u.host}/${segment}`;
}

/** Run the soft-404 probe for one 200 HTML page. Never throws. */
export async function checkSoft404(
  input: Soft404Input,
  ports: Pick<Ports, "http" | "dns">,
  scheduler: SchedulerLike,
  options: Soft404Options = {},
): Promise<Soft404Result> {
  const none: Soft404Result = { candidate: undefined, evidence: {} };

  let page: URL;
  try {
    page = new URL(input.url);
  } catch {
    return none;
  }
  if (isSiteRoot(page)) return none;

  // Parse the page once: the wall check and the title read the document
  // before Readability (which mutates it) extracts the main text.
  let parsed: ParsedPage | undefined;
  try {
    parsed = parsePage(input.body);
  } catch {
    parsed = undefined;
  }
  if (detectWall(parsed?.doc, input.url) !== undefined) return none;

  const probeUrl = probeUrlFor(input.url, (options.randomSegment ?? randomProbeSegment)());

  // Record the last URL actually requested so we know where the probe landed.
  let lastFetchedUrl = probeUrl;
  const recordingHttp: HttpClient = {
    fetch(url, opts) {
      lastFetchedUrl = url;
      return ports.http.fetch(url, opts);
    },
  };

  let status: number;
  let probeBody: string;
  let probeRedirected: boolean;
  try {
    const requestOptions: Omit<HttpRequestOptions, "approvedIps"> = {
      method: "GET",
      redirect: "manual",
      signal: timeoutSignal(options),
      headers: { Accept: BROWSER_ACCEPT, ...options.headers },
    };
    const { response, redirectChain } = await guardedFetch(
      probeUrl,
      requestOptions,
      { http: recordingHttp, dns: ports.dns },
      scheduler,
    );
    status = response.status;
    probeRedirected = redirectChain.length > 0;
    probeBody = status === 200 ? await response.bodyText() : "";
  } catch {
    return none;
  }

  const evidence: Soft404Result["evidence"] = { softProbeStatus: status };
  if (status !== 200) return { candidate: undefined, evidence };

  // The probe was sent to the linked page itself: no information about it.
  if (probeRedirected && !input.redirected && sameResource(lastFetchedUrl, input.url)) {
    return { candidate: undefined, evidence };
  }
  // Unknown paths are sent to a sign-in, consent or challenge URL.
  if (probeRedirected && wallUrlKind(lastFetchedUrl) !== undefined) {
    return { candidate: undefined, evidence };
  }

  const title = parsed ? documentTitle(parsed.doc) : "";
  const pageText = parsed ? pageMainText(parsed) : "";
  const probeText = extractMainText(probeBody);
  const similarity = shingleJaccard(pageText, probeText);
  evidence.softProbeSimilarity = similarity;

  if (similarity < SOFT_404_SIMILARITY_THRESHOLD) {
    return { candidate: undefined, evidence };
  }

  const notFound = saysNotFound(`${title.slice(0, TITLE_CAP)} ${pageText}`);
  const enoughText =
    tokenize(pageText).length >= SOFT_404_MIN_WORDS &&
    tokenize(probeText).length >= SOFT_404_MIN_WORDS;
  const spaShell = isSpaShell(input.body);

  if (!notFound && (!enoughText || spaShell)) {
    return { candidate: undefined, evidence };
  }

  return {
    candidate: { verdict: "zombie", reasonCode: "soft-404", confidence: SOFT_404_CONFIDENCE },
    evidence,
  };
}

/** True when the HTML looks like a client-rendered single-page-app shell. */
export function isSpaShell(html: string): boolean {
  return SPA_MARKERS.some((re) => re.test(html));
}

function isSiteRoot(u: URL): boolean {
  return (u.pathname === "/" || u.pathname === "") && u.search === "";
}

function sameResource(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    const path = (u: URL): string => trimTrailingSlashes(u.pathname) || "/";
    return ua.origin === ub.origin && path(ua) === path(ub) && ua.search === ub.search;
  } catch {
    return false;
  }
}

function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}

// Sites that answer every path with the same sign-in page, cookie consent
// page or bot challenge would otherwise look like soft-404s: the probe gets
// the same page as the link. Those pages say nothing about the link, so they
// give no verdict.

export type WallKind = "login" | "consent" | "challenge";

/** Characters of title and heading text the wall patterns look at. */
const TITLE_CAP = 500;

const SIGN_IN_TEXT =
  /\b(?:sign[\s_-]?in|log[\s_-]?in|log[\s_-]?on|sign[\s_-]?on|single sign-on|authentication required)\b/i;

const CONSENT_TEXT =
  /\b(?:cookies?|consent|gdpr)\b|\bbefore you continue\b|\bwe value your privacy\b|\bprivacy (?:choices|preferences|settings)\b/i;

const CHALLENGE_TEXT =
  /\bjust a moment\b|\battention required\b|\bchecking (?:your browser|if the site connection is secure)\b|\bverify(?:ing)? (?:that )?(?:you are|you're) (?:a )?human\b|\bare you a (?:robot|human)\b|\baccess to this page has been denied\b|\bpardon our interruption\b|\bsecurity check\b|\bddos protection\b|\bcaptcha\b|\b(?:bot|human) verification\b|\bclient challenge\b|\bone more step\b/i;

/** Headings of captcha interstitials (archive.today: "One more step"). */
const CHALLENGE_HEADING =
  /\bone more step\b|\bcomplete the security check\b|\bclient challenge\b|\bplease (?:complete|solve) the captcha\b/i;

/** Captcha widgets. Ordinary pages carry them too (sign-up and contact forms), so see `isCaptchaPage`. */
const CAPTCHA_SELECTOR = ".g-recaptcha, .h-captcha, .cf-turnstile, #captcha, #captcha-form";
const CAPTCHA_ASSETS = ["google.com/recaptcha", "recaptcha.net/recaptcha", "hcaptcha.com/1/api.js", "challenges.cloudflare.com/turnstile"];
/** Hosts of archive.today, which answers automated clients with a captcha page and status 200. */
const ARCHIVE_TODAY_HOSTS = new Set([
  "archive.today", "archive.is", "archive.ph", "archive.li", "archive.vn", "archive.fo", "archive.md",
]);
/** A page with a captcha widget and less body text than this is a captcha interstitial. */
const CAPTCHA_PAGE_MAX_WORDS = 80;
/**
 * A page whose title or heading reads as a bot challenge is one only when it
 * has fewer body words than this. Challenge interstitials carry a few
 * sentences at most (Imperva's "Pardon Our Interruption" is about 90 words);
 * an article titled "How CAPTCHA works" has hundreds.
 */
export const CHALLENGE_TEXT_MAX_WORDS = 150;
/** Characters of body text read to count words. */
const BODY_TEXT_CAP = 4_000;

/** Path segments and first host labels of sign-in endpoints. */
const SIGN_IN_SEGMENTS = new Set([
  "login", "log-in", "log_in", "logon", "signin", "sign-in", "sign_in", "signon",
  "sign-on", "sso", "saml", "oauth", "oauth2", "authorize", "authenticate",
  "servicelogin", "cas",
]);
const SIGN_IN_HOST_LABELS = new Set([...SIGN_IN_SEGMENTS, "auth", "accounts", "id", "idp"]);

const CONSENT_SEGMENTS = new Set([
  "consent", "cookie-consent", "cookies-consent", "gdpr-consent", "cookiewall", "cookie-wall",
]);

/** Elements that only bot-challenge interstitials carry. */
const CHALLENGE_SELECTOR =
  "#challenge-form, #challenge-running, #challenge-stage, #cf-challenge-running, " +
  "#cf-please-wait, .cf-browser-verification, #px-captcha, #sec-if-cpt-container";

/**
 * Script or frame sources that load a bot challenge. Cloudflare Turnstile
 * (`challenges.cloudflare.com/turnstile`) is not one of them: comment and
 * contact forms load it on ordinary pages, so it counts only as a captcha
 * widget (see `isCaptchaPage`).
 */
const CHALLENGE_ASSETS = ["/cdn-cgi/challenge-platform/", "captcha-delivery.com"];
/** Inline script markers of a Cloudflare challenge. */
const CHALLENGE_INLINE = ["_cf_chl_opt", "__cf_chl_"];

/**
 * Whether the page is a sign-in wall, a cookie consent page or a bot
 * challenge, judged from the parsed document and the page URL.
 */
export function detectWall(doc: Document | undefined, pageUrl: string): WallKind | undefined {
  const byUrl = wallUrlKind(pageUrl);
  if (byUrl !== undefined) return byUrl;
  return documentWall(doc, pageUrl);
}

/**
 * Whether the parsed document is a sign-in wall, a cookie consent page or a
 * bot challenge, judged from the document alone (`pageUrl` only tells
 * archive.today hosts apart). Never throws.
 */
export function documentWall(doc: Document | undefined, pageUrl?: string): WallKind | undefined {
  if (!doc) return undefined;
  try {
    const title = documentTitle(doc).slice(0, TITLE_CAP);
    const heading = collapseWhitespace(doc.querySelector("h1")?.textContent?.slice(0, TITLE_CAP) ?? "");
    const subheading = collapseWhitespace(doc.querySelector("h2")?.textContent?.slice(0, TITLE_CAP) ?? "");

    if (hasPasswordField(doc) || SIGN_IN_TEXT.test(title)) {
      if (mayBeSignInOrConsentPage(doc, title)) return "login";
    }

    if (doc.querySelector(CHALLENGE_SELECTOR) !== null) return "challenge";
    for (const el of Array.from(doc.querySelectorAll("script"))) {
      const src = el.getAttribute("src");
      if (src !== null) {
        if (CHALLENGE_ASSETS.some((a) => src.includes(a))) return "challenge";
      } else {
        const code = el.textContent ?? "";
        if (CHALLENGE_INLINE.some((m) => code.includes(m))) return "challenge";
      }
    }
    for (const el of Array.from(doc.querySelectorAll("iframe[src]"))) {
      const src = el.getAttribute("src") ?? "";
      if (CHALLENGE_ASSETS.some((a) => src.includes(a))) return "challenge";
    }
    if (isCaptchaPage(doc, pageUrl)) return "challenge";
    // Wording alone: an article about captchas or security checks is not a challenge.
    const challengeWording =
      CHALLENGE_TEXT.test(title) || CHALLENGE_HEADING.test(heading) || CHALLENGE_HEADING.test(subheading);
    if (challengeWording && bodyWords(doc) < CHALLENGE_TEXT_MAX_WORDS) return "challenge";

    if ((CONSENT_TEXT.test(title) || CONSENT_TEXT.test(heading)) && mayBeSignInOrConsentPage(doc, title)) {
      return "consent";
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function hasPasswordField(doc: Document): boolean {
  for (const input of Array.from(doc.querySelectorAll("input[type]"))) {
    if ((input.getAttribute("type") ?? "").trim().toLowerCase() === "password") return true;
  }
  return false;
}

/**
 * Whether a page with a sign-in or consent signal (a password field, a
 * sign-in title, a consent title or heading) can be a sign-in or consent
 * page: it has fewer than CHALLENGE_TEXT_MAX_WORDS words of body text, its
 * text outside forms does not read as a not-found page, and it does not
 * strongly match a spam category. An article titled "Using HTTP cookies", a
 * deleted forum topic with a login box in its header and a hijacked
 * gambling page titled "Login & Daftar" are checked as usual.
 */
function mayBeSignInOrConsentPage(doc: Document, title: string): boolean {
  if (bodyWords(doc) >= CHALLENGE_TEXT_MAX_WORDS) return false;
  if (saysNotFound(`${title} ${textOutsideForms(doc)}`)) return false;
  return spamMatch(title, documentText(doc)) === undefined;
}

/** Not-found wording, with typographic apostrophes read as plain ones. */
function saysNotFound(text: string): boolean {
  return NOT_FOUND_WORDING.test(text.replace(/[\u2018\u2019\u02bc]/g, "'"));
}

/** Visible body text without the text of forms ("Can't find your account?"). */
function textOutsideForms(doc: Document): string {
  if (!doc.body) return "";
  const body = doc.body.cloneNode(true) as HTMLElement;
  for (const form of Array.from(body.querySelectorAll("form"))) form.remove();
  return nodeText(body).slice(0, BODY_TEXT_CAP);
}

/**
 * A captcha widget on a page that has almost nothing else, or any captcha
 * on an archive.today host. A sign-up or contact form with a captcha on a
 * page with real content is not a challenge.
 */
function isCaptchaPage(doc: Document, pageUrl: string | undefined): boolean {
  let widget = doc.querySelector(CAPTCHA_SELECTOR) !== null;
  if (!widget) {
    for (const el of Array.from(doc.querySelectorAll("script[src], iframe[src]"))) {
      const src = el.getAttribute("src") ?? "";
      if (CAPTCHA_ASSETS.some((a) => src.includes(a))) {
        widget = true;
        break;
      }
    }
  }
  if (!widget) return false;
  if (pageUrl !== undefined && ARCHIVE_TODAY_HOSTS.has(hostOf(pageUrl))) return true;
  return bodyWords(doc) < CAPTCHA_PAGE_MAX_WORDS;
}

/** Words of visible body text, counted over the first BODY_TEXT_CAP characters. */
function bodyWords(doc: Document): number {
  return countWords(collapseWhitespace(documentText(doc).slice(0, BODY_TEXT_CAP)));
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * The wall a final 200 page shows, for the redirect and page checks:
 * after a redirect, any wall by URL or document; without one, only a bot
 * challenge (a link may point at a sign-in page on purpose).
 *
 * `originalUrl` is the linked URL. A sign-in or consent path segment or
 * host label counts only when the redirect introduced it, so a renamed
 * repository called `oauth2` is not a sign-in page. When the linked URL is
 * itself a sign-in or consent URL, the document is judged as without a
 * redirect. Never throws.
 */
export function finalPageWall(
  html: string,
  pageUrl: string,
  redirected: boolean,
  originalUrl?: string,
): WallKind | undefined {
  if (redirected) {
    const byUrl = wallUrlKind(pageUrl, originalUrl);
    if (byUrl !== undefined) return byUrl;
  }
  let doc: Document | undefined;
  try {
    doc = parseDocument(html);
  } catch {
    return undefined;
  }
  const kind = documentWall(doc, pageUrl);
  const linkedToWall = originalUrl !== undefined && wallUrlKind(originalUrl) !== undefined;
  return (redirected && !linkedToWall) || kind === "challenge" ? kind : undefined;
}

/**
 * Wall kind implied by the URL alone (sign-in or consent endpoint). With
 * `from`, path segments and a first host label that `from` already has do
 * not count.
 */
export function wallUrlKind(url: string, from?: string): WallKind | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  let fromLabel: string | undefined;
  let fromSegments = new Set<string>();
  if (from !== undefined) {
    try {
      const f = new URL(from);
      fromLabel = firstHostLabel(f);
      fromSegments = new Set(f.pathname.toLowerCase().split("/"));
    } catch {
      // An unparsable original hides nothing.
    }
  }
  const label = firstHostLabel(u);
  const firstLabel = label === fromLabel ? "" : label;
  const segments = u.pathname.toLowerCase().split("/").filter((s) => !fromSegments.has(s));
  if (firstLabel === "consent" || segments.some((s) => CONSENT_SEGMENTS.has(s))) return "consent";
  if (SIGN_IN_HOST_LABELS.has(firstLabel) && u.hostname.split(".").length > 2) return "login";
  if (segments.some((s) => SIGN_IN_SEGMENTS.has(s))) return "login";
  return undefined;
}

function firstHostLabel(u: URL): string {
  return u.hostname.toLowerCase().split(".")[0] ?? "";
}

function timeoutSignal(options: Soft404Options): AbortSignal {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  return options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
}
