/**
 * Runs once when the server starts. When scans are off (no usable
 * NECRO_SERVER_SECRET or GITHUB_TOKEN), logs one warning that names the
 * missing variables and never their values.
 */

export async function register(): Promise<void> {
  // The edge runtime has no node:crypto; the API routes run on Node.
  if (process.env.NEXT_RUNTIME === "edge") return;
  const { loadServerConfig } = await import("./lib/server-config");
  const config = loadServerConfig(process.env);
  if (!config.ok) console.warn(config.logMessage);
}
