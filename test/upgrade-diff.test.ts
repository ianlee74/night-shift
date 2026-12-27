import { describe, expect, it } from "vitest";
import { diffPipelines } from "../src/renderer/pages/pipeline/upgrade-diff.js";
import type { Pipeline } from "../src/renderer/pages/pipeline/types.js";

const base = (): Pipeline => ({
  id: "p",
  name: "P",
  running: false,
  retries: [],
  triggers: [{ id: "watch", name: "Watch", kind: "schedule", everySec: 60, x: 0, y: 0 }],
  steps: [
    { id: "sum", name: "Summarize", kind: "build", prompt: "Summarize it.", x: 240, y: 0 } as Pipeline["steps"][number],
    { id: "old", name: "Old step", kind: "build", prompt: "x", x: 480, y: 0 } as Pipeline["steps"][number],
  ],
  edges: [
    { from: "watch", to: "sum" },
    { from: "sum", to: "old" },
  ],
});

describe("upgrade diff", () => {
  it("marks new, changed and removed boxes and lines, and says so in words", () => {
    const before = base();
    const after = base();
    after.steps = [
      { ...after.steps[0]!, prompt: "Summarize it in three bullet points.", x: 999 },
      { id: "save", name: "Save it", kind: "action", x: 480, y: 0 } as Pipeline["steps"][number],
    ];
    after.edges = [
      { from: "watch", to: "sum" },
      { from: "sum", to: "save" },
    ];
    const d = diffPipelines(before, after);
    expect(d.after.boxes).toEqual({ sum: "changed", save: "added" });
    expect(d.before.boxes).toEqual({ sum: "changed", old: "removed" });
    expect(d.after.edges).toEqual({ "sum:->save": "added" });
    expect(d.before.edges).toEqual({ "sum:->old": "removed" });
    expect(d.changes.map((c) => c.text)).toEqual([
      "New step: Save it",
      "New line: Summarize → Save it",
      "Changed step: Summarize: prompt",
      "Removed step: Old step",
      "Removed line: Summarize → Old step",
    ]);
  });

  it("doesn't count moved boxes or kept fields, and names changed pipeline settings", () => {
    const before = base();
    const after = { ...base(), name: "Other", running: true, retries: [60] };
    after.triggers = [{ ...after.triggers[0]!, x: 50, y: 70 }];
    const d = diffPipelines(before, after);
    expect(d.after.boxes).toEqual({});
    expect(d.changes).toEqual([{ mark: "changed", text: "Changed pipeline settings: retries" }]);
  });
});

describe("upgrade diff, lines and descriptions", () => {
  it("a line that only names its output isn't a change, and nor is a new description", () => {
    const before = base();
    const after = base();
    after.steps = after.steps.map((s) => ({ ...s, description: "Written by AI.", customizationNote: "Ours." }));
    after.edges = [
      { from: "watch", to: "sum" },
      { from: "sum", output: "done", to: "old" },
    ];
    expect(diffPipelines(before, after).changes).toEqual([]);
  });
});
