import { describe, expect, it } from "vitest";
import { drainLabel } from "../src/renderer/pages/pipeline/drain.js";

describe("drainLabel", () => {
  it("reads Empty at zero", () => expect(drainLabel(0, 0)).toEqual({ text: "Empty", empty: true }));
  it("counts items finishing", () => expect(drainLabel(3, 0)).toEqual({ text: "Finishing 3", empty: false }));
  it("says when all that's left waits on you", () => expect(drainLabel(2, 2)).toEqual({ text: "2 waiting on you", empty: false }));
  it("counts everything as finishing when only some wait on you", () => expect(drainLabel(3, 1)).toEqual({ text: "Finishing 3", empty: false }));
});
