/**
 * SARIF 2.1.0 report formatter (R13.2).
 *
 * - One rule per verdict/reason-code pair, ID `NECRO-<VERDICT>-<REASON-CODE>`
 *   in upper case (e.g. `NECRO-GHOST-HTTP-404`); level from VERDICT_SARIF_LEVEL.
 *   Each rule carries `help.text` and `help.markdown` saying what the verdict
 *   means and what to do.
 * - One result per occurrence (not per finding). Every result of a finding
 *   shares the ruleId and lists all of the finding's occurrences in
 *   `relatedLocations`. A finding without occurrences has no location, and
 *   GitHub code scanning rejects results without one, so it is left out.
 * - `artifactLocation.uri` is the POSIX-relative path with each segment
 *   percent-encoded, so it is a valid relative URI reference.
 * - `partialFingerprints["necro/v1"]` is the baseline's `fingerprint(file,
 *   canonicalUrl, reasonCode)` from node/baseline.ts, applied to the POSIX
 *   path, so code-scanning alerts and the baseline identify an occurrence the
 *   same way. Occurrence paths are POSIX by contract; normalizing again only
 *   matters for callers that pass Windows paths.
 * - `necro/unverified` and `necro/runsCode` (the execution kinds, empty for
 *   an ordinary link) are always present in the result property bag; a
 *   finding whose link runs code also gets the tag `runs-code` and the
 *   `Runs code` label in its message, and its results come first.
 * - `necro/finalUrl` is `evidence.finalUrl` (null without a redirect), and
 *   the message says `Redirects to <url>.` when it is set.
 * - The message ends with the GitHub owner warning, the drift source and the
 *   missing-history sentence when they apply.
 * - `alive` findings are healthy links and produce no result.
 */

import type { NecroConfig } from "../config.js";
import type { Finding, Occurrence } from "../types.js";
import { VERDICT_SARIF_LEVEL, type ReasonCode, type SarifLevel, type Verdict } from "../verdicts.js";
import { sha256Hex } from "../sha256.js";
import { findingUrl, toPosixPath, toRelativeUri } from "./paths.js";
import { runsCodeOf, sortFindings } from "./order.js";
import { findingNotes, runsCodeLabel } from "./summary.js";

export const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
const TOOL_NAME = "Link Necromancer";
const FINGERPRINT_KEY = "necro/v1";

const RULE_DESCRIPTIONS: Record<Verdict, string> = {
  vampire: "The link's domain is buyable, changed owner, is parked, redirects to a hostile site, or the page was taken over.",
  ghost: "The linked resource is gone.",
  zombie: "The link answers 200 but the content is dead, moved to the home page, drifted, or the anchor is missing.",
  wanderer: "The link moved permanently and should be updated.",
  alive: "The link is healthy.",
  unknown: "The link could not be checked; it is not counted as dead.",
};

/** What each reason code means and what to do, in one or two sentences. */
export const RULE_HELP: Record<ReasonCode, string> = {
  "domain-available":
    "The link's domain is not registered, so anyone can buy it and serve any content at this URL. Remove the link or point it at an archived copy.",
  "domain-reregistered":
    "The domain changed owner after the link was added, so the page may now belong to someone else. Compare it with the archived copy and replace or remove the link.",
  parked:
    "The domain is parked or offered for sale and no longer hosts the original content. Replace the link with an archived copy or remove it.",
  "hostile-redirect":
    "The link redirects to an unrelated domain that looks parked or like a domain marketplace. Replace the link with an archived copy or remove it.",
  "page-hijacked":
    "The page now shows gambling, adult, pharmacy or payday-loan spam that its archived copy did not have, so someone else has taken it over. Replace the link with the archived copy or remove it; never point it at the live page.",
  "namespace-available":
    "The GitHub owner name in this link no longer exists and may be open to registration by someone else, though GitHub blocks reuse of some names and this was not verified. Point the link at the project's new home or an archived copy.",
  "http-404":
    "The server answers 404 Not Found for this URL. Update the link to the page's new location or to an archived copy.",
  "http-410":
    "The server answers 410 Gone, meaning the page was removed on purpose. Update the link to a replacement or an archived copy.",
  "dns-nxdomain":
    "The link's host name does not exist in DNS. Update the link to the site's current address or to an archived copy.",
  "connection-refused":
    "The host refuses connections, so nothing is served at this URL. Update the link or point it at an archived copy.",
  "soft-404":
    "The page answers 200 but shows the same content as a random missing path on the site, so it is an error page. Update the link to the page's new location or to an archived copy.",
  "redirect-to-root":
    "This deep link now redirects to the site's home page, so the linked page is gone. Find the page's new location or link to an archived copy.",
  "content-drift":
    "The page text has changed a lot since the link was added, so it may no longer say what the link refers to. Check the page and link to an archived copy if needed.",
  "fragment-missing":
    "The page loads but has no anchor for the link's #fragment, so readers land at the top of the page. Update the fragment to the section's current anchor or remove it.",
  "permanent-redirect":
    "The URL permanently redirects to another address on the same site. Update the link to the new address.",
  "https-upgrade":
    "The http:// URL redirects to the same address over https. Update the link to use https.",
  ok: "The link answers normally. No action is needed.",
  "http-403":
    "The server answered 403 Forbidden, which often means a bot wall, so the link was not judged. Check it in a browser if in doubt.",
  "http-429":
    "The server answered 429 Too Many Requests, so the link was not judged. Run the check again later.",
  "http-999":
    "The server answered 999, a status some sites use to block automated clients, so the link was not judged. Check it in a browser if in doubt.",
  "http-5xx":
    "The server answered with a 5xx error, which may be temporary, so the link was not judged. Run the check again later.",
  timeout:
    "The server did not answer in time, so the link was not judged. Run the check again later.",
  "tls-error":
    "The TLS connection failed, for example because of an invalid certificate, so the link was not judged. Check the site's certificate or the link's address.",
  skipped:
    "The link was not checked because of its scheme, a reserved or private address or an ignore rule, or because the site answered with a bot challenge page. No action is needed; check it in a browser if in doubt.",
};

interface SarifPhysicalLocation {
  artifactLocation: { uri: string; uriBaseId: string };
  region: { startLine: number; startColumn: number };
}

interface SarifRule {
  id: string;
  name: string;
  shortDescription: { text: string };
  fullDescription: { text: string };
  help: { text: string; markdown: string };
  defaultConfiguration: { level: SarifLevel };
  properties: { verdict: Verdict; reasonCode: ReasonCode };
}

interface SarifResult {
  ruleId: string;
  ruleIndex: number;
  level: SarifLevel;
  message: { text: string };
  locations: Array<{ physicalLocation: SarifPhysicalLocation }>;
  relatedLocations: Array<{ id: number; message: { text: string }; physicalLocation: SarifPhysicalLocation }>;
  partialFingerprints: Record<string, string>;
  properties: Record<string, unknown>;
}

/** The baseline fingerprint of node/baseline.ts, computed without node:crypto. */
function fingerprint(file: string, canonicalUrl: string, reasonCode: ReasonCode): string {
  return sha256Hex(`${file}\0${canonicalUrl}\0${reasonCode}`);
}

/** `NECRO-<VERDICT>-<REASON-CODE>`, upper case. */
export function ruleIdFor(verdict: Verdict, reasonCode: ReasonCode): string {
  return `NECRO-${verdict}-${reasonCode}`.toUpperCase();
}

export function formatSarif(findings: Finding[], _config?: NecroConfig): string {
  const rules: SarifRule[] = [];
  const ruleIndex = new Map<string, number>();
  const results: SarifResult[] = [];

  for (const finding of sortFindings(findings)) {
    if (finding.verdict === "alive") continue;
    if (finding.occurrences.length === 0) continue;

    const ruleId = ruleIdFor(finding.verdict, finding.reasonCode);
    let index = ruleIndex.get(ruleId);
    if (index === undefined) {
      index = rules.length;
      ruleIndex.set(ruleId, index);
      rules.push(makeRule(ruleId, finding.verdict, finding.reasonCode));
    }

    const level = VERDICT_SARIF_LEVEL[finding.verdict];
    const url = findingUrl(finding.canonicalUrl, finding.fragment);
    const label = runsCodeLabel(finding);
    const notes = findingNotes(finding);
    const finalUrl = finding.evidence.finalUrl;
    const redirect = finalUrl === undefined ? "" : ` Redirects to ${finalUrl}.`;
    const message = {
      text: `${label === undefined ? "" : `${label}. `}${finding.verdict}/${finding.reasonCode}: ${url} (confidence ${finding.confidence.toFixed(2)})${
        finding.unverified ? " [unverified]" : ""
      }${redirect}${notes.length > 0 ? ` ${notes.join(" ")}` : ""}`,
    };
    const kinds = runsCodeOf(finding);
    const properties: Record<string, unknown> = {
      verdict: finding.verdict,
      reasonCode: finding.reasonCode,
      confidence: finding.confidence,
      canonicalUrl: finding.canonicalUrl,
      fragment: finding.fragment ?? null,
      "necro/unverified": finding.unverified,
      "necro/runsCode": kinds,
      "necro/finalUrl": finalUrl ?? null,
    };
    if (kinds.length > 0) properties.tags = ["runs-code"];
    const related = finding.occurrences.map((o, i) => ({
      id: i,
      message: { text: o.url },
      physicalLocation: physicalLocation(o),
    }));

    for (const o of finding.occurrences) {
      results.push({
        ruleId,
        ruleIndex: index,
        level,
        message,
        locations: [{ physicalLocation: physicalLocation(o) }],
        relatedLocations: related,
        partialFingerprints: {
          [FINGERPRINT_KEY]: fingerprint(toPosixPath(o.file), finding.canonicalUrl, finding.reasonCode),
        },
        properties,
      });
    }
  }

  const log = {
    $schema: SARIF_SCHEMA,
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: TOOL_NAME, rules } },
        originalUriBaseIds: { "%SRCROOT%": { description: { text: "Scan root" } } },
        results,
      },
    ],
  };
  return `${JSON.stringify(log, null, 2)}\n`;
}

function makeRule(id: string, verdict: Verdict, reasonCode: ReasonCode): SarifRule {
  const help = RULE_HELP[reasonCode];
  return {
    id,
    name: `${verdict}/${reasonCode}`,
    shortDescription: { text: `${verdict}: ${reasonCode}` },
    fullDescription: { text: RULE_DESCRIPTIONS[verdict] },
    help: { text: help, markdown: `**${verdict}/${reasonCode}**: ${help}` },
    defaultConfiguration: { level: VERDICT_SARIF_LEVEL[verdict] },
    properties: { verdict, reasonCode },
  };
}

function physicalLocation(o: Occurrence): SarifPhysicalLocation {
  return {
    artifactLocation: { uri: toRelativeUri(o.file), uriBaseId: "%SRCROOT%" },
    region: { startLine: Math.max(1, o.line), startColumn: Math.max(1, o.col) },
  };
}
