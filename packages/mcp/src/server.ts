#!/usr/bin/env node
/**
 * stdio entry point (requirements R1.1, R1.3, R1.6, R1.7). stdout carries
 * JSON-RPC only; log lines go to stderr with secrets masked. When stdin
 * closes, in-flight work is aborted and the process exits with code 0.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./create-server.js";
import { maskSecrets } from "./output/result.js";

const SHUTDOWN_GRACE_MS = 1500;

function logError(prefix: string, err: unknown): void {
  const e = err instanceof Error ? err : new Error(String(err));
  process.stderr.write(`${maskSecrets(`${prefix}: ${e.name}: ${e.message}`)}\n`);
}

const server = createServer();
let closing = false;

function shutdown(): void {
  if (closing) return;
  closing = true;
  // Exit even if some work ignores the abort.
  setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS).unref();
  server
    .close()
    .catch((err: unknown) => logError("close failed", err))
    .finally(() => process.exit(0));
}

process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("uncaughtException", (err) => logError("uncaught exception", err));
process.on("unhandledRejection", (err) => logError("unhandled rejection", err));

try {
  await server.connect(new StdioServerTransport());
} catch (err) {
  logError("could not start", err);
  process.exit(1);
}
