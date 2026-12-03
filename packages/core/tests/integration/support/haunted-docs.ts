/**
 * Helpers for the examples/haunted-docs tests: the file list and every link
 * in the folder, found both by core's extractor and by a plain URL pattern.
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { extractUrlsWithSkipped } from "../../../src/extract/index.js";
import { resolveConfig } from "../../../src/config.js";
import { makeMockBlameProvider } from "../../../src/ports/mocks/index.js";
import type { Occurrence } from "../../../src/types.js";
import { REPO_ROOT } from "./fixture-net.js";

export const HAUNTED_DOCS_DIR = path.join(REPO_ROOT, "examples", "haunted-docs");

/** POSIX paths of every file in the folder, relative to it, sorted. */
export function hauntedFiles(dir: string = HAUNTED_DOCS_DIR): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const entry of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) out.push(child);
    }
  };
  walk("");
  return out.sort();
}

export function readHaunted(file: string): string {
  return readFileSync(path.join(HAUNTED_DOCS_DIR, ...file.split("/")), "utf8");
}

/** Occurrences core extracts from every file, checked and skipped alike. */
export async function extractedOccurrences(): Promise<Occurrence[]> {
  const config = resolveConfig({});
  const blame = makeMockBlameProvider(null);
  const all: Occurrence[] = [];
  for (const file of hauntedFiles()) {
    const content = readFileSync(path.join(HAUNTED_DOCS_DIR, ...file.split("/")));
    const result = await extractUrlsWithSkipped(content, file, blame, config);
    all.push(...result.occurrences);
    for (const skipped of result.skipped) all.push(...skipped.occurrences);
  }
  return all;
}

/** Any http(s) URL in `text`, extractor or not, so nothing slips past the checks. */
export const RAW_URL = /\bhttps?:\/\/[^\s"'`<>()[\]{}|\\^]+/gi;

export interface RawLink {
  file: string;
  line: number;
  url: string;
  lineText: string;
}

export function rawLinks(file: string, text: string): RawLink[] {
  const out: RawLink[] = [];
  text.split(/\r\n|\r|\n/).forEach((lineText, i) => {
    for (const m of lineText.matchAll(RAW_URL)) {
      out.push({ file, line: i + 1, url: m[0].replace(/[.,;:!?]+$/, ""), lineText });
    }
  });
  return out;
}

export function allRawLinks(): RawLink[] {
  return hauntedFiles().flatMap((f) => rawLinks(f, readHaunted(f)));
}
