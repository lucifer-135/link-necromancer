/**
 * The built server as a child process (requirements R1.3, R1.6): stdout
 * carries only JSON-RPC, and the process exits with code 0 within 2 seconds
 * of stdin closing. Needs `pnpm build` first; skipped when dist/ is missing.
 * Makes no network request.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ENTRY = fileURLToPath(new URL("../../dist/server.js", import.meta.url));

function send(child: ReturnType<typeof spawn>, message: object): void {
  child.stdin!.write(`${JSON.stringify(message)}\n`);
}

describe.skipIf(!fs.existsSync(ENTRY))("stdio process", () => {
  it("speaks JSON-RPC on stdout only and exits 0 within 2 s of stdin closing", async () => {
    const token = "ghp_processtestvalue0123456789abcdefghij";
    const child = spawn(process.execPath, [ENTRY], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, GITHUB_TOKEN: token, NECRO_WORKSPACE_ROOT: "" },
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout!.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr!.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    const lines = (): string[] => stdout.split("\n").filter((l) => l.trim() !== "");
    const waitFor = async (n: number): Promise<void> => {
      const end = Date.now() + 15_000;
      while (lines().length < n) {
        if (Date.now() > end) throw new Error(`timed out waiting for ${n} messages; got ${stdout}`);
        await new Promise((r) => setTimeout(r, 20));
      }
    };

    send(child, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
    });
    await waitFor(1);
    send(child, { jsonrpc: "2.0", method: "notifications/initialized" });
    send(child, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    send(child, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "check_link", arguments: { url: "ftp://x" } } });
    await waitFor(3);

    const messages = lines().map((l) => JSON.parse(l) as { jsonrpc: string; id?: number; result?: unknown });
    for (const m of messages) expect(m.jsonrpc).toBe("2.0");
    const list = messages.find((m) => m.id === 2)!.result as { tools: Array<{ name: string }> };
    expect(list.tools.map((t) => t.name)).toEqual(["check_link", "resurrect_link", "seance", "scan_path"]);
    const callResult = messages.find((m) => m.id === 3)!.result as { isError: boolean };
    expect(callResult.isError).toBe(true);

    const exited = new Promise<{ code: number | null; ms: number }>((resolve) => {
      const start = Date.now();
      child.on("exit", (code) => resolve({ code, ms: Date.now() - start }));
    });
    child.stdin!.end();
    const { code, ms } = await exited;
    expect(code).toBe(0);
    expect(ms).toBeLessThan(2000);
    expect(stdout + stderr).not.toContain(token);
  }, 30_000);
});
