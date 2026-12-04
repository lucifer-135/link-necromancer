import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "scripts",
    environment: "node",
    include: ["**/*.test.mjs"],
    // These tests start git, Node, esbuild and npx as child processes.
    testTimeout: 180_000,
    // Some suites load all of core on first run, which exceeds the 5 s default on slow machines.
    hookTimeout: 60_000,
  },
});
