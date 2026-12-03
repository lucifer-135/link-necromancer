/**
 * Newline-delimited JSON reader for the /api/check stream. Buffers partial
 * lines across chunks, ignores blank lines, and rejects any line over 4 MB.
 */

export const MAX_LINE_BYTES = 4 * 1024 * 1024;
const NEWLINE = 0x0a;

export class NdjsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NdjsonError";
  }
}

/** Incremental decoder: push byte chunks, get back the values of every completed line. */
export class NdjsonDecoder {
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  private readonly decoder = new TextDecoder();

  constructor(private readonly maxLineBytes = MAX_LINE_BYTES) {}

  push(chunk: Uint8Array): unknown[] {
    const out: unknown[] = [];
    let start = 0;
    for (let nl = chunk.indexOf(NEWLINE, start); nl !== -1; nl = chunk.indexOf(NEWLINE, start)) {
      this.append(chunk.subarray(start, nl));
      this.flushLine(out);
      start = nl + 1;
    }
    if (start < chunk.length) this.append(chunk.subarray(start));
    return out;
  }

  /** Call once the stream has ended; returns the value of a final line without a newline. */
  end(): unknown[] {
    const out: unknown[] = [];
    this.flushLine(out);
    return out;
  }

  private append(part: Uint8Array): void {
    if (part.length === 0) return;
    this.pendingBytes += part.length;
    if (this.pendingBytes > this.maxLineBytes)
      throw new NdjsonError("A line in the response is over 4 MB.");
    // Copy: the caller may reuse the chunk buffer.
    this.pending.push(part.slice());
  }

  private flushLine(out: unknown[]): void {
    if (this.pendingBytes === 0) return;
    const line = new Uint8Array(this.pendingBytes);
    let at = 0;
    for (const p of this.pending) {
      line.set(p, at);
      at += p.length;
    }
    this.pending = [];
    this.pendingBytes = 0;
    const text = this.decoder.decode(line).trim();
    if (text === "") return;
    try {
      out.push(JSON.parse(text));
    } catch {
      throw new NdjsonError("A line in the response is not valid JSON.");
    }
  }
}

/** Yields one parsed value per non-blank line of the stream. */
export async function* readNdjson(
  stream: ReadableStream<Uint8Array>,
  maxLineBytes = MAX_LINE_BYTES,
): AsyncGenerator<unknown, void, undefined> {
  const decoder = new NdjsonDecoder(maxLineBytes);
  const reader = stream.getReader();
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const v of decoder.push(value)) yield v;
    }
    finished = true;
    for (const v of decoder.end()) yield v;
  } finally {
    // Stop the underlying request when the reader fails or the consumer stops early.
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
