import { LIMITS } from "../../../lib/config";
import { createApiFetch } from "../../../lib/ports/api-fetch";
import { createWebPorts } from "../../../lib/ports/index";
import { createRateLimiter } from "../../../lib/rate-limit";
import { loadServerConfig } from "../../../lib/server-config";
import { createCheckHandler } from "../../../lib/server/check";

export const runtime = "nodejs";
export const maxDuration = 300;

const limiter = createRateLimiter(...LIMITS.rate.check);
const apiFetch = createApiFetch();

async function handle(req: Request): Promise<Response> {
  const config = loadServerConfig(process.env);
  const githubToken = config.ok ? config.githubToken : "";
  return createCheckHandler({
    config,
    limiter,
    makePorts: (scheduler) => createWebPorts({ githubToken, apiFetch, scheduler }),
  })(req);
}

export const POST = handle;
export const GET = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
