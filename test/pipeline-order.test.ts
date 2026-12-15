import { describe, expect, it } from "vitest";
import { byPipelineName } from "../src/shared/pipeline-order.js";

const ids = (l: { id: string; name?: string }[]) => [...l].sort(byPipelineName).map((r) => r.id);

describe("byPipelineName", () => {
  it("sorts by name, ignoring case", () => {
    expect(ids([{ id: "1", name: "beta" }, { id: "2", name: "Alpha" }, { id: "3", name: "gamma" }])).toEqual(["2", "1", "3"]);
  });
  it("puts Step 10 after Step 2", () => {
    expect(ids([{ id: "a", name: "Step 10" }, { id: "b", name: "Step 2" }])).toEqual(["b", "a"]);
  });
  it("breaks ties by id, both ways round", () => {
    for (const [x, y] of [["Same", "Same"], ["alpha", "Alpha"]]) {
      expect(ids([{ id: "b", name: x }, { id: "a", name: y }])).toEqual(["a", "b"]);
      expect(ids([{ id: "a", name: x }, { id: "b", name: y }])).toEqual(["a", "b"]);
    }
  });
  it("sorts a blank or missing name by its id", () => {
    expect(ids([{ id: "m", name: "Zed" }, { id: "b", name: "  " }, { id: "c" }, { id: "a", name: "Apple" }])).toEqual(["a", "b", "c", "m"]);
  });
  it("gives the same order on every sort of a shuffled list", () => {
    const l = [{ id: "d", name: "x" }, { id: "c", name: "X" }, { id: "b", name: "Y" }, { id: "a", name: "x" }];
    const once = ids(l);
    expect(ids([...l].reverse())).toEqual(once);
    expect(ids(once.map((id) => l.find((r) => r.id === id)!))).toEqual(once);
  });
});
