import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeReport } from "../src/output.js";

function sink(): Writable & { text: () => string } {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  return Object.assign(stream, { text: () => Buffer.concat(chunks).toString("utf8") });
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "necro-output-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("writeReport", () => {
  it("writes to stdout when no file is given", async () => {
    const stdout = sink();
    await writeReport("report ü\n", { stdout });
    expect(stdout.text()).toBe("report ü\n");
  });

  it("rejects when stdout fails", async () => {
    const stdout = new Writable({
      write(_chunk, _encoding, callback) {
        callback(new Error("EPIPE"));
      },
    });
    stdout.on("error", () => undefined);
    await expect(writeReport("x", { stdout })).rejects.toThrow("EPIPE");
  });

  it("writes a new file and leaves no temp file behind", async () => {
    const stdout = sink();
    const file = join(dir, "report.json");
    await writeReport('{"a":1}\n', { file, stdout });
    expect(await readFile(file, "utf8")).toBe('{"a":1}\n');
    expect(await readdir(dir)).toEqual(["report.json"]);
    expect(stdout.text()).toBe("");
  });

  it("replaces an existing file", async () => {
    const file = join(dir, "report.md");
    await writeFile(file, "old content that is longer than the new one\n");
    await writeReport("new\n", { file, stdout: sink() });
    expect(await readFile(file, "utf8")).toBe("new\n");
    expect(await readdir(dir)).toEqual(["report.md"]);
  });

  it("leaves no partial file when the final rename fails", async () => {
    // A non-empty directory at the target makes the rename fail after the temp file is written.
    const target = join(dir, "taken");
    await mkdir(target);
    await writeFile(join(target, "keep.txt"), "keep");
    await expect(writeReport("data", { file: target, stdout: sink() })).rejects.toThrow();
    expect((await readdir(dir)).sort()).toEqual(["taken"]);
    expect(await readdir(target)).toEqual(["keep.txt"]);
  });

  it("fails without creating anything when the directory does not exist", async () => {
    const file = join(dir, "missing", "report.json");
    await expect(writeReport("data", { file, stdout: sink() })).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });

  it("writes bytes exactly, without colour or newline changes", async () => {
    const file = join(dir, "r.txt");
    const text = "a\r\nb\n\u001b[31mred\u001b[0m";
    await writeReport(text, { file, stdout: sink() });
    expect(await readFile(file, "utf8")).toBe(text);
  });
});
