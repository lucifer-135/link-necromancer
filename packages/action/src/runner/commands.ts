/**
 * GitHub Actions runner protocol without `@actions/core`: workflow commands
 * on stdout, outputs through `GITHUB_OUTPUT` and the job summary through
 * `GITHUB_STEP_SUMMARY`.
 *
 * Every command message is escaped, so data cannot end a command line and
 * start a new one. Untrusted text is logged inside a `::stop-commands::`
 * block whose token is a fresh UUID per call, so scanned text cannot guess
 * it and resume command processing.
 */

import { randomUUID as nodeRandomUUID } from "node:crypto";

/** `%` → `%25`, CR → `%0D`, LF → `%0A`. */
export function escapeData(s: string): string {
  return s.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

/** escapeData plus `:` → `%3A` and `,` → `%2C`, for command properties. */
export function escapeProperty(s: string): string {
  return escapeData(s).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

export interface AnnotationLoc {
  file: string;
  line: number;
  title?: string;
}

export interface Runner {
  debug(msg: string): void;
  /** Trusted text only; use `untrusted` for anything from scanned files, pages or the event payload. */
  info(msg: string): void;
  untrusted(lines: readonly string[]): void;
  notice(msg: string, loc?: AnnotationLoc): void;
  warning(msg: string, loc?: AnnotationLoc): void;
  error(msg: string, loc?: AnnotationLoc): void;
  mask(secret: string): void;
  setOutput(name: string, value: string): void;
  appendSummary(markdown: string): void;
}

export interface RunnerIo {
  /** Writes one complete line (the string ends with `\n`) to stdout. */
  write(line: string): void;
  appendFile(path: string, data: string): void;
  /** Injected in tests; defaults to `crypto.randomUUID`. */
  randomUUID?: () => string;
}

const OUTPUT_NAME = /^[A-Za-z0-9_-]+$/;

export function createRunner(env: Readonly<Record<string, string | undefined>>, io: RunnerIo): Runner {
  const uuid = io.randomUUID ?? nodeRandomUUID;
  const line = (text: string): void => io.write(`${text}\n`);

  const annotate = (kind: "notice" | "warning" | "error", msg: string, loc?: AnnotationLoc): void => {
    const props: string[] = [];
    if (loc) {
      props.push(`file=${escapeProperty(loc.file)}`);
      if (Number.isInteger(loc.line) && loc.line > 0) props.push(`line=${loc.line}`);
      if (loc.title !== undefined) props.push(`title=${escapeProperty(loc.title)}`);
    }
    line(`::${kind}${props.length > 0 ? ` ${props.join(",")}` : ""}::${escapeData(msg)}`);
  };

  const requireFile = (name: "GITHUB_OUTPUT" | "GITHUB_STEP_SUMMARY"): string => {
    const path = env[name];
    if (path === undefined || path === "") throw new Error(`${name} is not set; is this running in GitHub Actions?`);
    return path;
  };

  return {
    debug: (msg) => line(`::debug::${escapeData(msg)}`),
    info: (msg) => line(msg),
    untrusted(lines) {
      const token = uuid();
      line(`::stop-commands::${token}`);
      for (const entry of lines) for (const part of entry.split(/\r\n|\r|\n/)) line(part);
      line(`::${token}::`);
    },
    notice: (msg, loc) => annotate("notice", msg, loc),
    warning: (msg, loc) => annotate("warning", msg, loc),
    error: (msg, loc) => annotate("error", msg, loc),
    mask(secret) {
      if (secret !== "") line(`::add-mask::${escapeData(secret)}`);
    },
    setOutput(name, value) {
      if (!OUTPUT_NAME.test(name)) throw new Error(`Invalid output name ${JSON.stringify(name)}`);
      const path = requireFile("GITHUB_OUTPUT");
      const delimiter = `ghadelimiter_${uuid()}`;
      if (value.includes(delimiter)) {
        throw new Error(`Output ${name} contains its delimiter; refusing to write it`);
      }
      io.appendFile(path, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
    },
    appendSummary(markdown) {
      const path = requireFile("GITHUB_STEP_SUMMARY");
      io.appendFile(path, markdown.endsWith("\n") ? markdown : `${markdown}\n`);
    },
  };
}
