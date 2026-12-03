import * as crypto from "node:crypto";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { signToken, tagTarget, verifyTag, verifyToken, type TokenPayload } from "../lib/scan-token";
import { deriveKeys } from "../lib/server-config";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

const keysA = deriveKeys("a".repeat(40));
const keysB = deriveKeys("b".repeat(40));
const NOW = 1_800_000_000_000;

const payloadArb: fc.Arbitrary<TokenPayload> = fc.record({
  v: fc.constant(1 as const),
  sid: fc.string({ minLength: 1, maxLength: 40 }),
  o: fc.string({ minLength: 1, maxLength: 39 }),
  r: fc.string({ minLength: 1, maxLength: 100 }),
  sha: fc.stringMatching(/^[0-9a-f]{40}$/),
  exp: fc.integer({ min: NOW + 1, max: NOW + 10_000_000 }),
});

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function mutateAt(s: string, i: number, pick: number): string {
  const alphabet = BASE64URL + ".";
  const choices = [...alphabet].filter((c) => c !== s[i]);
  return s.slice(0, i) + choices[pick % choices.length] + s.slice(i + 1);
}

describe("scan token", () => {
  it("property 14: round trip before expiry, expired after", () => {
    fc.assert(
      fc.property(payloadArb, (p) => {
        const t = signToken(p, keysA.token);
        expect(verifyToken(t, keysA.token, NOW)).toEqual(p);
        expect(verifyToken(t, keysA.token, p.exp)).toBe("expired");
        expect(verifyToken(t, keysA.token, p.exp + 1)).toBe("expired");
      }),
      { numRuns: 200 },
    );
  });

  it("property 14: changing any character of a token fails", () => {
    fc.assert(
      fc.property(payloadArb, fc.nat(), fc.nat(), (p, at, pick) => {
        const t = signToken(p, keysA.token);
        const i = at % t.length;
        const changed = mutateAt(t, i, pick);
        expect(verifyToken(changed, keysA.token, NOW)).toBe("bad");
      }),
      { numRuns: 500 },
    );
  });

  it("property 14: a token signed with another secret's key fails, and the tag key cannot verify a token", () => {
    fc.assert(
      fc.property(payloadArb, (p) => {
        const t = signToken(p, keysA.token);
        expect(verifyToken(t, keysB.token, NOW)).toBe("bad");
        expect(verifyToken(t, keysA.tag, NOW)).toBe("bad");
      }),
      { numRuns: 100 },
    );
  });

  it.each([
    ["empty", ""],
    ["no dot", "abc"],
    ["three parts", "a.b.c"],
    ["non base64url", "a+b.c/d"],
    ["huge", `${"A".repeat(5000)}.${"A".repeat(43)}`],
  ])("rejects a malformed token (%s)", (_l, t) => {
    expect(verifyToken(t, keysA.token, NOW)).toBe("bad");
  });

  it("rejects a correctly signed payload with the wrong shape", () => {
    const body = Buffer.from(JSON.stringify({ v: 2, sid: "x" })).toString("base64url");
    const sig = crypto.createHmac("sha256", keysA.token).update(body).digest("base64url");
    expect(verifyToken(`${body}.${sig}`, keysA.token, NOW)).toBe("bad");
  });
});

describe("target tags", () => {
  const sid = "scan-1";
  const tagArgs = fc.record({
    key: fc.string({ maxLength: 60 }),
    url: fc.webUrl(),
    linkedAt: fc.option(fc.constant("2019-03-12T10:00:00.000Z"), { nil: undefined }),
  });

  it("has the documented shape: first 16 bytes of the HMAC", () => {
    const tag = tagTarget(sid, "k", "https://e.example/", "2020-01-01T00:00:00.000Z", keysA.tag);
    const expected = crypto
      .createHmac("sha256", keysA.tag)
      .update("tag\nv1\nscan-1\nk\nhttps://e.example/\n2020-01-01T00:00:00.000Z")
      .digest()
      .subarray(0, 16)
      .toString("base64url");
    expect(tag).toBe(expected);
    expect(tagTarget(sid, "k", "https://e.example/", undefined, keysA.tag)).toBe(
      crypto
        .createHmac("sha256", keysA.tag)
        .update("tag\nv1\nscan-1\nk\nhttps://e.example/\n")
        .digest()
        .subarray(0, 16)
        .toString("base64url"),
    );
  });

  it("binds sid, key, URL and linkedAt", () => {
    fc.assert(
      fc.property(tagArgs, ({ key, url, linkedAt }) => {
        const tag = tagTarget(sid, key, url, linkedAt, keysA.tag);
        expect(verifyTag(sid, key, url, linkedAt, tag, keysA.tag)).toBe(true);
        expect(verifyTag("scan-2", key, url, linkedAt, tag, keysA.tag)).toBe(false);
        expect(verifyTag(sid, `${key}x`, url, linkedAt, tag, keysA.tag)).toBe(false);
        expect(verifyTag(sid, key, `${url}x`, linkedAt, tag, keysA.tag)).toBe(false);
        const otherDate = linkedAt === undefined ? "2019-03-12T10:00:00.000Z" : undefined;
        expect(verifyTag(sid, key, url, otherDate, tag, keysA.tag)).toBe(false);
        expect(verifyTag(sid, key, url, linkedAt, tag, keysB.tag)).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  it("property 14: changing any character of a tag fails", () => {
    fc.assert(
      fc.property(tagArgs, fc.nat(), fc.nat(), ({ key, url, linkedAt }, at, pick) => {
        const tag = tagTarget(sid, key, url, linkedAt, keysA.tag);
        const i = at % tag.length;
        expect(verifyTag(sid, key, url, linkedAt, mutateAt(tag, i, pick), keysA.tag)).toBe(false);
      }),
      { numRuns: 500 },
    );
  });

  it("a tag never verifies as a token", () => {
    const tag = tagTarget(sid, "k", "https://e.example/", undefined, keysA.tag);
    expect(verifyToken(tag, keysA.token, NOW)).toBe("bad");
  });

  it("compares tags in constant time", () => {
    const spy = vi.mocked(crypto.timingSafeEqual);
    spy.mockClear();
    const tag = tagTarget(sid, "k", "https://e.example/", undefined, keysA.tag);
    expect(verifyTag(sid, "k", "https://e.example/", undefined, tag, keysA.tag)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed tags without comparing", () => {
    for (const bad of ["", "short", "x".repeat(200), "A".repeat(21) + "+"]) {
      expect(verifyTag(sid, "k", "https://e.example/", undefined, bad, keysA.tag)).toBe(false);
    }
  });
});
