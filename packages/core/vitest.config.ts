import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "core",
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Some suites load all of core on first run, which exceeds the 5 s default on slow machines.
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
