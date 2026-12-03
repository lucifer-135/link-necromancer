/**
 * Stateless scan tokens and target tags (HMAC-SHA256), so check and séance
 * requests work across server instances. Server-only (uses node:crypto).
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export interface TokenPayload {
  v: 1;
  sid: string;
  o: string;
  r: string;
  sha: string;
  exp: number;
}

const MAX_TOKEN_CHARS = 2048;
const SIG_CHARS = 43; // 32 bytes in unpadded base64url
const TAG_BYTES = 16;
const TAG_CHARS = 22; // 16 bytes in unpadded base64url
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function hmac(key: Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

/**
 * Decodes unpadded base64url and returns undefined unless the input is the
 * canonical encoding of its bytes (Node ignores trailing bits, so two strings
 * could otherwise decode to the same bytes).
 */
function decodeCanonical(s: string, chars: number): Buffer | undefined {
  if (s.length !== chars || !BASE64URL.test(s)) return undefined;
  const bytes = Buffer.from(s, "base64url");
  return bytes.toString("base64url") === s ? bytes : undefined;
}

function isPayload(x: unknown): x is TokenPayload {
  if (typeof x !== "object" || x === null) return false;
  const p = x as Record<string, unknown>;
  return (
    p.v === 1 &&
    typeof p.sid === "string" &&
    typeof p.o === "string" &&
    typeof p.r === "string" &&
    typeof p.sha === "string" &&
    typeof p.exp === "number" &&
    Number.isFinite(p.exp)
  );
}

/** `base64url(json) + '.' + base64url(HMAC-SHA256(key, base64url(json)))`. */
export function signToken(p: TokenPayload, key: Buffer): string {
  const body = Buffer.from(
    JSON.stringify({ v: p.v, sid: p.sid, o: p.o, r: p.r, sha: p.sha, exp: p.exp }),
  ).toString("base64url");
  return `${body}.${hmac(key, body).toString("base64url")}`;
}

/** Returns the payload, `'bad'` for anything malformed or wrongly signed, or `'expired'` once `now >= exp`. */
export function verifyToken(t: string, key: Buffer, now: number): TokenPayload | "bad" | "expired" {
  if (t.length > MAX_TOKEN_CHARS) return "bad";
  const dot = t.indexOf(".");
  if (dot <= 0 || dot !== t.lastIndexOf(".")) return "bad";
  const body = t.slice(0, dot);
  if (!BASE64URL.test(body)) return "bad";
  const sig = decodeCanonical(t.slice(dot + 1), SIG_CHARS);
  if (!sig) return "bad";
  if (!timingSafeEqual(sig, hmac(key, body))) return "bad";

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return "bad";
  }
  if (!isPayload(payload)) return "bad";
  if (now >= payload.exp) return "expired";
  return { v: 1, sid: payload.sid, o: payload.o, r: payload.r, sha: payload.sha, exp: payload.exp };
}

function tagBytes(
  sid: string,
  key: string,
  url: string,
  linkedAt: string | undefined,
  tagKey: Buffer,
): Buffer {
  return hmac(tagKey, `tag\nv1\n${sid}\n${key}\n${url}\n${linkedAt ?? ""}`).subarray(0, TAG_BYTES);
}

/** First 16 bytes of `HMAC(tagKey, 'tag\nv1\n' + sid + '\n' + key + '\n' + url + '\n' + (linkedAt ?? ''))`, base64url. */
export function tagTarget(
  sid: string,
  key: string,
  url: string,
  linkedAt: string | undefined,
  tagKey: Buffer,
): string {
  return tagBytes(sid, key, url, linkedAt, tagKey).toString("base64url");
}

/** Constant-time tag check. */
export function verifyTag(
  sid: string,
  key: string,
  url: string,
  linkedAt: string | undefined,
  tag: string,
  tagKey: Buffer,
): boolean {
  const given = decodeCanonical(tag, TAG_CHARS);
  if (!given) return false;
  return timingSafeEqual(given, tagBytes(sid, key, url, linkedAt, tagKey));
}
