import { describe, it, expect } from "vitest";
import * as core from "../src/index.js";

describe("packages/core smoke test", () => {
  it("imports the package index and it is an object", () => {
    expect(typeof core).toBe("object");
    expect(core).not.toBeNull();
  });
});
