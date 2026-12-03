import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The production build checks app code only; `pnpm typecheck` covers tests.
  typescript: { tsconfigPath: "tsconfig.build.json" },
};

export default nextConfig;
