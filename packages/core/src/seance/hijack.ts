/**
 * vampire/page-hijacked: the page now shows spam that its archived copy did
 * not have, so someone else took it over.
 *
 * It applies when the séance compared two texts (an archived text and a
 * live text), the drift is at least 0.8, the live title and text strongly
 * match one spam category, and the archived copy is not about that
 * category. The categories are gambling (with the non-English terms common
 * on hijacked domains: Indonesian, Turkish, Thai and Vietnamese), adult
 * content, pharmacy spam and payday loans.
 *
 * A strong match needs at least three distinct terms of one category, at
 * least four matches in all and at least one match per 200 words, and one
 * of the terms in the title or in the first 1,000 characters of the text.
 * A news article that mentions betting once does not match.
 *
 * Evidence keeps the category and at most five matched terms. The terms
 * are taken from the lists below, never copied from the page, so no live
 * text reaches a report.
 *
 * Pure and browser-safe: no Node built-ins.
 */

import type { HijackCategory, HijackEvidence, SeanceEvidence } from "../types.js";

export type { HijackCategory, HijackEvidence };

export const PAGE_HIJACKED_CONFIDENCE = 0.9;
/** Séance drift at or above which a spam page can be a hijack. */
export const HIJACK_MIN_DRIFT = 0.8;
export const MAX_HIJACK_TERMS = 5;
/** Distinct terms of one category a strong match needs. */
export const MIN_DISTINCT_TERMS = 3;
/** Matches in all a strong match needs. */
export const MIN_TERM_HITS = 4;
/** A strong match needs at least one match per this many words. */
export const WORDS_PER_HIT = 200;
/** One term must appear in the title or in this many leading characters of the text. */
export const LEAD_CHARS = 1_000;
/** Characters of text looked at; séance texts are capped at 20,000 already. */
const MAX_SCAN_CHARS = 20_000;

export const HIJACK_CATEGORIES: readonly HijackCategory[] = ["gambling", "adult", "pharmacy", "payday-loans"];

/**
 * Terms per category, lower case and NFKC-normalised. Latin-script terms
 * match whole words; Thai terms match anywhere, since Thai is written
 * without spaces.
 */
export const SPAM_TERMS: Readonly<Record<HijackCategory, readonly string[]>> = {
  gambling: [
    // English
    "sportsbook", "sportsbooks", "sports betting", "betting sites", "betting site", "online betting", "live betting",
    "online casino", "online casinos", "casino bonus", "casino", "casinos", "free spins", "no deposit bonus",
    "welcome bonus", "slot machines", "slot games", "online slots", "slots", "jackpot", "poker", "roulette",
    "blackjack", "baccarat", "bookmaker", "bookmakers", "betting", "gambling", "wagering", "bet365", "1xbet",
    "crypto casino",
    // Indonesian
    "slot gacor", "gacor", "judi online", "judi bola", "judi slot", "situs judi", "agen judi", "judi", "togel",
    "bandar togel", "togel online", "situs slot", "slot online", "maxwin", "rtp slot", "rtp live", "scatter hitam",
    "pragmatic play", "slot88", "link alternatif",
    // Turkish
    "bahis", "bahis siteleri", "casino siteleri", "canlı bahis", "kaçak bahis", "deneme bonusu", "slot siteleri",
    "yasal bahis", "iddaa",
    // Thai
    "สล็อต", "สล็อตเว็บตรง", "คาสิโน", "คาสิโนออนไลน์", "บาคาร่า", "แทงบอล", "เว็บพนัน", "พนันออนไลน์",
    "เครดิตฟรี", "หวยออนไลน์", "ufabet",
    // Vietnamese
    "nhà cái", "cá cược", "cá độ", "đánh bạc", "nổ hũ", "tài xỉu", "xóc đĩa", "lô đề", "casino trực tuyến",
    "game bài", "đá gà",
  ],
  adult: [
    "porn", "porno", "pornhub", "xxx", "sex videos", "sex video", "free porn", "adult videos", "live sex",
    "sex cams", "sex cam", "webcam sex", "camgirls", "nude", "nudes", "hentai", "milf", "escort", "escorts",
    "erotic", "bokep", "onlyfans",
  ],
  pharmacy: [
    "viagra", "cialis", "levitra", "kamagra", "sildenafil", "tadalafil", "online pharmacy", "canadian pharmacy",
    "pharmacy online", "no prescription", "without prescription", "without a prescription", "tramadol", "xanax",
    "valium", "ambien", "oxycodone", "phentermine", "erectile dysfunction", "generic viagra", "cheap pills",
  ],
  "payday-loans": [
    "payday loan", "payday loans", "cash advance", "cash advances", "same day loan", "same day loans",
    "bad credit loans", "no credit check", "title loan", "title loans", "installment loans", "instant approval",
    "guaranteed approval", "direct lender", "direct lenders", "quick cash", "fast cash", "loan lenders",
  ],
};

const CATEGORY_LABEL: Record<HijackCategory, string> = {
  gambling: "gambling content",
  adult: "adult content",
  pharmacy: "pharmacy spam",
  "payday-loans": "payday loan ads",
};

const THAI = /[\u0E00-\u0E7F]/;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface CompiledTerm {
  term: string;
  re: RegExp;
}

function compile(term: string): CompiledTerm {
  const body = term
    .split(" ")
    .map(escapeRegExp)
    .join("[\\s\\-]+");
  const source = THAI.test(term) ? body : `(?<![\\p{L}\\p{M}\\p{N}])${body}(?![\\p{L}\\p{M}\\p{N}])`;
  return { term, re: new RegExp(source, "gu") };
}

/** Longest terms first, so a phrase is counted before the words inside it. */
function compileCategory(category: HijackCategory): readonly CompiledTerm[] {
  return [...SPAM_TERMS[category]].sort((a, b) => b.length - a.length).map(compile);
}

const COMPILED: Readonly<Record<HijackCategory, readonly CompiledTerm[]>> = {
  gambling: compileCategory("gambling"),
  adult: compileCategory("adult"),
  pharmacy: compileCategory("pharmacy"),
  "payday-loans": compileCategory("payday-loans"),
};

/** NFKC, lower case, and the Turkish dotted capital I folded to `i`. */
function normalize(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/i\u0307/g, "i");
}

interface Count {
  term: string;
  hits: number;
  inLead: boolean;
}

/**
 * Counts each term of `category` in `title` and `text`. A matched span is
 * blanked before shorter terms are counted, so `casino siteleri` does not
 * also count as `casino`.
 */
function countTerms(category: HijackCategory, title: string, text: string): Count[] {
  let t = title;
  let body = text;
  const counts: Count[] = [];
  for (const { term, re } of COMPILED[category]) {
    let hits = 0;
    let inLead = false;
    t = t.replace(re, (m) => {
      hits++;
      inLead = true;
      return " ".repeat(m.length);
    });
    body = body.replace(re, (m, offset: number) => {
      hits++;
      if (offset < LEAD_CHARS) inLead = true;
      return " ".repeat(m.length);
    });
    if (hits > 0) counts.push({ term, hits, inLead });
  }
  return counts;
}

function wordCount(s: string): number {
  const trimmed = s.trim();
  return trimmed === "" ? 0 : trimmed.split(/\s+/).length;
}

/**
 * The spam category the title and text strongly match, with up to five
 * matched terms; undefined when none does. When several categories match,
 * the one with the most distinct terms wins, then the most matches.
 */
export function spamMatch(title: string | null | undefined, text: string): HijackEvidence | undefined {
  const t = normalize((title ?? "").slice(0, MAX_SCAN_CHARS));
  const body = normalize(text.slice(0, MAX_SCAN_CHARS));
  const words = wordCount(t) + wordCount(body);
  let best: { category: HijackCategory; counts: Count[]; hits: number } | undefined;
  for (const category of HIJACK_CATEGORIES) {
    const counts = countTerms(category, t, body);
    const hits = counts.reduce((n, c) => n + c.hits, 0);
    const strong =
      counts.length >= MIN_DISTINCT_TERMS &&
      hits >= MIN_TERM_HITS &&
      hits * WORDS_PER_HIT >= words &&
      counts.some((c) => c.inLead);
    if (!strong) continue;
    if (best === undefined || counts.length > best.counts.length || (counts.length === best.counts.length && hits > best.hits)) {
      best = { category, counts, hits };
    }
  }
  if (best === undefined) return undefined;
  const terms = [...best.counts]
    .sort((a, b) => b.hits - a.hits)
    .slice(0, MAX_HIJACK_TERMS)
    .map((c) => c.term);
  return { category: best.category, terms };
}

/**
 * True when the archived copy was already about `category`: two or more
 * distinct terms, or any term in its title. Such a page was never hijacked
 * into that category.
 */
function archiveAbout(category: HijackCategory, title: string | null | undefined, text: string): boolean {
  const t = normalize((title ?? "").slice(0, MAX_SCAN_CHARS));
  const counts = countTerms(category, t, normalize(text.slice(0, MAX_SCAN_CHARS)));
  if (counts.length >= 2) return true;
  return countTerms(category, t, "").length > 0;
}

/** The hijack the séance evidence shows, or undefined. */
export function detectHijack(seance: SeanceEvidence): HijackEvidence | undefined {
  if (!(seance.drift >= HIJACK_MIN_DRIFT)) return undefined;
  if (seance.archiveText.trim() === "" || seance.liveText.trim() === "") return undefined;
  const live = spamMatch(seance.liveTitle, seance.liveText);
  if (live === undefined) return undefined;
  if (archiveAbout(live.category, seance.archiveTitle, seance.archiveText)) return undefined;
  return live;
}

/** One plain sentence for reports; it never quotes the page. */
export function hijackSentence(hijack: Pick<HijackEvidence, "category">): string {
  return `The page now shows ${CATEGORY_LABEL[hijack.category]} that the archived copy did not have.`;
}
