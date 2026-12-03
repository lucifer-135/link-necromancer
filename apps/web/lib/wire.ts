/**
 * JSON wire codec for core types. JSON turns `Date` into strings; the codec
 * revives exactly the core `Date` fields: `Occurrence.linkedAt` and
 * `Evidence.rdapRegistrationDate`.
 */

import type { Evidence, Finding, Occurrence, SeanceResult } from "@link-necromancer/core/pure";

export type Wire<T> = T extends Date
  ? string
  : T extends readonly (infer U)[]
    ? Wire<U>[]
    : T extends object
      ? { [K in keyof T]: Wire<T[K]> }
      : T;

export type WireFinding = Wire<Finding>;
export type WireOccurrence = Wire<Occurrence>;
export type WireEvidence = Wire<Evidence>;
export type WireSeanceResult = Wire<SeanceResult>;

export class WireDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WireDecodeError";
  }
}

/** The core finding key: `canonicalUrl + '#' + (fragment ?? '')`. */
export function findingKey(canonicalUrl: string, fragment: string | undefined): string {
  return `${canonicalUrl}#${fragment ?? ""}`;
}

function reviveDate(value: string, field: string): Date {
  const d = new Date(value);
  if (typeof value !== "string" || Number.isNaN(d.getTime()))
    throw new WireDecodeError(`${field} is not a date`);
  return d;
}

function encodeOccurrence(o: Occurrence): WireOccurrence {
  return { ...o, linkedAt: o.linkedAt?.toISOString() };
}

function encodeEvidence(e: Evidence): WireEvidence {
  const { rdapRegistrationDate, ...rest } = e;
  return rdapRegistrationDate === undefined
    ? rest
    : { ...rest, rdapRegistrationDate: rdapRegistrationDate.toISOString() };
}

export function encodeFinding(f: Finding): WireFinding {
  return {
    ...f,
    occurrences: f.occurrences.map(encodeOccurrence),
    evidence: encodeEvidence(f.evidence),
  };
}

export function decodeOccurrence(w: WireOccurrence): Occurrence {
  return {
    ...w,
    fragment: w.fragment ?? undefined,
    linkedAt:
      w.linkedAt === undefined || w.linkedAt === null
        ? undefined
        : reviveDate(w.linkedAt, "linkedAt"),
  };
}

function decodeEvidence(w: WireEvidence): Evidence {
  const { rdapRegistrationDate, ...rest } = w;
  return rdapRegistrationDate === undefined
    ? rest
    : { ...rest, rdapRegistrationDate: reviveDate(rdapRegistrationDate, "rdapRegistrationDate") };
}

export function decodeFinding(w: WireFinding): Finding {
  return {
    ...w,
    fragment: w.fragment ?? undefined,
    occurrences: w.occurrences.map(decodeOccurrence),
    evidence: decodeEvidence(w.evidence),
  };
}
