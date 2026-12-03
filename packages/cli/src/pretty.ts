/**
 * Terminal output for `necro scan` (formatPretty) and `necro check`
 * (formatCheck), plus the terminal sanitizer.
 *
 * Layout of formatPretty: a summary line, then groups in this order: links
 * that run code, vampire, ghost, zombie, wanderer, and "could not decide".
 * Each finding takes three lines: the link (verdict, file:line:col, URL),
 * what is there now (evidence in words, reason code, confidence), and the
 * best fix. Colour only repeats what the words already say.
 *
 * Every string that comes from a scanned file or a fetched page passes
 * through sanitizeTerminal before it is written.
 */

import { styleText } from "node:util";
import {
  NO_HISTORY_SENTENCE as CORE_NO_HISTORY_SENTENCE,
  VERDICT_PRECEDENCE,
  type Evidence,
  type ExecutionKind,
  type Finding,
  type FixCandidate,
  type Occurrence,
  type Verdict,
} from "@link-necromancer/core";

/** The core Finding; core now carries `runsCode`, `execution`, `archiveHistory`, `githubOwner` and `reference`. */
export type PrettyFinding = Finding;
type PrettyOccurrence = Occurrence;

export interface PrettyOptions {
  color: boolean;
  /** Occurrences hidden by the baseline. */
  hidden: number;
  /** Links over the séance budget. */
  skippedSeance: number;
  /** Terminal width in columns; prose wraps to it. Omit to never wrap (pipes, files). */
  width?: number;
  /**
   * False when nobody looked for fixes (`necro scan` does not), so an empty
   * list reads "not searched" instead of "no replacement found". Default true.
   */
  fixesSearched?: boolean;
}

/** Display string for `archiveHistory: 'never-captured'` (unbreakable-links R10.2). */
export const NO_HISTORY_SENTENCE: string = CORE_NO_HISTORY_SENTENCE;

const ANSI_SEQUENCE = new RegExp(
  [
    "\\u001B\\][\\s\\S]*?(?:\\u0007|\\u001B\\\\|$)", // OSC ... BEL or ST
    "\\u001B\\[[\\u0030-\\u003F]*[\\u0020-\\u002F]*[\\u0040-\\u007E]?", // CSI
    "\\u009B[\\u0030-\\u003F]*[\\u0020-\\u002F]*[\\u0040-\\u007E]?", // 8-bit CSI
    "\\u001B[\\u0020-\\u002F]*[\\u0030-\\u007E]?", // other ESC sequences
  ].join("|"),
  "gu",
);
const REMOVED_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/**
 * Removes terminal escape sequences, C0 controls (line feed is kept only when
 * `multiline`), DEL, C1 controls and Unicode bidirectional controls.
 */
export function sanitizeTerminal(s: string, multiline = false): string {
  let out = s.replace(ANSI_SEQUENCE, "");
  if (!multiline) out = out.replace(/[\n\t]/g, " ");
  return out.replace(REMOVED_CHARS, "");
}

/** Colour only when the stream is a TTY and NO_COLOR is unset. */
export function shouldColor(
  stream: { isTTY?: boolean },
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return stream.isTTY === true && env.NO_COLOR === undefined;
}

type Style = Parameters<typeof styleText>[0];

interface Seg {
  text: string;
  style?: Style;
}

function paint(text: string, style: Style | undefined, color: boolean): string {
  if (!color || style === undefined || text === "") return text;
  return styleText(style, text, { validateStream: false });
}

function render(segs: readonly Seg[], color: boolean): string {
  return segs.map((s) => paint(s.text, s.style, color)).join("");
}

function visible(text: string): number {
  return [...text].length;
}

/**
 * Lays out one logical line: a fixed prefix, then body segments separated by
 * `gap`. With a width, words wrap onto lines indented by `indent`; a word
 * longer than the width (such as a URL) stays whole on its own line.
 */
function layout(
  prefix: readonly Seg[],
  body: readonly Seg[],
  o: { color: boolean; width?: number; indent: number; gap: string },
): string[] {
  const words: Array<Seg & { sep: string }> = [];
  body.forEach((seg, i) => {
    seg.text
      .split(" ")
      .filter((w) => w !== "")
      .forEach((w, j) => words.push({ text: w, style: seg.style, sep: j > 0 ? " " : i > 0 ? o.gap : "" }));
  });

  const lines: string[] = [];
  let current = render(prefix, o.color);
  let width = visible(prefix.map((s) => s.text).join(""));
  let empty = true;
  for (const w of words) {
    const len = visible(w.text);
    if (o.width !== undefined && !empty && width + visible(w.sep) + len > o.width) {
      lines.push(current);
      current = " ".repeat(o.indent);
      width = o.indent;
      empty = true;
    }
    const sep = empty ? "" : w.sep;
    current += sep + paint(w.text, w.style, o.color);
    width += visible(sep) + len;
    empty = false;
  }
  lines.push(current);
  return lines;
}

const VERDICT_STYLE: Record<Verdict, Style> = {
  vampire: ["bold", "red"],
  ghost: ["bold", "yellow"],
  zombie: ["bold", "magenta"],
  wanderer: ["bold", "cyan"],
  alive: ["bold", "green"],
  unknown: ["bold", "gray"],
};

const DIM: Style = "dim";
const RUNS_CODE_STYLE: Style = ["bold", "red"];
const WARN_STYLE: Style = ["bold", "yellow"];
const FIX_STYLE: Style = "green";

/** Sorted, unique execution kinds: `runsCode` when core sets it, else derived from occurrences. */
export function runsCodeOf(f: PrettyFinding): ExecutionKind[] {
  const kinds = new Set<ExecutionKind>(f.runsCode ?? []);
  if (f.runsCode === undefined) {
    for (const o of f.occurrences) if (o.execution !== undefined) kinds.add(o.execution);
  }
  return [...kinds].sort();
}

function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareFindings(a: PrettyFinding, b: PrettyFinding): number {
  const rc = Number(runsCodeOf(b).length > 0) - Number(runsCodeOf(a).length > 0);
  if (rc !== 0) return rc;
  const v = VERDICT_PRECEDENCE.indexOf(a.verdict) - VERDICT_PRECEDENCE.indexOf(b.verdict);
  if (v !== 0) return v;
  return byCode(a.canonicalUrl, b.canonicalUrl) || byCode(a.fragment ?? "", b.fragment ?? "");
}

function sortedOccurrences(f: PrettyFinding): PrettyOccurrence[] {
  return [...f.occurrences].sort(
    (a, b) => byCode(a.file, b.file) || a.line - b.line || a.col - b.col,
  );
}

function findingUrl(f: PrettyFinding): string {
  return f.fragment === undefined ? f.canonicalUrl : `${f.canonicalUrl}#${f.fragment}`;
}

function location(o: Occurrence): string {
  return `${sanitizeTerminal(o.file)}:${o.line}:${o.col}`;
}

function conf(n: number): string {
  return n.toFixed(2);
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function isoDay(d: Date): string {
  return Number.isNaN(d.getTime()) ? "an unknown date" : d.toISOString().slice(0, 10);
}

/** `20190304120000` → `2019-03-04 12:00:00 UTC`. */
function cdxTime(ts: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(ts);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]} UTC` : sanitizeTerminal(ts);
}

/**
 * Where a redirect ends: `Evidence.finalUrl`. The redirect chain lists the
 * URLs that answered with a redirect, so its last entry is not the
 * destination; without `finalUrl` the output names no destination.
 */
function finalUrl(e: Evidence): string | undefined {
  return e.finalUrl !== undefined && e.finalUrl !== "" ? sanitizeTerminal(e.finalUrl) : undefined;
}

function earliestLinkedAt(f: PrettyFinding): Date | undefined {
  let best: Date | undefined;
  for (const o of f.occurrences) {
    if (o.linkedAt && (!best || o.linkedAt < best)) best = o.linkedAt;
  }
  return best;
}

/** The spam category of vampire/page-hijacked in words; the page itself is never quoted. */
const HIJACK_LABEL: Record<NonNullable<Evidence["hijack"]>["category"], string> = {
  gambling: "gambling content",
  adult: "adult content",
  pharmacy: "pharmacy spam",
  "payday-loans": "payday loan ads",
};

function status(e: Evidence, fallback: string): string {
  return e.httpStatus !== undefined ? `HTTP ${e.httpStatus}` : fallback;
}

/** What is at the link today, in words. Unknown findings are never described as dead. */
export function describeNow(f: PrettyFinding): string {
  const e = f.evidence;
  const to = finalUrl(e);
  const parts: string[] = [];
  switch (f.reasonCode) {
    case "domain-available":
      parts.push("The domain appears to be unregistered; anyone could buy it.");
      break;
    case "domain-reregistered": {
      const linked = earliestLinkedAt(f);
      const when = e.rdapRegistrationDate ? ` on ${isoDay(e.rdapRegistrationDate)}` : "";
      const after = linked ? `, after the link was added on ${isoDay(linked)}` : " after the link was added";
      parts.push(`The domain was registered again${when}${after}; a new owner may control it.`);
      break;
    }
    case "parked": {
      const why: string[] = [];
      if (e.parkingNs) why.push("its name servers belong to a parking service");
      if (e.pageSignatureMatch) why.push("the page looks like a parking page");
      parts.push(`The domain is parked${why.length > 0 ? `: ${why.join(" and ")}` : ""}.`);
      break;
    }
    case "hostile-redirect":
      parts.push(
        `It redirects${to ? ` to ${to}` : ""}, an unrelated site that looks parked or like a domain marketplace.`,
      );
      break;
    case "page-hijacked":
      parts.push(
        `It${to ? ` redirects to ${to} and` : ""} now shows ${e.hijack ? HIJACK_LABEL[e.hijack.category] : "spam"} that the archived copy did not have; someone else has taken the page over.`,
      );
      break;
    case "namespace-available": {
      const owner = e.githubOwner ? sanitizeTerminal(e.githubOwner.name) : "of this link";
      parts.push(
        `The GitHub owner name ${owner} no longer exists and may be open to registration. GitHub blocks reuse of some names; this was not verified.`,
      );
      break;
    }
    case "http-404":
      parts.push("The server answers 404 Not Found.");
      break;
    case "http-410":
      parts.push("The server answers 410 Gone.");
      break;
    case "dns-nxdomain":
      parts.push("The domain name does not resolve (DNS NXDOMAIN).");
      break;
    case "connection-refused":
      parts.push("The server refuses connections.");
      break;
    case "soft-404": {
      const sim = e.softProbeSimilarity !== undefined ? ` (similarity ${conf(e.softProbeSimilarity)})` : "";
      parts.push(`It answers 200 with an error page that matches a probe for a page that does not exist${sim}.`);
      break;
    }
    case "redirect-to-root":
      parts.push(`This deep link now redirects to the home page${to ? ` ${to}` : ""}.`);
      break;
    case "content-drift":
      if (e.reference) {
        parts.push(
          `The page has changed since links.lock recorded it on ${sanitizeTerminal(e.reference.recordedAt)}: drift ${conf(e.reference.drift)}.`,
        );
      } else if (e.seance) {
        parts.push(
          `The page has changed since the Wayback snapshot of ${cdxTime(e.seance.snapshotTimestamp).slice(0, 10)}: drift ${conf(e.seance.drift)}.`,
        );
      } else {
        parts.push("The page has changed since the link was added.");
      }
      break;
    case "fragment-missing":
      parts.push(
        `The page loads, but has no anchor ${f.fragment !== undefined ? `#${sanitizeTerminal(f.fragment)}` : "for the fragment"}.`,
      );
      break;
    case "permanent-redirect":
      parts.push(`It moved permanently${to ? ` to ${to}` : ""}.`);
      break;
    case "https-upgrade":
      parts.push(`It redirects to the https version${to ? ` ${to}` : ""}.`);
      break;
    case "ok":
      parts.push("The page answers normally.");
      break;
    case "http-403":
      parts.push(`The site refused the check (${status(e, "HTTP 403")}), often a bot wall.`);
      break;
    case "http-429":
      parts.push(`The site rate-limited the check (${status(e, "HTTP 429")}).`);
      break;
    case "http-999":
      parts.push(`The site blocked the check (${status(e, "HTTP 999")}), a bot wall.`);
      break;
    case "http-5xx":
      parts.push(`The server reported an error (${status(e, "HTTP 5xx")}).`);
      break;
    case "timeout":
      parts.push("No answer within the time limit.");
      break;
    case "tls-error":
      parts.push("The secure (TLS) connection failed.");
      break;
    case "skipped":
      parts.push(
        e.ssrfRejected
          ? "Not checked: the address is private or reserved."
          : e.httpStatus === 200
            ? "Not judged: the site answered with a bot challenge page."
            : "Not checked: not an http(s) link, a reserved name, or ignored by the config.",
      );
      break;
  }
  if (e.archiveHistory === "never-captured") parts.push(NO_HISTORY_SENTENCE);
  if (f.verdict === "unknown") parts.push("It is not counted as dead.");
  return parts.join(" ");
}

/** Highest confidence first; on a tie, a candidate that may be auto-applied wins. */
function bestFix(fixes: readonly FixCandidate[]): FixCandidate | undefined {
  let best: FixCandidate | undefined;
  for (const c of fixes) {
    if (!best || c.confidence > best.confidence || (c.confidence === best.confidence && c.autoApply && !best.autoApply)) {
      best = c;
    }
  }
  return best;
}

function fixSegs(f: PrettyFinding, c: FixCandidate | undefined, searched = true): Seg[] {
  if (!c) {
    if (f.verdict === "unknown") return [{ text: "none; check again later or by hand" }];
    return [{ text: searched ? "no replacement found" : "not searched; run necro fix --dry-run to look for one" }];
  }
  const target: Seg =
    c.source === "unlink"
      ? { text: "remove the link, keep the text", style: FIX_STYLE }
      : { text: sanitizeTerminal(c.url), style: FIX_STYLE };
  const segs: Seg[] = [target, { text: `(${c.source}, ${conf(c.confidence)})`, style: DIM }];
  if (!c.autoApply || runsCodeOf(f).length > 0) segs.push({ text: "needs review", style: WARN_STYLE });
  return segs;
}

function nowSegs(f: PrettyFinding): Seg[] {
  const segs: Seg[] = [
    { text: sanitizeTerminal(describeNow(f)) },
    { text: `(${f.reasonCode}, ${conf(f.confidence)})`, style: DIM },
  ];
  if (f.unverified) segs.push({ text: "[unverified]", style: WARN_STYLE });
  return segs;
}

interface Group {
  title: string;
  blurb: string;
  style: Style;
  findings: PrettyFinding[];
}

const DECIDED: readonly Verdict[] = ["vampire", "ghost", "zombie", "wanderer"];

const GROUP_TEXT: Record<"vampire" | "ghost" | "zombie" | "wanderer", string> = {
  vampire: "someone else may control the domain",
  ghost: "the page or site is gone",
  zombie: "answers, but the content is not what was linked",
  wanderer: "moved; usually safe to update",
};

/** Narrow terminals get compact indentation. */
const NARROW = 60;
const TAG_WIDTH = 8;

export function formatPretty(findings: readonly PrettyFinding[], o: PrettyOptions): string {
  const width = o.width !== undefined && o.width >= 20 ? o.width : undefined;
  const narrow = width !== undefined && width < NARROW;
  const shown = findings.filter((f) => f.verdict !== "alive").sort(compareFindings);
  const aliveCount = findings.length - shown.length;

  const groups: Group[] = [];
  const runsCode = shown.filter((f) => f.verdict !== "unknown" && runsCodeOf(f).length > 0);
  if (runsCode.length > 0) {
    groups.push({
      title: "RUNS CODE",
      blurb: "readers execute or install these links",
      style: RUNS_CODE_STYLE,
      findings: runsCode,
    });
  }
  for (const v of ["vampire", "ghost", "zombie", "wanderer"] as const) {
    const list = shown.filter((f) => f.verdict === v && !runsCode.includes(f));
    if (list.length > 0) groups.push({ title: v.toUpperCase(), blurb: GROUP_TEXT[v], style: VERDICT_STYLE[v], findings: list });
  }
  const unknown = shown.filter((f) => f.verdict === "unknown");
  if (unknown.length > 0) {
    groups.push({
      title: "COULD NOT DECIDE",
      blurb: "the site blocked the check or did not answer; not counted as dead",
      style: VERDICT_STYLE.unknown,
      findings: unknown,
    });
  }

  const out: string[] = [];
  const wrap = (prefix: Seg[], body: Seg[], indent: number, gap = "  "): string[] =>
    layout(prefix, body, { color: o.color, width, indent, gap });

  out.push(...wrap([{ text: "Link Necromancer:", style: "bold" }, { text: " " }], [{ text: summary(shown, aliveCount) }], 2, " "));

  for (const g of groups) {
    out.push("");
    out.push(
      ...wrap(
        [{ text: g.title, style: g.style }, { text: " " }],
        [{ text: `(${g.findings.length}):` }, { text: g.blurb, style: DIM }],
        2,
        " ",
      ),
    );
    for (const f of g.findings) out.push(...findingLines(f, wrap, narrow, o.fixesSearched ?? true));
  }

  const footer: string[] = [];
  if (o.hidden > 0) {
    footer.push(
      `${plural(o.hidden, "occurrence", "occurrences")} hidden by the baseline (.necromancer/baseline.json). Run with --no-baseline to show ${o.hidden === 1 ? "it" : "them"}.`,
    );
  }
  if (o.skippedSeance > 0) {
    footer.push(
      `${plural(o.skippedSeance, "link was", "links were")} over the séance budget (seance.maxLinks) and got no drift check.`,
    );
  }
  if (footer.length > 0) {
    out.push("");
    for (const line of footer) out.push(...wrap([], [{ text: line, style: DIM }], 0, " "));
  }
  return `${out.join("\n")}\n`;
}

function summary(shown: readonly PrettyFinding[], aliveCount: number): string {
  const decided = shown.filter((f) => f.verdict !== "unknown");
  const unknownCount = shown.length - decided.length;
  const parts: string[] = [];
  if (decided.length > 0) {
    const counts = DECIDED.map((v) => [v, decided.filter((f) => f.verdict === v).length] as const)
      .filter(([, n]) => n > 0)
      .map(([v, n]) => `${n} ${v}`);
    parts.push(`${plural(decided.length, "link problem", "link problems")}: ${counts.join(", ")}.`);
    const rc = decided.filter((f) => runsCodeOf(f).length > 0).length;
    if (rc > 0) parts.push(`${plural(rc, "of them runs", "of them run")} code.`);
  } else if (unknownCount > 0) {
    parts.push("No dead links found.");
  } else {
    parts.push("No link problems found.");
  }
  if (unknownCount > 0) parts.push(`${plural(unknownCount, "link", "links")} could not be decided.`);
  if (aliveCount > 0) parts.push(`${plural(aliveCount, "link", "links")} alive.`);
  return parts.join(" ");
}

function findingLines(
  f: PrettyFinding,
  wrap: (prefix: Seg[], body: Seg[], indent: number, gap?: string) => string[],
  narrow: boolean,
  fixesSearched: boolean,
): string[] {
  const tag = f.verdict.toUpperCase();
  const lead = narrow ? " " : "  ";
  const indent = narrow ? 3 : lead.length + TAG_WIDTH + 2;
  const label = (name: string): Seg[] =>
    narrow
      ? [{ text: "   " }, { text: name, style: DIM }, { text: " " }]
      : [{ text: lead + " ".repeat(TAG_WIDTH - name.length) }, { text: name, style: DIM }, { text: "  " }];

  const kinds = runsCodeOf(f);
  const occs = sortedOccurrences(f);
  const first = occs[0];
  const linkBody: Seg[] = [];
  if (kinds.length > 0) linkBody.push({ text: `Runs code: ${kinds.join(", ")}`, style: RUNS_CODE_STYLE });
  if (first) linkBody.push({ text: location(first) });
  linkBody.push({ text: sanitizeTerminal(first ? first.url : findingUrl(f)) });

  const lines = wrap(
    [{ text: lead }, { text: tag, style: VERDICT_STYLE[f.verdict] }, { text: narrow ? " " : " ".repeat(TAG_WIDTH + 2 - tag.length) }],
    linkBody,
    indent,
  );
  for (const occ of occs.slice(1)) {
    const body: Seg[] = [{ text: location(occ) }];
    if (occ.url !== first?.url) body.push({ text: sanitizeTerminal(occ.url) });
    lines.push(...wrap(label("also"), body, indent + (narrow ? 2 : 0)));
  }
  lines.push(...wrap(label("now"), nowSegs(f), indent + (narrow ? 2 : 0), " "));
  lines.push(...wrap(label("fix"), fixSegs(f, bestFix(f.fixes), fixesSearched), indent + (narrow ? 2 : 0), " "));
  return lines;
}

const TEXT_CAP = 1000;
const DIFF_LINE_CAP = 200;
const KEY_WIDTH = 17;

function capText(text: string): string {
  const chars = [...text];
  if (chars.length <= TEXT_CAP) return text;
  return `${chars.slice(0, TEXT_CAP).join("")}… (${chars.length - TEXT_CAP} more characters)`;
}

function yesNo(b: boolean): string {
  return b ? "yes" : "no";
}

export function formatCheck(f: PrettyFinding, fixes: readonly FixCandidate[], o: { color: boolean }): string {
  const c = o.color;
  const out: string[] = [];
  const row = (key: string, value: string, style?: Style): void => {
    const pad = " ".repeat(Math.max(1, KEY_WIDTH - key.length));
    out.push(`  ${paint(key, DIM, c)}${pad}${paint(value, style, c)}`);
  };
  const block = (text: string, lineStyle?: (line: string) => Style | undefined): void => {
    const lines = sanitizeTerminal(text, true).split("\n");
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    for (const line of lines.slice(0, DIFF_LINE_CAP)) out.push(`    ${paint(line, lineStyle?.(line), c)}`);
    if (lines.length > DIFF_LINE_CAP) out.push(`    … (${lines.length - DIFF_LINE_CAP} more lines)`);
  };
  const section = (name: string): void => {
    out.push(paint(name, "bold", c));
  };

  const e = f.evidence;
  out.push(paint(sanitizeTerminal(f.occurrences[0]?.url ?? findingUrl(f)), "bold", c));
  row("verdict", `${f.verdict}/${f.reasonCode}`, VERDICT_STYLE[f.verdict]);
  row("confidence", f.unverified ? `${conf(f.confidence)} [unverified]` : conf(f.confidence));
  const kinds = runsCodeOf(f);
  if (kinds.length > 0) row("runs code", `Runs code: ${kinds.join(", ")}`, RUNS_CODE_STYLE);
  row("now", sanitizeTerminal(describeNow(f)));
  const linked = earliestLinkedAt(f);
  if (linked) row("linked at", Number.isNaN(linked.getTime()) ? "unknown" : linked.toISOString());

  section("evidence");
  const before = out.length;
  if (e.httpStatus !== undefined) row("HTTP status", String(e.httpStatus));
  if (e.redirectChain && e.redirectChain.length > 0) {
    e.redirectChain.forEach((hop, i) =>
      row(i === 0 ? "redirects" : "", `${hop.status} ${sanitizeTerminal(hop.url)}`),
    );
  }
  if (e.dnsResult !== undefined) row("DNS", e.dnsResult);
  if (e.rdapRegistrationDate !== undefined) row("RDAP registered", isoDay(e.rdapRegistrationDate));
  if (e.ssrfRejected !== undefined) {
    row("SSRF guard", e.ssrfRejected ? "rejected: private or reserved address" : "passed");
  }
  if (e.parkingNs !== undefined) row("parking NS", yesNo(e.parkingNs));
  if (e.pageSignatureMatch !== undefined) row("parking page", yesNo(e.pageSignatureMatch));
  if (e.softProbeStatus !== undefined || e.softProbeSimilarity !== undefined) {
    const parts: string[] = [];
    if (e.softProbeStatus !== undefined) parts.push(`HTTP ${e.softProbeStatus}`);
    if (e.softProbeSimilarity !== undefined) parts.push(`similarity ${conf(e.softProbeSimilarity)}`);
    row("soft-404 probe", parts.join(", "));
  }
  if (e.githubOwner) {
    row("GitHub owner", `${sanitizeTerminal(e.githubOwner.name)} (${e.githubOwner.status}; not verified)`);
  }
  if (e.archiveHistory !== undefined) {
    row("archive history", e.archiveHistory === "captured" ? "captured" : `never captured. ${NO_HISTORY_SENTENCE}`);
  }
  if (e.reference) {
    const r = e.reference;
    row("links.lock", `recorded ${sanitizeTerminal(r.recordedAt)}, drift ${conf(r.drift)}`);
    if (r.titleThen !== null) row("title then", sanitizeTerminal(r.titleThen));
    if (r.titleNow !== null) row("title now", sanitizeTerminal(r.titleNow));
  }
  if (out.length === before && !e.seance) out.push("  none recorded");

  if (e.seance) {
    const s = e.seance;
    section("séance");
    row("snapshot", `${sanitizeTerminal(s.snapshotUrl)} (${cdxTime(s.snapshotTimestamp)})`);
    row("drift", conf(s.drift));
    if (s.wordDiff !== "") {
      row("word diff", "");
      block(s.wordDiff, (line) =>
        line.startsWith("+") && !line.startsWith("+++") ? "green" : line.startsWith("-") && !line.startsWith("---") ? "red" : undefined,
      );
    }
    if (s.liveText !== "") {
      row("live text", "");
      block(capText(s.liveText));
    }
    if (s.archiveText !== "") {
      row("archive text", "");
      block(capText(s.archiveText));
    }
  }

  if (fixes.length === 0) {
    out.push(`${paint("fixes", "bold", c)}  none found`);
  } else {
    section("fixes");
    [...fixes]
      .sort((a, b) => b.confidence - a.confidence)
      .forEach((fix, i) => {
        const target = fix.source === "unlink" ? "remove the link, keep the text" : sanitizeTerminal(fix.url);
        const review = !fix.autoApply || kinds.length > 0 ? `, ${paint("needs review", WARN_STYLE, c)}` : "";
        out.push(`  ${i + 1}. ${paint(target, FIX_STYLE, c)} (${fix.source}, ${conf(fix.confidence)}${review})`);
      });
  }
  return `${out.join("\n")}\n`;
}
