import { describe, expect, it } from "vitest";
import { snap } from "../src/renderer/pages/pipeline/geometry.js";
import { STEP_KINDS, TOOL_GROUPS, TRIGGER_TOOL } from "../src/renderer/pages/pipeline/types.js";

describe("Add panel data", () => {
  it("gives every step kind a group and a glyph", () => {
    for (const k of STEP_KINDS) {
      expect(k.group).toBeTruthy();
      expect(k.glyph).toBeTruthy();
    }
    expect(TRIGGER_TOOL.glyph).toBeTruthy();
  });
  it("lists every step kind once, in the groups it says", () => {
    const listed = TOOL_GROUPS.flatMap((g) => g.kinds);
    expect([...listed].sort()).toEqual(STEP_KINDS.map((k) => k.kind).sort());
    for (const g of TOOL_GROUPS) for (const kind of g.kinds) expect(STEP_KINDS.find((k) => k.kind === kind)!.group).toBe(g.group);
    expect(TOOL_GROUPS.map((g) => g.label)).toEqual(["Start", "Decide", "Do", "Wait and watch"]);
  });
  it("snaps positions to 10", () => {
    expect(snap(14)).toBe(10);
    expect(snap(15)).toBe(20);
    expect(snap(-4)).toBe(-0);
    expect(snap(237)).toBe(240);
  });
});
