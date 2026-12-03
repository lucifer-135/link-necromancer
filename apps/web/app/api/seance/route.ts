import { LIMITS } from "../../../lib/config";
import { createApiFetch } from "../../../lib/ports/api-fetch";
import { createWebPorts } from "../../../lib/ports/index";
import { createRateLimiter } from "../../../lib/rate-limit";
import { loadServerConfig } from "../../../lib/server-config";
import { createSeanceHandler } from "../../../lib/server/seance";

export const runtime = "nodejs";
export const maxDuration = 300;

const limiter = createRateLimiter(...LIMITS.rate.seance);
const apiFetch = createApiFetch();

async function handle(req: Request): Promise<Response> {
  const config = loadServerConfig(process.env);
  const githubToken = config.ok ? config.githubToken : "";
  return createSeanceHandler({
    config,
    limiter,
    makePorts: (scheduler) => createWebPorts({ githubToken, apiFetch, scheduler }),
  })(req);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
