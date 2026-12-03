/**
 * Byte helpers on plain Uint8Array, so the patch planner and the patch
 * report run in a browser. Node Buffers are Uint8Arrays and fit everywhere.
 */

const encoder = new TextEncoder();
// ignoreBOM keeps a leading U+FEFF in the text, as Buffer#toString does.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function encodeUtf8(text: string): Uint8Array {
  return encoder.encode(text);
}

/** UTF-8 text of `bytes`; invalid sequences become U+FFFD, as Buffer#toString does. */
export function decodeUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes);
}

/** One character per byte (ISO-8859-1), for ASCII-only tests on raw bytes. */
export function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += String.fromCharCode(b);
  return out;
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** True when `buf` holds `expected` starting at `start`. */
export function bytesAt(buf: Uint8Array, start: number, expected: Uint8Array): boolean {
  if (start < 0 || start + expected.length > buf.length) return false;
  for (let i = 0; i < expected.length; i++) if (buf[start + i] !== expected[i]) return false;
  return true;
}

/** Index of the last `first, second` byte pair starting at or before `from`, or -1. */
export function lastIndexOfPair(buf: Uint8Array, first: number, second: number, from: number): number {
  for (let i = Math.min(from, buf.length - 2); i >= 0; i--) {
    if (buf[i] === first && buf[i + 1] === second) return i;
  }
  return -1;
}
