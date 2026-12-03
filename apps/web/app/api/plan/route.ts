import { createDnsResolver, createHttpClient, Scheduler } from "@link-necromancer/core";
import { LIMITS } from "../../../lib/config";
import { createApiFetch } from "../../../lib/ports/api-fetch";
import { prefetchBlame } from "../../../lib/ports/blame";
import { createGitHubPlan } from "../../../lib/ports/github-plan";
import { readRawFile } from "../../../lib/ports/raw";
import { createRateLimiter } from "../../../lib/rate-limit";
import { loadServerConfig } from "../../../lib/server-config";
import { createPlanHandler } from "../../../lib/server/plan";

export const runtime = "nodejs";
export const maxDuration = 300;

const limiter = createRateLimiter(...LIMITS.rate.plan);
const apiFetch = createApiFetch();

async function handle(req: Request): Promise<Response> {
  const config = loadServerConfig(process.env);
  // The guard answers 503 misconfigured before any GitHub call when there is no token.
  const token = config.ok ? config.githubToken : "";
  const raw = { http: createHttpClient(), dns: createDnsResolver(), scheduler: new Scheduler() };
  return createPlanHandler({
    config,
    limiter,
    budget: apiFetch.budget,
    github: createGitHubPlan({ fetch: apiFetch, token }),
    readFile: (ref, path, maxBytes, signal) => readRawFile(raw, ref, path, maxBytes, signal),
    blame: (ref, paths, signal) => prefetchBlame({ fetch: apiFetch, token }, ref, paths, { signal }),
  })(req);
}

export const POST = handle;
export const GET = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
