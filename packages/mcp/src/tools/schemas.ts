/**
 * Input and output JSON Schemas for the four tools (requirements R1.2, R10.1).
 *
 * The low-level SDK `Server` takes JSON Schema literals, so no schema library
 * is needed. `validate.ts` enforces the input schemas plus the semantic rules;
 * the SDK client checks results against the output schemas.
 */
import type { ExecutionKind, FixSource, ReasonCode, Verdict } from "@link-necromancer/core/pure";
import { ERROR_CODES } from "../errors.js";

export const TOOL_NAMES = ["check_link", "resurrect_link", "seance", "scan_path"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export const MAX_URL_INPUT = 2048;
export const MAX_DATE_INPUT = 40;
export const MAX_PATH_INPUT = 4096;
export const MAX_REF_INPUT = 200;

// Records keyed by the core unions, so a missing or extra value is a compile error.
const VERDICT_SET: Record<Verdict, true> = {
  vampire: true,
  ghost: true,
  zombie: true,
  wanderer: true,
  alive: true,
  unknown: true,
};
const REASON_CODE_SET: Record<ReasonCode, true> = {
  "domain-available": true,
  "domain-reregistered": true,
  parked: true,
  "hostile-redirect": true,
  "page-hijacked": true,
  "namespace-available": true,
  "http-404": true,
  "http-410": true,
  "dns-nxdomain": true,
  "connection-refused": true,
  "soft-404": true,
  "redirect-to-root": true,
  "content-drift": true,
  "fragment-missing": true,
  "permanent-redirect": true,
  "https-upgrade": true,
  ok: true,
  "http-403": true,
  "http-429": true,
  "http-999": true,
  "http-5xx": true,
  timeout: true,
  "tls-error": true,
  skipped: true,
};
const FIX_SOURCE_SET: Record<FixSource, true> = {
  "live-redirect": true,
  "archived-redirect": true,
  "github-rename": true,
  "github-move": true,
  sitemap: true,
  "snapshot-pin": true,
  unlink: true,
};

export const VERDICTS = Object.keys(VERDICT_SET) as Verdict[];
export const REASON_CODES = Object.keys(REASON_CODE_SET) as ReasonCode[];
export const FIX_SOURCES = Object.keys(FIX_SOURCE_SET) as FixSource[];
const EXECUTION_KIND_SET: Record<ExecutionKind, true> = {
  "pipe-to-shell": true,
  "git-clone": true,
  "package-install": true,
  "script-src": true,
  "workflow-uses": true,
};
export const EXECUTION_KINDS = Object.keys(EXECUTION_KIND_SET) as ExecutionKind[];
export const SKIP_REASONS = [
  "outside-workspace",
  "symlink",
  "symlinked-directory",
  "unsupported-type",
  "too-large",
  "binary",
  "unreadable",
] as const;

/** JSON Schema object as the SDK expects it for `inputSchema` and `outputSchema`. */
export interface ObjectSchema {
  [key: string]: unknown;
  type: "object";
  properties: Record<string, object>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface StringPropertySchema {
  type: "string";
  minLength?: number;
  maxLength: number;
  description: string;
}

export interface InputSchema extends ObjectSchema {
  properties: Record<string, StringPropertySchema>;
  required: string[];
  additionalProperties: false;
}

const urlProperty: StringPropertySchema = {
  type: "string",
  minLength: 1,
  maxLength: MAX_URL_INPUT,
  description: "Absolute http or https URL, without user name or password.",
};

const linkInput: InputSchema = {
  type: "object",
  properties: {
    url: urlProperty,
    linked_at: {
      type: "string",
      maxLength: MAX_DATE_INPUT,
      description:
        "When the link was added, as an ISO 8601 date or date-time with offset (for example 2021-03-04). Enables the re-registration check and the séance.",
    },
  },
  required: ["url"],
  additionalProperties: false,
};

export const INPUT_SCHEMAS: Readonly<Record<ToolName, InputSchema>> = Object.freeze({
  check_link: linkInput,
  resurrect_link: linkInput,
  seance: {
    type: "object",
    properties: {
      url: urlProperty,
      date: {
        type: "string",
        maxLength: MAX_DATE_INPUT,
        description:
          "Compare with the Wayback capture nearest to this ISO 8601 date or date-time with offset.",
      },
    },
    required: ["url", "date"],
    additionalProperties: false,
  },
  scan_path: {
    type: "object",
    properties: {
      path: {
        type: "string",
        minLength: 1,
        maxLength: MAX_PATH_INPUT,
        description: "File or directory inside the workspace root, relative to it or absolute.",
      },
      changed_since: {
        type: "string",
        maxLength: MAX_REF_INPUT,
        description:
          "Git ref; only lines added or changed since this commit, plus untracked files, are checked.",
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
});

const urlOut = { type: "string", maxLength: 2048 };
const isoOut = { type: "string", maxLength: 40 };
const unit = { type: "number", minimum: 0, maximum: 1 };
const count = { type: "integer", minimum: 0 };
const httpStatus = { type: "integer", minimum: 0, maximum: 999 };

const evidenceSchema = {
  type: "object",
  properties: {
    summary: { type: "string", maxLength: 300 },
    httpStatus,
    redirectChain: {
      type: "array",
      maxItems: 10,
      items: {
        type: "object",
        properties: { url: urlOut, status: httpStatus },
        required: ["url", "status"],
        additionalProperties: false,
      },
    },
    dnsResult: { type: "string", enum: ["resolved", "nxdomain"] },
    rdapRegistrationDate: isoOut,
    ssrfRejected: { type: "boolean" },
    parkingNs: { type: "boolean" },
    pageSignatureMatch: { type: "boolean" },
    softProbeStatus: httpStatus,
    softProbeSimilarity: unit,
    seance: {
      type: "object",
      properties: {
        drift: unit,
        snapshotTimestamp: { type: "string", maxLength: 14 },
        snapshotUrl: urlOut,
      },
      required: ["drift", "snapshotTimestamp", "snapshotUrl"],
      additionalProperties: false,
    },
    hijack: {
      type: "object",
      properties: {
        category: { type: "string", enum: ["gambling", "adult", "pharmacy", "payday-loans"] },
        terms: { type: "array", maxItems: 5, items: { type: "string", minLength: 1, maxLength: 40 } },
      },
      required: ["category", "terms"],
      additionalProperties: false,
    },
  },
  required: ["summary"],
  additionalProperties: false,
};

const verdictSchema = { type: "string", enum: VERDICTS };
const archiveHistory = { type: "string", enum: ["captured", "never-captured"] };
const reasonSchema = { type: "string", enum: REASON_CODES };

const linkReportSchema = {
  type: "object",
  properties: {
    url: urlOut,
    canonicalUrl: urlOut,
    fragment: { type: "string", maxLength: 2048 },
    verdict: verdictSchema,
    reasonCode: reasonSchema,
    confidence: unit,
    unverified: { type: "boolean" },
    dead: { type: "boolean" },
    archiveHistory,
    evidence: evidenceSchema,
  },
  required: [
    "url",
    "canonicalUrl",
    "verdict",
    "reasonCode",
    "confidence",
    "unverified",
    "dead",
    "evidence",
  ],
  additionalProperties: false,
};

const fixReportSchema = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["replace", "unlink"] },
    url: urlOut,
    source: { type: "string", enum: FIX_SOURCES },
    confidence: unit,
    autoApply: { type: "boolean" },
    archived: { type: "boolean" },
    snapshotDate: isoOut,
  },
  required: ["action", "source", "confidence", "autoApply", "archived"],
  additionalProperties: false,
};

const untrustedTextSchema = {
  type: "object",
  properties: {
    untrusted: { type: "boolean", const: true },
    source: urlOut,
    text: { type: "string", maxLength: 2000 },
    truncated: { type: "boolean" },
    redactions: count,
  },
  required: ["untrusted", "source", "text", "truncated", "redactions"],
  additionalProperties: false,
};

const scanFindingSchema = {
  type: "object",
  properties: {
    canonicalUrl: urlOut,
    fragment: { type: "string", maxLength: 2048 },
    verdict: verdictSchema,
    reasonCode: reasonSchema,
    confidence: unit,
    unverified: { type: "boolean" },
    runsCode: {
      type: "array",
      minItems: 1,
      maxItems: EXECUTION_KINDS.length,
      uniqueItems: true,
      items: { type: "string", enum: EXECUTION_KINDS },
    },
    runsCodeLabel: { type: "string", maxLength: 200 },
    archiveHistory,
    summary: { type: "string", maxLength: 300 },
    occurrenceCount: count,
    occurrences: {
      type: "array",
      maxItems: 5,
      items: {
        type: "object",
        properties: { file: { type: "string", maxLength: 512 }, line: count, col: count },
        required: ["file", "line", "col"],
        additionalProperties: false,
      },
    },
  },
  required: [
    "canonicalUrl",
    "verdict",
    "reasonCode",
    "confidence",
    "unverified",
    "summary",
    "occurrenceCount",
    "occurrences",
  ],
  additionalProperties: false,
};

const SUCCESS_SCHEMAS: Record<ToolName, ObjectSchema & { required: string[] }> = {
  check_link: {
    type: "object",
    properties: { link: linkReportSchema, droppedUrls: count, truncated: { type: "boolean" } },
    required: ["link", "droppedUrls"],
    additionalProperties: false,
  },
  resurrect_link: {
    type: "object",
    properties: {
      link: linkReportSchema,
      best: { anyOf: [fixReportSchema, { type: "null" }] },
      alternatives: { type: "array", maxItems: 5, items: fixReportSchema },
      droppedUrls: count,
      truncated: { type: "boolean" },
    },
    required: ["link", "best", "alternatives", "droppedUrls"],
    additionalProperties: false,
  },
  seance: {
    type: "object",
    properties: {
      link: linkReportSchema,
      ran: { type: "boolean" },
      reason: { type: "string", enum: ["live-not-ok", "no-capture"] },
      drift: unit,
      driftThreshold: unit,
      drifted: { type: "boolean" },
      snapshotTimestamp: { type: "string", maxLength: 14 },
      snapshotUrl: urlOut,
      diff: untrustedTextSchema,
      truncated: { type: "boolean" },
      droppedUrls: count,
    },
    required: ["link", "ran", "driftThreshold", "truncated", "droppedUrls"],
    additionalProperties: false,
  },
  scan_path: {
    type: "object",
    properties: {
      path: { type: "string", maxLength: 512 },
      changedSince: { type: "string", maxLength: MAX_REF_INPUT },
      filesScanned: count,
      uniqueUrls: count,
      counts: {
        type: "object",
        properties: Object.fromEntries(VERDICTS.map((v) => [v, count])),
        required: VERDICTS,
        additionalProperties: false,
      },
      skippedSeanceCount: count,
      skippedFiles: {
        type: "object",
        properties: Object.fromEntries(SKIP_REASONS.map((r) => [r, count])),
        additionalProperties: false,
      },
      findings: { type: "array", maxItems: 100, items: scanFindingSchema },
      truncated: { type: "boolean" },
      omittedFindings: count,
      droppedUrls: count,
    },
    required: [
      "path",
      "filesScanned",
      "uniqueUrls",
      "counts",
      "skippedSeanceCount",
      "skippedFiles",
      "findings",
      "truncated",
      "omittedFindings",
      "droppedUrls",
    ],
    additionalProperties: false,
  },
};

const errorSchema = {
  type: "object",
  properties: {
    code: { type: "string", enum: [...ERROR_CODES] },
    message: { type: "string", maxLength: 300 },
  },
  required: ["code", "message"],
  additionalProperties: false,
};

/**
 * Adds the error form `{ error: { code, message } }` that tool errors carry in
 * `structuredContent` (R10.4). Clients that check `structuredContent` against
 * the output schema, as the SDK client does, then accept error results too.
 * A result is either the success form (without `error`) or `error` alone.
 */
function withErrorForm(schema: ObjectSchema & { required: string[] }): ObjectSchema {
  const { required, ...rest } = schema;
  return {
    ...rest,
    properties: { ...schema.properties, error: errorSchema },
    oneOf: [
      { required, not: { required: ["error"] } },
      { required: ["error"], maxProperties: 1 },
    ],
  };
}

export const OUTPUT_SCHEMAS: Readonly<Record<ToolName, ObjectSchema>> = Object.freeze({
  check_link: withErrorForm(SUCCESS_SCHEMAS.check_link),
  resurrect_link: withErrorForm(SUCCESS_SCHEMAS.resurrect_link),
  seance: withErrorForm(SUCCESS_SCHEMAS.seance),
  scan_path: withErrorForm(SUCCESS_SCHEMAS.scan_path),
});

export interface ToolDefinition {
  name: ToolName;
  title: string;
  description: string;
  inputSchema: InputSchema;
  outputSchema: ObjectSchema;
  annotations: {
    title: string;
    readOnlyHint: true;
    openWorldHint: true;
    destructiveHint: false;
    idempotentHint: true;
  };
}

const DESCRIPTIONS: Record<ToolName, { title: string; description: string }> = {
  check_link: {
    title: "Check link",
    description:
      "Check one http(s) URL before citing or writing it. Returns the verdict (alive, wanderer, ghost, zombie, vampire or unknown), reason code, confidence and evidence.",
  },
  resurrect_link: {
    title: "Resurrect link",
    description:
      "Check a URL and, if it is broken, hijacked or moved, return the best replacement and up to 5 alternatives, including archived snapshots.",
  },
  seance: {
    title: "Séance",
    description:
      "Compare the live page with its Wayback Machine capture nearest to a date. Returns the drift score and a short, sanitized diff.",
  },
  scan_path: {
    title: "Scan path",
    description:
      "Scan a file or directory in the workspace for broken, hijacked or moved links. With changed_since, only lines changed since that Git ref are checked. A directory scan reads only Markdown, HTML, text and package.json files and does not count the others as skipped.",
  },
};

export const TOOLS: readonly ToolDefinition[] = Object.freeze(
  TOOL_NAMES.map((name) => ({
    name,
    title: DESCRIPTIONS[name].title,
    description: DESCRIPTIONS[name].description,
    inputSchema: INPUT_SCHEMAS[name],
    outputSchema: OUTPUT_SCHEMAS[name],
    annotations: {
      title: DESCRIPTIONS[name].title,
      readOnlyHint: true,
      openWorldHint: true,
      destructiveHint: false,
      idempotentHint: true,
    } as const,
  })),
);
