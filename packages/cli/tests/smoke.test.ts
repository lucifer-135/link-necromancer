import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import * as core from "@link-necromancer/core";
import { run } from "../src/main.js";

function sink(): Writable & { text: () => string } {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  return Object.assign(stream, {
    text: () => Buffer.concat(chunks).toString("utf8"),
  });
}

describe("cli scaffold", () => {
  it("loads core from source", () => {
    expect(core).toBeTypeOf("object");
  });

  it("exports run() that resolves to an exit code", async () => {
    const stdout = sink();
    const stderr = sink();
    const code = await run([], { cwd: process.cwd(), env: {}, stdout, stderr });
    expect([0, 1, 2]).toContain(code);
  });
});
