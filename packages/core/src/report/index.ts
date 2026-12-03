/**
 * Report formatters: JSON, SARIF 2.1.0, Markdown and unified diff patch,
 * plus the `formatReport` dispatcher and the `shouldFail` CI signal.
 * All formatters are synchronous and perform no network access. Nothing
 * here uses a Node built-in, so `@link-necromancer/core/pure` exports them
 * for the browser (web-graveyard core change 2).
 */

import { NecroError, type NecroConfig, type ReportFormat } from "../config.js";
import type { Finding } from "../types.js";
import { formatJson } from "./json.js";
import { formatMarkdown } from "./markdown.js";
import { formatPatch } from "./patch.js";
import { formatSarif } from "./sarif.js";

export { formatJson, toJsonFinding } from "./json.js";
export type { JsonFinding, JsonOccurrence } from "./json.js";
export { formatSarif, ruleIdFor, SARIF_SCHEMA } from "./sarif.js";
export { formatMarkdown } from "./markdown.js";
export { formatPatch } from "./patch.js";
export { shouldFail } from "./should-fail.js";
export { toPosixPath } from "./paths.js";

/**
 * Format findings into a report string. `fileContents` (POSIX path -> raw
 * bytes; a Buffer fits) is required for 'patch'; without it this throws NecroError
 * 'UNSUPPORTED_FORMAT'. Other formats ignore it.
 */
export function formatReport(
  findings: Finding[],
  format: ReportFormat,
  config: NecroConfig,
  fileContents?: ReadonlyMap<string, Uint8Array>,
): string {
  switch (format) {
    case "json":
      return formatJson(findings, config);
    case "sarif":
      return formatSarif(findings, config);
    case "markdown":
      return formatMarkdown(findings, config);
    case "patch":
      return formatPatch(findings, config, fileContents);
    default:
      throw new NecroError(`Unsupported report format: ${String(format)}`, "UNSUPPORTED_FORMAT");
  }
}
