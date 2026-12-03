import { describe, expect, it } from "vitest";
import * as core from "@link-necromancer/core";
import { createServer } from "../../src/create-server.js";

describe("mcp scaffold", () => {
  it("loads core from source", () => {
    expect(core).toBeTypeOf("object");
  });

  it("exports createServer as a function", () => {
    expect(createServer).toBeTypeOf("function");
  });
});
