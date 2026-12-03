import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as core from "@link-necromancer/core";
import { checkCommand } from "../../src/commands/check.js";
import { createContext } from "../../src/commands/prepare.js";
import { LOREM, fakePorts, harness, html, noNetworkPorts, removeDir, tempDir, writeFiles } from "../helpers.js";

vi.mock("@link-necromancer/core", async (importOriginal) => {
  const original = await importOriginal<typeof import("@link-necromancer/core")>();
  return {
    ...original,
    checkUrls: vi.fn(original.checkUrls),
    resurrect: vi.fn(original.resurrect),
  };
});

const ALIVE = "https://docs.acme-tools.dev/guide";
const GONE = "https://docs.acme-tools.dev/old";
const HTTP = "http://docs.acme-tools.dev/guide";
const pages = { [ALIVE]: html("Guide", LOREM), [HTTP]: { status: 301, headers: { location: ALIVE } } };

let root: string;
beforeEach(async () => {
  root = await tempDir();
});
afterEach(async () => {
  vi.mocked(core.checkUrls).mockClear();
  vi.mocked(core.resurrect).mockClear();
  await removeDir(root);
});

async function runCheck(url: string, linkedAt?: Date, ports = fakePorts({ pages })) {
  const h = harness(root, ports);
  const ctx = await createContext(h.deps);
  const code = await checkCommand({ name: "check", url, ...(linkedAt ? { linkedAt } : {}) }, ctx);
  return { code, out: h.stdout.text(), err: h.stderr.text() };
}

describe("check", () => {
  it("passes linkedAt to checkUrls with the config's check options", async () => {
    await writeFiles(root, { "necromancer.config.json": JSON.stringify({ timeoutMs: 5000, ignoreUrls: ["https://x.dev/*"] }) });
    const when = new Date("2021-06-01T00:00:00Z");
    await runCheck(ALIVE, when);
    const [targets, options] = vi.mocked(core.checkUrls).mock.calls[0]!;
    expect(targets).toEqual([{ url: ALIVE, linkedAt: when }]);
    expect(options).toMatchObject({ timeoutMs: 5000, ignoreUrls: ["https://x.dev/*"] });
  });

  it("skips resurrect for alive findings", async () => {
    const { code, out } = await runCheck(ALIVE);
    expect(code).toBe(0);
    expect(out).toContain("alive/ok");
    expect(vi.mocked(core.resurrect)).not.toHaveBeenCalled();
  });

  it("calls resurrect for a decided problem and prints the candidates", async () => {
    const { out } = await runCheck(HTTP);
    expect(out).toContain("wanderer/https-upgrade");
    expect(vi.mocked(core.resurrect)).toHaveBeenCalledTimes(1);
    expect(out).toContain(`1. ${ALIVE}`);
  });

  it("prints unknown/skipped for a non-http URL without any request", async () => {
    const ports = noNetworkPorts();
    const { code, out } = await runCheck("ftp://files.acme-tools.dev/a.txt", undefined, ports);
    expect(out).toContain("unknown/skipped");
    expect(code).toBe(0);
    expect(ports.requests).toEqual([]);
    expect(vi.mocked(core.resurrect)).not.toHaveBeenCalled();
  });

  it("exit code follows shouldFail([finding])", async () => {
    expect((await runCheck(GONE)).code).toBe(0);
    await writeFiles(root, { "necromancer.config.json": JSON.stringify({ failOn: "ghost" }) });
    const { code, out } = await runCheck(GONE);
    expect(out).toContain("ghost/http-404");
    expect(code).toBe(1);
  });
});
