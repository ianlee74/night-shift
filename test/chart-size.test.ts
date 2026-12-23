import { describe, expect, it } from "vitest";
import { chartWidth, labelStep } from "../src/renderer/pages/spend/chart-size.js";

describe("Spend's chart size", () => {
  it("draws at the measured width, between 320 and 760, and at 760 when it isn't known", () => {
    expect([undefined, 0, 200, 508, 760, 1200].map((w) => chartWidth(w))).toEqual([760, 760, 320, 508, 760, 760]);
  });

  it("spaces the time labels as before at 760, and further apart when narrower", () => {
    for (const n of [1, 7, 10, 11, 24, 30, 48, 400]) expect(labelStep(n, 760)).toBe(Math.max(1, Math.ceil(n / 10)));
    for (const n of [11, 24, 30, 400]) expect(labelStep(n, 400)).toBeGreaterThan(labelStep(n, 760));
  });
});
