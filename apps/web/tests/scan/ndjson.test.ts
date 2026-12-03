import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_LINE_BYTES, NdjsonDecoder, NdjsonError, readNdjson } from "../../lib/scan/ndjson";

const enc = new TextEncoder();

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const v of readNdjson(stream)) out.push(v);
  return out;
}

function splitAt(bytes: Uint8Array, cuts: number[]): Uint8Array[] {
  const points = [...new Set(cuts.map((c) => c % (bytes.length + 1)))].sort((a, b) => a - b);
  const chunks: Uint8Array[] = [];
  let prev = 0;
  for (const p of points) {
    chunks.push(bytes.slice(prev, p));
    prev = p;
  }
  chunks.push(bytes.slice(prev));
  return chunks;
}

describe("NDJSON reader", () => {
  it("property 21: any split of the bytes yields exactly the original events", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.jsonValue(), { maxLength: 12 }),
        fc.array(fc.nat(), { maxLength: 20 }),
        fc.boolean(),
        async (events, cuts, trailingNewline) => {
          const expected = events.map((e) => JSON.parse(JSON.stringify(e)) as unknown);
          const text =
            events.map((e) => JSON.stringify(e)).join("\n") + (trailingNewline ? "\n" : "");
          const chunks = splitAt(enc.encode(text), cuts);
          expect(await collect(streamOf(chunks))).toEqual(expected);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("ignores blank lines and CRLF endings", async () => {
    const text = '\n{"type":"done"}\r\n\n   \n{"a":1}\n\n';
    expect(await collect(streamOf([enc.encode(text)]))).toEqual([{ type: "done" }, { a: 1 }]);
  });

  it("handles a multi-byte character split across chunks", async () => {
    const bytes = enc.encode('{"t":"séance ✓"}\n');
    const chunks = [...bytes].map((b) => Uint8Array.of(b));
    expect(await collect(streamOf(chunks))).toEqual([{ t: "séance ✓" }]);
  });

  it("errors on a line over 4 MB, even before its newline arrives", () => {
    expect(MAX_LINE_BYTES).toBe(4 * 1024 * 1024);
    const d = new NdjsonDecoder();
    const big = new Uint8Array(1024 * 1024).fill(0x61);
    for (let i = 0; i < 4; i++) d.push(big);
    expect(() => d.push(Uint8Array.of(0x61))).toThrow(NdjsonError);
  });

  it("accepts a line of exactly 4 MB", () => {
    const d = new NdjsonDecoder();
    const s = `"${"a".repeat(MAX_LINE_BYTES - 2)}"`;
    expect(d.push(enc.encode(`${s}\n`))).toHaveLength(1);
  });

  it("errors on malformed JSON", async () => {
    await expect(collect(streamOf([enc.encode('{"a":\n')]))).rejects.toThrow(NdjsonError);
  });

  it("emits a final line without a trailing newline at end", () => {
    const d = new NdjsonDecoder();
    expect(d.push(enc.encode('{"a":1}\n{"b"'))).toEqual([{ a: 1 }]);
    expect(d.push(enc.encode(":2}"))).toEqual([]);
    expect(d.end()).toEqual([{ b: 2 }]);
  });
});
