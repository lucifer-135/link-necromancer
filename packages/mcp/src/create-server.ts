/**
 * Builds the MCP server (requirements R1.1-R1.4, R6.7, R11.4-R11.6): the
 * fixed list of four read-only tools, the call handler with validation,
 * deadlines, cancellation and progress, and the workspace roots.
 *
 * The low-level SDK `Server` is used with JSON Schema literals, so no schema
 * library is needed.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { ToolError } from "./errors.js";
import { maskSecrets, toolError, toolResult } from "./output/result.js";
import { CancelledError, DEADLINES_MS, runWithDeadline } from "./runtime.js";
import { checkLink } from "./tools/check-link.js";
import { createToolContext, type RootsProvider, type ToolContext } from "./tools/context.js";
import { resurrectLink } from "./tools/resurrect-link.js";
import { scanPath } from "./tools/scan-path.js";
import { TOOL_NAMES, TOOLS, type ToolName } from "./tools/schemas.js";
import { seanceTool } from "./tools/seance.js";
import { createWorkspaceRoots } from "./workspace/roots.js";

export const SERVER_NAME = "link-necromancer";
export const SERVER_VERSION = "1.0.0";
export const PROGRESS_INTERVAL_MS = 10_000;

type Env = Readonly<Record<string, string | undefined>>;

type Handler = (args: unknown, ctx: ToolContext, signal: AbortSignal) => Promise<object>;

const HANDLERS: Readonly<Record<ToolName, Handler>> = Object.freeze({
  check_link: checkLink,
  resurrect_link: resurrectLink,
  seance: seanceTool,
  scan_path: scanPath,
});

export interface CreateServerOptions {
  env?: Env;
  /** One line of log output; default stderr. Lines are masked before this is called. */
  log?: (line: string) => void;
  /** Builds the tool context from the server's workspace roots. Default: production ports. */
  context?: (roots: RootsProvider, env: Env) => ToolContext;
  progressIntervalMs?: number;
}

function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(name);
}

export function createServer(options: CreateServerOptions = {}): Server {
  const env = options.env ?? process.env;
  const write = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const log = (line: string): void => write(maskSecrets(line, env));
  const interval = options.progressIntervalMs ?? PROGRESS_INTERVAL_MS;

  const server = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: { listChanged: false } } },
  );
  const roots = createWorkspaceRoots(server, env);
  const ctx = (options.context ?? createToolContext)(roots, env);

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: TOOLS.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.inputSchema,
      outputSchema: t.outputSchema,
      annotations: t.annotations,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
    const name = request.params.name;
    if (!isToolName(name)) throw new McpError(ErrorCode.InvalidParams, "unknown tool");
    const handler = HANDLERS[name];

    let timer: ReturnType<typeof setInterval> | undefined;
    const progressToken = request.params._meta?.progressToken;
    if (name === "scan_path" && progressToken !== undefined) {
      const started = Date.now();
      timer = setInterval(() => {
        const progress = Math.round((Date.now() - started) / 1000);
        extra
          .sendNotification({ method: "notifications/progress", params: { progressToken, progress } })
          .catch(() => undefined);
      }, interval);
    }
    try {
      const payload = await runWithDeadline(DEADLINES_MS[name], extra.signal, (signal) =>
        handler(request.params.arguments ?? {}, ctx, signal),
      );
      return toolResult(payload);
    } catch (err) {
      // A cancelled request gets no result; the SDK drops whatever is returned.
      if (err instanceof CancelledError) throw err;
      if (!(err instanceof ToolError)) {
        const e = err instanceof Error ? err : new Error(String(err));
        log(`${name} failed: ${e.name}: ${e.message}`);
      }
      return toolError(err, env);
    } finally {
      if (timer !== undefined) clearInterval(timer);
    }
  });

  return server;
}
