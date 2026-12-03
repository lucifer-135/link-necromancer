import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { upsertSummaryComment } from "../../src/github/comment.js";
import { SUMMARY_MARKER } from "../../src/render/pr-comment.js";
import { fakeApi } from "../support/fake-api.js";

const ALL_CLEAR = `${SUMMARY_MARKER}\nAll clear`;
const body = (n: number): string => `${SUMMARY_MARKER}\nfindings ${n}`;

describe("upsertSummaryComment", () => {
  it("creates a comment when none exists", async () => {
    const api = fakeApi();
    expect(await upsertSummaryComment(api, 5, body(1), ALL_CLEAR)).toBe("created");
    expect(api.comments).toEqual([{ id: 1000, body: body(1), author: "necro-bot" }]);
  });

  it("updates the existing comment authored by Identity", async () => {
    const api = fakeApi({ comments: [{ id: 7, body: body(1), author: "necro-bot" }] });
    expect(await upsertSummaryComment(api, 5, body(2), ALL_CLEAR)).toBe("updated");
    expect(api.comments).toEqual([{ id: 7, body: body(2), author: "necro-bot" }]);
  });

  it("ignores a marker comment written by another user and creates a new one", async () => {
    const api = fakeApi({ comments: [{ id: 7, body: body(1), author: "mallory" }] });
    expect(await upsertSummaryComment(api, 5, body(2), ALL_CLEAR)).toBe("created");
    expect(api.comments.find((c) => c.id === 7)!.body).toBe(body(1));
    expect(api.comments).toHaveLength(2);
  });

  it("ignores a comment by Identity that only contains the marker later", async () => {
    const api = fakeApi({ comments: [{ id: 7, body: `quote:\n${SUMMARY_MARKER}`, author: "necro-bot" }] });
    expect(await upsertSummaryComment(api, 5, body(2), ALL_CLEAR)).toBe("created");
  });

  it("uses only the first matching comment", async () => {
    const api = fakeApi({
      comments: [
        { id: 7, body: body(1), author: "necro-bot" },
        { id: 8, body: body(1), author: "necro-bot" },
      ],
    });
    await upsertSummaryComment(api, 5, body(3), ALL_CLEAR);
    expect(api.comments.map((c) => c.body)).toEqual([body(3), body(1)]);
  });

  it("gives unchanged for an identical body and writes nothing", async () => {
    const api = fakeApi({ comments: [{ id: 7, body: body(1), author: "necro-bot" }] });
    expect(await upsertSummaryComment(api, 5, body(1), ALL_CLEAR)).toBe("unchanged");
    expect(api.writes()).toEqual([]);
  });

  it("skips an all-clear run with no existing comment", async () => {
    const api = fakeApi();
    expect(await upsertSummaryComment(api, 5, null, ALL_CLEAR)).toBe("skipped");
    expect(api.writes()).toEqual([]);
  });

  it("updates an existing comment to the all-clear text", async () => {
    const api = fakeApi({ comments: [{ id: 7, body: body(1), author: "necro-bot" }] });
    expect(await upsertSummaryComment(api, 5, null, ALL_CLEAR)).toBe("updated");
    expect(api.comments[0]!.body).toBe(ALL_CLEAR);
    expect(await upsertSummaryComment(api, 5, null, ALL_CLEAR)).toBe("unchanged");
  });

  it("property 11: any sequence of runs leaves at most one marker comment by Identity", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }), { minLength: 1, maxLength: 8 }),
        fc.boolean(),
        async (runs, foreign) => {
          const api = fakeApi({ comments: foreign ? [{ id: 1, body: body(0), author: "someone-else" }] : [] });
          for (const r of runs) await upsertSummaryComment(api, 5, r === null ? null : body(r), ALL_CLEAR);
          const ours = api.comments.filter((c) => c.author === "necro-bot" && c.body.startsWith(SUMMARY_MARKER));
          const everReported = runs.some((r) => r !== null);
          expect(ours).toHaveLength(everReported ? 1 : 0);
          const last = runs[runs.length - 1];
          if (everReported) expect(ours[0]!.body).toBe(last === null || last === undefined ? ALL_CLEAR : body(last));
        },
      ),
      { numRuns: 200, seed: 11 },
    );
  });
});
