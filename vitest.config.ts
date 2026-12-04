import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["packages/*/vitest.config.ts", "apps/*/vitest.config.ts", "tools/*/vitest.config.ts", "scripts/vitest.config.ts"],
    // Some suites load all of core on first run, which exceeds the 5 s default on slow machines.
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
