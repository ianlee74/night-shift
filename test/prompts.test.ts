import { describe, expect, it } from "vitest";
import { lineDiff } from "../src/shared/diff.js";

/**
 * Worker prompt history (versions, prompt files, revert) went with workers: a step's prompt lives in
 * the pipeline graph, and each step run logs the filled prompt it used (see graph-engine.test.ts).
 * The line diff is still used to compare text.
 */

describe("line diff", () => {
  it("marks removed and added lines", () => {
    expect(lineDiff("a\nb\nc", "a\nc\nd")).toEqual([
      { op: " ", line: "a" },
      { op: "-", line: "b" },
      { op: " ", line: "c" },
      { op: "+", line: "d" },
    ]);
  });
});
