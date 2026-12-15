import { describe, expect, it } from "vitest";
import { holdReason, type Detail, type PipelineLite } from "../src/renderer/pages/work/types.js";

describe("why an item is held", () => {
  const w = { id: 1, pipeline: "p", stage: "running", running: false } as unknown as Detail;
  const pl = { id: "p", name: "Pipe", running: false } as unknown as PipelineLite;
  const live = { id: "p", name: "Pipe", running: true } as unknown as PipelineLite;
  it("orders all, project, focus, stopped", () => {
    expect(holdReason(w, true, pl, "Web", true)!.text).toMatch(/everything is paused/);
    expect(holdReason(w, false, pl, "Web", true)!.text).toMatch(/project Web is paused/);
    expect(holdReason(w, false, pl, null, true)!.text).toMatch(/ns run --only/);
    expect(holdReason(w, false, pl, null, false)!.text).toMatch(/is stopped/);
  });
  it("an item in a paused pipeline isn't held", () => {
    // Only the pipeline is paused: it isn't a hold reason any more.
    expect(holdReason(w, false, live, null, false)).toBeNull();
  });
});
