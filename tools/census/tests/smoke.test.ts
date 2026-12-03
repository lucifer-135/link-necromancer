import { describe, expect, it } from "vitest";
import * as core from "@link-necromancer/core";
import { CENSUS_VERSION } from "../src/index.js";

describe("census scaffold", () => {
  it("loads core from source", () => {
    expect(core).toBeTypeOf("object");
  });

  it("exports the published census format version", () => {
    expect(CENSUS_VERSION).toBe(1);
  });
});
