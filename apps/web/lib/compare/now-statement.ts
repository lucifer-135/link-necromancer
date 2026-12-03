/**
 * What the now side says when it does not (only) show page text: one plain
 * headline per reason code, the evidence behind it, and whether page text may
 * be shown. `Record<ReasonCode, …>` makes a missing code a compile error.
 */

import type { Evidence, Finding } from "@link-necromancer/core/pure";
import type { ReasonCode } from "@link-necromancer/core/pure";
import { safeHref } from "../ui/safe-href";

export interface EvidenceLine {
  label: string;
  value: string;
  href: string | null;
}

export interface NowStatement {
  headline: string;
  evidence: EvidenceLine[];
  showsText: boolean;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "12 March 2019", in UTC. */
export function formatLongDate(d: Date): string {
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function parseUrl(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

function hostOf(url: string): string {
  return parseUrl(url)?.hostname ?? url;
}

function finalUrl(f: Finding): string | undefined {
  const chain = f.evidence.redirectChain;
  return chain && chain.length > 0 ? chain[chain.length - 1].url : undefined;
}

function hostileHost(f: Finding): string | undefined {
  if (f.reasonCode !== "hostile-redirect") return undefined;
  const last = finalUrl(f);
  return last === undefined ? undefined : parseUrl(last)?.hostname;
}

/** href for a URL shown in evidence: never for vampire findings or the hostile final host. */
function hrefFor(f: Finding, url: string): string | null {
  const host = hostileHost(f);
  return safeHref(url, {
    verdict: f.verdict,
    hostile: host !== undefined && parseUrl(url)?.hostname === host,
  });
}

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

// ── Evidence lines ──────────────────────────────────────────────────────────

type Line = (f: Finding) => EvidenceLine[];

const none = (): EvidenceLine[] => [];

const status: Line = (f) =>
  f.evidence.httpStatus !== undefined && f.evidence.httpStatus > 0
    ? [{ label: "HTTP status", value: String(f.evidence.httpStatus), href: null }]
    : [];

const chain: Line = (f) =>
  (f.evidence.redirectChain ?? []).map((hop) => ({
    label: "Redirect",
    value: `${hop.status} ${hop.url}`,
    href: hrefFor(f, hop.url),
  }));

const dns: Line = (f) =>
  f.evidence.dnsResult === undefined
    ? []
    : [
        {
          label: "DNS",
          value:
            f.evidence.dnsResult === "nxdomain" ? "No such name (NXDOMAIN)" : "The name resolves",
          href: null,
        },
      ];

const rdapLookup: Line = (f) => [
  {
    label: "RDAP",
    value:
      f.evidence.rdapRegistrationDate === undefined
        ? "No registration record"
        : `Registered ${formatLongDate(f.evidence.rdapRegistrationDate)}`,
    href: null,
  },
];

const rdapDate: Line = (f) =>
  f.evidence.rdapRegistrationDate === undefined
    ? []
    : [
        {
          label: "RDAP registration date",
          value: formatLongDate(f.evidence.rdapRegistrationDate),
          href: null,
        },
      ];

const drift: Line = (f) => {
  const d = f.evidence.seance?.drift;
  if (d === undefined) return [];
  return [
    {
      label: "Text changed",
      value: `${pct(d)} of the text changed (marks: 60% drift, 80% strong drift)`,
      href: null,
    },
  ];
};

const parking: Line = (f) => [
  ...(f.evidence.parkingNs
    ? [{ label: "Name servers", value: "Belong to a domain-parking provider", href: null }]
    : []),
  ...(f.evidence.pageSignatureMatch
    ? [{ label: "Page", value: "Matches a known domain-parking page", href: null }]
    : []),
];

const probe: Line = (f) => [
  ...(f.evidence.softProbeStatus !== undefined
    ? [
        {
          label: "Probe status",
          value: `A made-up address on this site answered ${f.evidence.softProbeStatus}`,
          href: null,
        },
      ]
    : []),
  ...(f.evidence.softProbeSimilarity !== undefined
    ? [
        {
          label: "Probe similarity",
          value: `${pct(f.evidence.softProbeSimilarity)} the same as this page`,
          href: null,
        },
      ]
    : []),
];

const ssrf: Line = (f) =>
  f.evidence.ssrfRejected
    ? [{ label: "SSRF guard", value: "Refused: the address is private or reserved", href: null }]
    : [];

/** The owner from evidence, else the first path segment of a github.com URL. */
function githubOwner(f: Finding): string | undefined {
  if (f.evidence.githubOwner) return f.evidence.githubOwner.name;
  const u = parseUrl(f.canonicalUrl);
  if (!u || (u.hostname !== "github.com" && u.hostname !== "www.github.com")) return undefined;
  const first = u.pathname.split("/")[1];
  return first ? first : undefined;
}

const owner: Line = (f) =>
  f.evidence.githubOwner
    ? [
        {
          label: "GitHub owner",
          value: `${f.evidence.githubOwner.name} does not exist`,
          href: null,
        },
      ]
    : [];

const both =
  (...lines: Line[]): Line =>
  (f) =>
    lines.flatMap((l) => l(f));

// ── Headlines ───────────────────────────────────────────────────────────────

/** The spam category of a hijacked page in words; the page itself is never quoted. */
const HIJACK_LABEL: Record<NonNullable<Evidence["hijack"]>["category"], string> = {
  gambling: "gambling content",
  adult: "adult content",
  pharmacy: "pharmacy spam",
  "payday-loans": "payday loan ads",
};

function statement(headline: string, evidence: EvidenceLine[], showsText: boolean): NowStatement {
  return { headline, evidence, showsText };
}

function unreadable(cause: (e: Evidence) => string): (f: Finding) => NowStatement {
  return (f) =>
    statement(
      `Could not read the page now (${cause(f.evidence)}). This does not mean it is gone.`,
      status(f),
      false,
    );
}

function skippedWhy(f: Finding): string {
  const u = parseUrl(f.canonicalUrl);
  if (u && u.protocol !== "http:" && u.protocol !== "https:") return "unsupported scheme";
  if (f.evidence.ssrfRejected) return "private address or reserved name";
  if (f.evidence.httpStatus === 200) return "the site answered with a bot challenge page";
  return "excluded by the scan settings";
}

export const NOW_STATEMENTS: Record<ReasonCode, (f: Finding) => NowStatement> = {
  "domain-available": (f) =>
    statement(
      `Nothing. The domain ${hostOf(f.canonicalUrl)} is not registered; anyone can buy it.`,
      both(dns, rdapLookup)(f),
      false,
    ),
  "domain-reregistered": (f) => {
    const d = f.evidence.rdapRegistrationDate;
    const host = hostOf(f.canonicalUrl);
    return statement(
      d === undefined
        ? `A different site. ${host} was registered again after this link was added.`
        : `A different site. ${host} was registered again on ${formatLongDate(d)}, after this link was added.`,
      both(rdapDate, drift)(f),
      true,
    );
  },
  parked: (f) =>
    statement(
      `A parking page. ${hostOf(f.canonicalUrl)} shows a domain-parking page.`,
      parking(f),
      false,
    ),
  "hostile-redirect": (f) => {
    const host = hostileHost(f);
    return statement(
      `A different site. The link now sends visitors to ${host ?? "another site"}.`,
      chain(f),
      false,
    );
  },
  "page-hijacked": (f) => {
    const category = f.evidence.hijack?.category;
    return statement(
      `A different site. The page now shows ${category === undefined ? "spam" : HIJACK_LABEL[category]} that the archived copy did not have.`,
      both(chain, drift)(f),
      false,
    );
  },
  "namespace-available": (f) => {
    const name = githubOwner(f);
    const subject = name === undefined ? "The GitHub owner name" : `The GitHub owner name ${name}`;
    return statement(
      `${subject} no longer exists and may be open to registration. GitHub blocks reuse of some names; this was not verified.`,
      both(owner, status)(f),
      false,
    );
  },
  "http-404": (f) =>
    statement("Nothing. The server answers 404 Not Found.", both(status, chain)(f), false),
  "http-410": (f) =>
    statement(
      "Nothing. The server answers 410 Gone: the page was removed on purpose.",
      status(f),
      false,
    ),
  "dns-nxdomain": (f) =>
    statement(
      `Nothing. The name ${hostOf(f.canonicalUrl)} no longer exists in DNS.`,
      dns(f),
      false,
    ),
  "connection-refused": (f) =>
    statement(
      `Nothing. The server at ${hostOf(f.canonicalUrl)} refuses connections.`,
      none(),
      false,
    ),
  "soft-404": (f) => statement("An error page that answers 200 OK.", probe(f), true),
  "redirect-to-root": (f) =>
    statement(
      `The home page. This deep link now lands on ${finalUrl(f) ?? "the site's home page"}.`,
      chain(f),
      true,
    ),
  "content-drift": (f) =>
    statement("The page is still there, but its text has changed.", drift(f), true),
  "fragment-missing": (f) =>
    statement(
      f.fragment === undefined
        ? "The page is there, but the linked section is gone."
        : `The page is there, but the section #${f.fragment} is gone.`,
      status(f),
      true,
    ),
  "permanent-redirect": (f) =>
    statement(`The page moved to ${finalUrl(f) ?? "a new address"}.`, chain(f), true),
  "https-upgrade": (f) =>
    statement(`The page moved to ${finalUrl(f) ?? "a new address"}.`, chain(f), true),
  ok: (f) => statement("The page still answers.", status(f), true),
  "http-403": unreadable(() => "the server answered 403 Forbidden"),
  "http-429": unreadable(() => "the server answered 429 Too Many Requests"),
  "http-999": unreadable(
    () => "the server answered 999, which some sites use to refuse automated checks",
  ),
  "http-5xx": unreadable((e) =>
    e.httpStatus !== undefined && e.httpStatus >= 500 && e.httpStatus <= 599
      ? `the server answered ${e.httpStatus}, a server error`
      : "the server answered with a server error",
  ),
  timeout: unreadable(() => "the request timed out"),
  "tls-error": unreadable(() => "the secure connection failed"),
  skipped: (f) => statement(`Not checked: ${skippedWhy(f)}.`, ssrf(f), false),
};

export function nowStatement(f: Finding): NowStatement {
  return NOW_STATEMENTS[f.reasonCode](f);
}
