/** A Runner that records every call, for mode tests. */

import type { AnnotationLoc, Runner } from "../../src/runner/commands.js";

export interface FakeRunner extends Runner {
  log: Array<{ kind: string; msg: string; loc?: AnnotationLoc }>;
  outputs: Record<string, string>;
  summary: string[];
  of(kind: string): string[];
}

export function fakeRunner(): FakeRunner {
  const log: FakeRunner["log"] = [];
  const outputs: Record<string, string> = {};
  const summary: string[] = [];
  const add = (kind: string) => (msg: string, loc?: AnnotationLoc) => {
    log.push(loc ? { kind, msg, loc } : { kind, msg });
  };
  return {
    log,
    outputs,
    summary,
    of: (kind) => log.filter((l) => l.kind === kind).map((l) => l.msg),
    debug: add("debug"),
    info: add("info"),
    untrusted: (lines) => {
      for (const l of lines) log.push({ kind: "untrusted", msg: l });
    },
    notice: add("notice"),
    warning: add("warning"),
    error: add("error"),
    mask: add("mask"),
    setOutput: (name, value) => {
      outputs[name] = value;
    },
    appendSummary: (md) => {
      summary.push(md);
    },
  };
}
