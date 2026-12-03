import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "scripts",
    environment: "node",
    include: ["**/*.test.mjs"],
    // These tests start git, Node, esbuild and npx as child processes.
    testTimeout: 180_000,
    hookTimeout: 60_000,
  },
});
