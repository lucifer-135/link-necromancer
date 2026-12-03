/**
 * Baseline: accept today's findings so CI fails only on new ones.
 *
 * A fingerprint is the SHA-256 of `${file}\0${canonicalUrl}\0${reasonCode}`
 * for one occurrence. The file is `{"version":1,"fingerprints":[...]}` with
 * sorted, unique, lowercase hex entries, LF line endings and a trailing
 * newline, so the same findings give byte-identical files on every OS.
 */

import { createHash } from "node:crypto";
import type { Finding } from "../types.js";
import type { ReasonCode, Verdict } from "../verdicts.js";
import { RepoError } from "./errors.js";

export const BASELINE_PATH = ".necromancer/baseline.json";

const BASELINED_VERDICTS: ReadonlySet<Verdict> = new Set(["vampire", "ghost", "zombie", "wanderer"]);
const FINGERPRINT = /^[0-9a-f]{64}$/;

export function fingerprint(file: string, canonicalUrl: string, reasonCode: ReasonCode): string {
  return createHash("sha256").update(`${file}\0${canonicalUrl}\0${reasonCode}`, "utf8").digest("hex");
}

/** Fingerprints of every occurrence of every vampire, ghost, zombie or wanderer finding. */
export function baselineFrom(findings: readonly Finding[]): Set<string> {
  const out = new Set<string>();
  for (const f of findings) {
    if (!BASELINED_VERDICTS.has(f.verdict)) continue;
    for (const o of f.occurrences) out.add(fingerprint(o.file, f.canonicalUrl, f.reasonCode));
  }
  return out;
}

export function serializeBaseline(fps: Iterable<string>): string {
  const sorted = [...new Set(fps)].sort();
  return `${JSON.stringify({ version: 1, fingerprints: sorted }, null, 2)}\n`;
}

/** Throws RepoError BAD_BASELINE unless `text` is a version 1 baseline. */
export function parseBaseline(text: string): Set<string> {
  let json: unknown;
  try {
    json = JSON.parse(text.startsWith("\uFEFF") ? text.slice(1) : text);
  } catch {
    throw new RepoError("baseline is not valid JSON", "BAD_BASELINE");
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw new RepoError("baseline must be a JSON object", "BAD_BASELINE");
  }
  const keys = Object.keys(json);
  const extra = keys.find((k) => k !== "version" && k !== "fingerprints");
  if (extra !== undefined) throw new RepoError("baseline has an unknown key", "BAD_BASELINE");
  const { version, fingerprints } = json as { version?: unknown; fingerprints?: unknown };
  if (version !== 1) throw new RepoError("baseline version must be 1", "BAD_BASELINE");
  if (!Array.isArray(fingerprints)) throw new RepoError("baseline fingerprints must be an array", "BAD_BASELINE");
  const out = new Set<string>();
  for (const fp of fingerprints) {
    if (typeof fp !== "string" || !FINGERPRINT.test(fp)) {
      throw new RepoError("baseline fingerprints must be 64 lowercase hex characters", "BAD_BASELINE");
    }
    out.add(fp);
  }
  return out;
}

/**
 * Hides each occurrence whose fingerprint is listed, and a finding once all
 * its occurrences are hidden. Returns new Finding objects; never mutates.
 */
export function applyBaseline(
  findings: readonly Finding[],
  fps: ReadonlySet<string>,
): { visible: Finding[]; hiddenOccurrences: number } {
  const visible: Finding[] = [];
  let hiddenOccurrences = 0;
  for (const f of findings) {
    const kept = f.occurrences.filter((o) => !fps.has(fingerprint(o.file, f.canonicalUrl, f.reasonCode)));
    hiddenOccurrences += f.occurrences.length - kept.length;
    if (kept.length > 0 || f.occurrences.length === 0) visible.push({ ...f, occurrences: kept });
  }
  return { visible, hiddenOccurrences };
}
