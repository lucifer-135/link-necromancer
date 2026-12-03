/** A fake runner environment for calling `main()` in-process. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ActionEnv {
  env: Record<string, string | undefined>;
  stdout: { write(s: string): boolean; lines(): string[] };
  outputs(): Record<string, string>;
  summary(): string;
  remove(): void;
}

/** Parses GITHUB_OUTPUT the way the runner does: `name<<DELIM`, value lines, `DELIM`. */
export function parseOutputFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z0-9_-]+)<<(.+)$/.exec(lines[i]!);
    if (!m) {
      if (lines[i] !== "") throw new Error(`unexpected GITHUB_OUTPUT line ${JSON.stringify(lines[i])}`);
      continue;
    }
    const value: string[] = [];
    let j = i + 1;
    for (; j < lines.length && lines[j] !== m[2]; j++) value.push(lines[j]!);
    if (j >= lines.length) throw new Error(`unterminated output ${m[1]}`);
    out[m[1]!] = value.join("\n");
    i = j;
  }
  return out;
}

export function actionEnv(over: Record<string, string | undefined>, event: unknown = {}): ActionEnv {
  const dir = mkdtempSync(join(tmpdir(), "necro-runner-"));
  const eventPath = join(dir, "event.json");
  const outputPath = join(dir, "output.txt");
  const summaryPath = join(dir, "summary.md");
  writeFileSync(eventPath, JSON.stringify(event));
  writeFileSync(outputPath, "");
  writeFileSync(summaryPath, "");
  let written = "";
  return {
    env: {
      INPUT_TOKEN: "ghs_test_token_123",
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_OUTPUT: outputPath,
      GITHUB_STEP_SUMMARY: summaryPath,
      GITHUB_REPOSITORY: "octo/repo",
      GITHUB_API_URL: "https://api.github.com",
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_RUN_ID: "77",
      ...over,
    },
    stdout: {
      write(s: string) {
        written += s;
        return true;
      },
      lines: () => written.split("\n").filter((l) => l !== ""),
    },
    outputs: () => parseOutputFile(readFileSync(outputPath, "utf8")),
    summary: () => readFileSync(summaryPath, "utf8"),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
