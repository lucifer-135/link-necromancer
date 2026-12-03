/**
 * Source 5: sitemap slug match.
 *
 * Discovers sitemaps from `robots.txt` `Sitemap:` lines and `/sitemap.xml`,
 * crawls them, and looks for an entry on the same host whose last path
 * segment matches the broken URL's slug. The top matches are verified live,
 * their titles are compared with the archived title of the broken page, and
 * the best one is proposed at 0.60–0.85. Never auto-applied.
 *
 * robots.txt and sitemap files are untrusted input. Every fetch goes through
 * `guardedFetch`, stays on the original registrable domain (including every
 * redirect hop), and the crawl is capped in bytes, depth, files and URLs.
 * Locations are extracted with a bounded regex; no XML parser runs on them.
 * The crawl result is cached per origin in `ctx.cache`, so many findings on
 * one site fetch robots.txt and each sitemap once.
 */

import type { FixCandidate } from "../types.js";
import type { FixSourceFn, ResurrectContext } from "./types.js";
import { cachedLookup } from "./cache.js";
import { cdxQuery, fetchCapture, isValidTimestamp } from "./archive.js";
import { fetchFollowing } from "./verify.js";
import {
  earliestLinkedAt,
  isAcceptableTarget,
  isSiteRoot,
  parseHttpUrl,
  registrableDomain,
  urlKey,
  withFindingFragment,
} from "./url-utils.js";

/** robots.txt content beyond this many characters is ignored. */
export const MAX_ROBOTS_CHARS = 512 * 1024;
/** Sitemap content beyond this many characters is ignored. */
export const MAX_SITEMAP_CHARS = 2 * 1024 * 1024;
/** Most `<loc>` entries read from URL sets, across all sitemaps. */
export const MAX_SITEMAP_URLS = 5000;
/** Sitemap index nesting followed: discovered files are depth 0. */
export const MAX_INDEX_DEPTH = 2;
/** Most sitemap files fetched per origin. */
export const MAX_SITEMAP_FETCHES = 20;
/** Most `Sitemap:` lines taken from robots.txt. */
export const MAX_ROBOTS_SITEMAPS = 10;
/** Most matching pages fetched for a title comparison. */
export const MAX_TITLE_FETCHES = 5;

export const SITEMAP_MIN_CONFIDENCE = 0.6;
export const SITEMAP_MAX_CONFIDENCE = 0.85;
/** Slug token Jaccard needed for an entry to count as a match. */
export const MIN_SLUG_SCORE = 0.5;
/** Title token Jaccard needed when an archived title is known. */
export const MIN_TITLE_SIMILARITY = 0.5;

const MAX_TITLE_SCAN_CHARS = 64 * 1024;
const LOC_RE = /<loc>\s*([^<\s]{1,2048})\s*<\/loc>/gi;
const SITEMAP_INDEX_RE = /<sitemapindex[\s>]/i;
const ROBOTS_SITEMAP_RE = /^\s*sitemap\s*:\s*(\S{1,2048})\s*$/i;
const TITLE_RE = /<title[^>]{0,200}>([^<]{0,500})<\/title>/i;
const PAGE_EXT_RE = /\.(?:html?|php|aspx?|jsp|mdx?)$/i;

// ── Text helpers ─────────────────────────────────────────────────────────────

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const t of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (t.length >= 2 || /^\d$/.test(t)) out.add(t);
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Tokens of the last non-empty path segment, without a page extension. */
export function slugTokens(url: string): Set<string> {
  const u = parseHttpUrl(url);
  if (!u) return new Set();
  const segments = u.pathname.split("/").filter((s) => s.length > 0);
  const last = segments[segments.length - 1];
  if (!last) return new Set();
  let decoded = last;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    // keep the raw segment
  }
  return tokens(decoded.replace(PAGE_EXT_RE, ""));
}

export function extractTitle(html: string): string | undefined {
  const m = TITLE_RE.exec(html.slice(0, MAX_TITLE_SCAN_CHARS));
  const title = m?.[1] ? decodeEntities(m[1]).replace(/\s+/g, " ").trim() : "";
  return title.length > 0 ? title : undefined;
}

function extractLocs(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(LOC_RE)) {
    if (m[1]) out.push(decodeEntities(m[1]));
  }
  return out;
}

// ── Fetching ─────────────────────────────────────────────────────────────────

async function fetchCapped(ctx: ResurrectContext, url: string, domain: string, maxChars: number): Promise<string | null> {
  const sameDomain = (u: string): boolean => registrableDomain(u) === domain;
  try {
    const { response } = await fetchFollowing(url, ctx.ports, ctx.scheduler, ctx.signal, sameDomain);
    if (response.status !== 200) return null;
    const text = await response.bodyText();
    return text.slice(0, maxChars);
  } catch {
    return null;
  }
}

/** Sitemap file URLs to start from: robots.txt entries, then /sitemap.xml. */
async function discoverSitemaps(ctx: ResurrectContext, origin: string, domain: string): Promise<string[]> {
  const found: string[] = [];
  const robots = await fetchCapped(ctx, `${origin}/robots.txt`, domain, MAX_ROBOTS_CHARS);
  if (robots !== null) {
    for (const line of robots.split(/\r?\n/)) {
      if (found.length >= MAX_ROBOTS_SITEMAPS) break;
      const m = ROBOTS_SITEMAP_RE.exec(line);
      const u = m?.[1] ? parseHttpUrl(m[1]) : null;
      if (u && registrableDomain(u.toString()) === domain) found.push(u.toString());
    }
  }
  found.push(`${origin}/sitemap.xml`);
  return [...new Set(found)];
}

/** Breadth-first crawl; returns page URLs on `host`, in sitemap order. */
async function crawlSitemaps(ctx: ResurrectContext, roots: string[], host: string, domain: string): Promise<string[]> {
  const queue = roots.map((url) => ({ url, depth: 0 }));
  const visited = new Set<string>();
  const pages: string[] = [];
  let locsRead = 0;
  let fetches = 0;

  while (queue.length > 0 && fetches < MAX_SITEMAP_FETCHES && locsRead < MAX_SITEMAP_URLS) {
    const next = queue.shift();
    if (!next || visited.has(next.url)) continue;
    visited.add(next.url);
    if (/\.gz$/i.test(new URL(next.url).pathname)) continue;

    fetches++;
    const xml = await fetchCapped(ctx, next.url, domain, MAX_SITEMAP_CHARS);
    if (xml === null) continue;

    const locs = extractLocs(xml);
    if (SITEMAP_INDEX_RE.test(xml)) {
      if (next.depth >= MAX_INDEX_DEPTH) continue;
      for (const loc of locs) {
        const u = parseHttpUrl(loc);
        if (u && registrableDomain(u.toString()) === domain) queue.push({ url: u.toString(), depth: next.depth + 1 });
      }
      continue;
    }
    for (const loc of locs) {
      if (locsRead >= MAX_SITEMAP_URLS) break;
      locsRead++;
      const u = parseHttpUrl(loc);
      if (u && u.hostname.toLowerCase() === host) pages.push(u.toString());
    }
  }
  return pages;
}

/**
 * Page URLs listed for `origin`. The result depends only on the origin, so it
 * is shared across findings through `ctx.cache`; failed fetches are part of
 * the cached result.
 */
function sitemapPages(ctx: ResurrectContext, origin: URL, domain: string): Promise<string[]> {
  const host = origin.hostname.toLowerCase();
  return cachedLookup(ctx.cache.sitemapPages, origin.origin, async () => {
    const roots = await discoverSitemaps(ctx, origin.origin, domain);
    return crawlSitemaps(ctx, roots, host, domain);
  });
}

async function archivedTitle(ctx: ResurrectContext): Promise<string | undefined> {
  const original = ctx.finding.canonicalUrl;
  const linkedAt = earliestLinkedAt(ctx.finding);
  try {
    const captures = await cdxQuery(ctx, original, {
      statusFilter: [200],
      ...(linkedAt ? { nearDate: linkedAt, sort: "closest" as const } : { sort: "newest" as const }),
      limit: 1,
    });
    const capture = captures.find((c) => c.status === 200 && isValidTimestamp(c.timestamp));
    if (!capture) return undefined;
    const raw = await fetchCapture(ctx, capture.timestamp, capture.url || original);
    return raw.status === 200 ? extractTitle(raw.body) : undefined;
  } catch {
    return undefined;
  }
}

async function pageTitle(ctx: ResurrectContext, url: string): Promise<string | undefined> {
  const result = await ctx.verify(url);
  if (!result?.response) return undefined;
  try {
    return extractTitle(await result.response.bodyText());
  } catch {
    return undefined;
  }
}

// ── Source ───────────────────────────────────────────────────────────────────

export const sitemapMatch: FixSourceFn = async (ctx) => {
  const original = parseHttpUrl(ctx.finding.canonicalUrl);
  if (!original) return null;
  const wanted = slugTokens(original.toString());
  if (wanted.size === 0) return null;
  const domain = registrableDomain(original.toString());
  if (domain === null) return null;

  const pages = await sitemapPages(ctx, original, domain);

  const originalKey = urlKey(original.toString());
  const seen = new Set<string>();
  const matches: Array<{ url: string; slugScore: number; order: number }> = [];
  pages.forEach((url, order) => {
    const key = urlKey(url);
    if (key === originalKey || seen.has(key) || isSiteRoot(url)) return;
    seen.add(key);
    const slugScore = jaccard(wanted, slugTokens(url));
    if (slugScore >= MIN_SLUG_SCORE) matches.push({ url, slugScore, order });
  });
  if (matches.length === 0) return null;
  matches.sort((a, b) => b.slugScore - a.slugScore || a.order - b.order);
  const top = matches.slice(0, MAX_TITLE_FETCHES);

  const expected = await archivedTitle(ctx);
  const expectedTokens = expected ? tokens(expected) : undefined;

  let best: { candidate: FixCandidate; slugScore: number } | null = null;
  for (const m of top) {
    if (!(await isAcceptableTarget(ctx, m.url))) continue;

    let confidence: number;
    if (expectedTokens) {
      const title = await pageTitle(ctx, m.url);
      const similarity = title ? jaccard(expectedTokens, tokens(title)) : 0;
      if (similarity < MIN_TITLE_SIMILARITY) continue;
      confidence = SITEMAP_MIN_CONFIDENCE + (SITEMAP_MAX_CONFIDENCE - SITEMAP_MIN_CONFIDENCE) * similarity;
    } else {
      // Without an archived title only an exact slug match is offered.
      if (m.slugScore < 1) continue;
      confidence = SITEMAP_MIN_CONFIDENCE;
    }
    confidence = Math.round(confidence * 100) / 100;

    if (!best || confidence > best.candidate.confidence || (confidence === best.candidate.confidence && m.slugScore > best.slugScore)) {
      best = {
        candidate: {
          url: withFindingFragment(m.url, ctx.finding),
          confidence,
          source: "sitemap",
          autoApply: false,
        },
        slugScore: m.slugScore,
      };
    }
  }
  return best?.candidate ?? null;
};
