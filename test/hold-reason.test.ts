import { describe, expect, it } from "vitest";
import { holdReason, type Detail, type PipelineLite } from "../src/renderer/pages/work/types.js";

describe("why an item is held", () => {
  const w = { id: 1, pipeline: "p", stage: "running", running: false } as unknown as Detail;
  const pl = { id: "p", name: "Pipe", running: false } as unknown as PipelineLite;
  it("orders all, project, pipeline, stopped", () => {
    expect(holdReason(w, true, pl, "Web", true)!.text).toMatch(/everything is paused/);
    expect(holdReason(w, false, pl, "Web", true)!.text).toMatch(/project Web is paused/);
    expect(holdReason(w, false, pl, null, true)!.text).toBe("Held: the pipeline Pipe is paused.");
    expect(holdReason(w, false, pl, null, false)!.text).toMatch(/is stopped/);
  });
  it("can't be started past a pipeline pause", () => {
    expect(holdReason(w, false, pl, null, true)!.startable).toBe(false);
  });
});
