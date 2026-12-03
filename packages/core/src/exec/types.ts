/**
 * Types for the code-run detector: links whose target people execute or
 * install (unbreakable-links R7).
 */

export type ExecutionKind =
  | "pipe-to-shell"
  | "git-clone"
  | "package-install"
  | "script-src"
  | "workflow-uses";

/** Where the text passed to `findCodeRuns` came from. */
export type CodeRunContext = "shell-block" | "inline-code";

export interface CodeRunMatch {
  /** URL to check (synthesised for `uses:`, go module paths and `github:` specs). */
  url: string;
  /** Text as written; always equal to `text.slice(start, end)`. */
  rawUrl: string;
  /** UTF-16 offsets into the text passed in. */
  start: number;
  end: number;
  execution: ExecutionKind;
}
