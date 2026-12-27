import { describe, expect, it } from "vitest";
import { PipelineConfig } from "../src/core/graph.js";
import { customizationsOf, mergeUpgrade } from "../src/core/upgrade-merge.js";
import { nextOpen } from "../src/renderer/pages/pipeline/sample-update.js";

/** The three-way merge behind Upgrade: base (the sample as it was), the pipeline now, the new version. */

type Edit = (p: any) => void;
const BASE = {
  id: "p",
  name: "P",
  triggers: [{ id: "t", kind: "connector", connector: "c" }],
  steps: [
    { id: "a", name: "A", kind: "build", mode: "agent", prompt: "do it", tools: ["Read", "Grep"] },
    { id: "b", name: "B", kind: "build", mode: "text", prompt: "then this" },
    { id: "z", name: "Z", kind: "ask", outputs: ["ok"] },
  ],
  edges: [
    { from: "t", to: "a" },
    { from: "a", output: "done", to: "b" },
    { from: "b", output: "done", to: "z" },
  ],
};
const make = (edit: Edit = () => {}) => {
  const p = structuredClone(BASE);
  edit(p);
  return PipelineConfig.parse(p);
};
const step = (p: PipelineConfig, id: string) => p.steps.find((s) => s.id === id)!;
const lines = (p: PipelineConfig) => p.edges.map((e) => `${e.from}>${e.to}`).sort();
const insert = (id: string, after: string, before: string): Edit => (p) => {
  p.steps.push({ id, name: id.toUpperCase(), kind: "build", mode: "text", prompt: id });
  p.edges = p.edges.filter((e: any) => !(e.from === after && e.to === before));
  p.edges.push({ from: after, output: "done", to: id }, { from: id, output: "done", to: before });
};
const drop = (id: string): Edit => (p) => {
  p.steps = p.steps.filter((s: any) => s.id !== id);
  p.edges = p.edges.filter((e: any) => e.from !== id && e.to !== id);
};

describe("mergeUpgrade", () => {
  it("takes the new version as it is when nothing was changed", () => {
    const next = make((p) => (p.steps[0].prompt = "better"));
    const r = mergeUpgrade(make(), make((p) => ((p.steps[0].x = 900), (p.steps[0].description = "mine"))), next);
    expect(r.choices).toEqual([]);
    expect(r.config).toBe(next);
  });

  it("makes each added and removed tool its own choice, and takes the sample's own tool and prompt changes", () => {
    const cur = make((p) => (p.steps[0].tools = ["Read", "Bash(npm test:*)", "WebFetch"]));
    const next = make((p) => ((p.steps[0].tools = ["Read", "Grep", "Edit"]), (p.steps[0].prompt = "better")));
    const open = mergeUpgrade(make(), cur, next);
    expect(open.choices.map((c) => [c.id, c.sampleChanged, c.pick])).toEqual([
      ["step:a:tools:+Bash(npm test:*)", true, undefined],
      ["step:a:tools:+WebFetch", true, undefined],
      ["step:a:tools:-Grep", true, undefined],
    ]);
    const r = mergeUpgrade(make(), cur, next, { "step:a:tools:+Bash(npm test:*)": "mine", all: "sample" });
    expect(step(r.config, "a").tools).toEqual(["Read", "Grep", "Edit", "Bash(npm test:*)"]);
    expect(step(r.config, "a").prompt).toBe("better");
    expect(step(mergeUpgrade(make(), cur, next, { all: "mine" }).config, "a").tools).toEqual(["Read", "Edit", "Bash(npm test:*)", "WebFetch"]);
  });

  it("decides the whole list when the sample leaves tools at the default", () => {
    const base = make((p) => delete p.steps[0].tools);
    const r = mergeUpgrade(base, make((p) => (p.steps[0].tools = ["WebFetch"])), base, { all: "mine" });
    expect(r.choices.map((c) => c.id)).toEqual(["step:a:tools"]);
    expect(step(r.config, "a").tools).toEqual(["WebFetch"]);
  });

  it("asks about a setting both changed, but not when both made the same change", () => {
    const cur = make((p) => ((p.steps[0].prompt = "mine"), (p.steps[1].prompt = "same"), (p.maxItems = 2)));
    const next = make((p) => ((p.steps[0].prompt = "theirs"), (p.steps[1].prompt = "same")));
    const r = mergeUpgrade(make(), cur, next, { "step:a:prompt": "sample", "pipeline:maxItems": "mine" });
    expect(r.choices).toMatchObject([
      { id: "step:a:prompt", sampleChanged: true, was: "do it", mine: "mine", sample: "theirs", pick: "sample" },
      { id: "pipeline:maxItems", sampleChanged: false, was: null, mine: "2", sample: null, pick: "mine" },
    ]);
    expect(step(r.config, "a").prompt).toBe("theirs");
    expect(r.config.maxItems).toBe(2);
  });

  it("keeps or gives up connected added steps as one choice, with their lines", () => {
    const cur = make((p) => (insert("m", "a", "b")(p), insert("n", "m", "b")(p)));
    const kept = mergeUpgrade(make(), cur, make(), { all: "mine" });
    expect(kept.choices).toHaveLength(1);
    expect(kept.choices[0]).toMatchObject({ id: "box:m", boxes: ["m", "n"] });
    expect(lines(kept.config)).toEqual(["a>m", "b>z", "m>n", "n>b", "t>a"]);
    const next = make();
    expect(mergeUpgrade(make(), cur, next, { all: "sample" }).config).toBe(next);
  });

  it("keeps a step you added beside the sample's own new line", () => {
    const cur = make((p) => (p.steps.push({ id: "m", name: "M", kind: "ask", outputs: ["ok"] }), p.edges.push({ from: "a", output: "done", to: "m" })));
    const r = mergeUpgrade(make(), cur, make(insert("s", "a", "b")), { all: "mine" });
    expect(lines(r.config)).toEqual(["a>m", "a>s", "b>z", "s>b", "t>a"]);
  });

  it("keeps a removed step removed, or brings it back with its lines", () => {
    const cur = make((p) => (drop("b")(p), p.edges.push({ from: "a", output: "done", to: "z" })));
    const kept = mergeUpgrade(make(), cur, make((p) => (p.steps[1].prompt = "new")), { all: "mine" });
    expect(kept.choices).toHaveLength(1);
    expect(kept.choices[0]).toMatchObject({ id: "box:b", title: "Removed step B", sampleChanged: true });
    expect(lines(kept.config)).toEqual(["a>z", "t>a"]);
    expect(lines(mergeUpgrade(make(), cur, make(), { all: "sample" }).config)).toEqual(["a>b", "b>z", "t>a"]);
  });

  it("offers a step you changed that the new version removes, and lets an unchanged one go", () => {
    const next = make((p) => (drop("b")(p), p.edges.push({ from: "a", output: "done", to: "z" })));
    expect(mergeUpgrade(make(), make(), next).choices).toEqual([]);
    const r = mergeUpgrade(make(), make((p) => (p.steps[1].prompt = "mine")), next, { all: "mine" });
    expect(r.choices).toMatchObject([{ id: "box:b", sampleChanged: true, mine: expect.stringContaining("Changed in B: prompt") }]);
    expect(step(r.config, "b").prompt).toBe("mine");
    expect(lines(r.config)).toEqual(["a>b", "a>z", "b>z", "t>a"]);
  });

  it("keeps a rewired output as you wired it", () => {
    const cur = make((p) => (p.edges[1].to = "z"));
    const r = mergeUpgrade(make(), cur, make(insert("s", "a", "b")), { all: "mine" });
    expect(r.choices).toMatchObject([{ id: "line:a:done", sampleChanged: true, was: "A (done) → B", mine: "A (done) → Z", sample: "A (done) → S" }]);
    expect(lines(r.config)).toEqual(["a>z", "b>z", "s>b", "t>a"]);
  });

  it("says which of your lines can't be kept because the new version has no such step", () => {
    const cur = make((p) => (p.steps.push({ id: "m", name: "M", kind: "ask", outputs: ["ok"] }), p.edges.push({ from: "b", output: "done", to: "m" })));
    const next = make((p) => (drop("b")(p), p.edges.push({ from: "a", output: "done", to: "z" })));
    const r = mergeUpgrade(make(), cur, next, { all: "mine" });
    expect(r.notes).toEqual(["Your line B (done) → M can't be kept: B isn't in the pipeline after the upgrade."]);
    expect(lines(r.config)).toEqual(["a>z", "t>a"]);
  });

  it("without the original sample, makes every difference a choice", () => {
    const cur = make((p) => (p.steps[0].tools = ["Read", "Grep", "WebFetch"]));
    const next = make((p) => (p.steps[1].prompt = "theirs"));
    const r = mergeUpgrade(undefined, cur, next, { "step:a:tools:+WebFetch": "mine", "step:b:prompt": "sample" });
    expect(r.choices.map((c) => c.id)).toEqual(["step:a:tools:+WebFetch", "step:b:prompt"]);
    expect(step(r.config, "a").tools).toContain("WebFetch");
    expect(step(r.config, "b").prompt).toBe("theirs");
    // Who added or removed a step isn't known, so its title says only where it is.
    const steps = mergeUpgrade(undefined, make(insert("m", "b", "z")), make((p) => p.steps.push({ id: "s", name: "S", kind: "ask", outputs: ["ok"] })));
    expect(steps.choices.map((c) => c.title).sort()).toEqual(["Only in the new version: step S", "Only in the pipeline: step M"]);
  });
});

describe("customization notes in an upgrade", () => {
  const noted: Edit = (p) => ((p.triggers[0].customizationNote = "Our repo."), (p.steps[0].customizationNote = "Runs our linter too."));

  it("a note alone isn't a choice, and stays on its trigger and step", () => {
    const next = make((p) => (p.steps[0].prompt = "better"));
    const r = mergeUpgrade(make(), make(noted), next);
    expect(r.choices).toEqual([]);
    expect(r.notes).toEqual([]);
    expect(step(r.config, "a")).toMatchObject({ prompt: "better", customizationNote: "Runs our linter too." });
    expect(r.config.triggers[0]!.customizationNote).toBe("Our repo.");
    expect(next.steps[0]!.customizationNote).toBeUndefined();
  });

  it("stays whether the owner's change is undecided, kept or given up, and without the original sample", () => {
    const cur = make((p) => (noted(p), (p.steps[0].prompt = "mine")));
    const next = make((p) => (p.steps[0].prompt = "theirs"));
    for (const base of [make(), undefined])
      for (const picks of [{}, { all: "mine" }, { all: "sample" }]) {
        const r = mergeUpgrade(base, cur, next, picks);
        expect(r.choices.map((c) => c.id)).toEqual(["step:a:prompt"]);
        expect(step(r.config, "a").customizationNote).toBe("Runs our linter too.");
      }
  });

  it("the owner's note wins over one in the sample, and one they cleared stays cleared", () => {
    const next = make((p) => ((p.steps[0].customizationNote = "sample's"), (p.steps[1].customizationNote = "sample's")));
    const r = mergeUpgrade(make(), make(noted), next);
    expect(step(r.config, "a").customizationNote).toBe("Runs our linter too.");
    expect(step(r.config, "b")).not.toHaveProperty("customizationNote");
  });

  it("says the note of a step that is gone after the upgrade", () => {
    const cur = make((p) => (p.steps[1].customizationNote = "Tuned for us."));
    const next = make((p) => (drop("b")(p), p.edges.push({ from: "a", output: "done", to: "z" })));
    const r = mergeUpgrade(make(), cur, next);
    expect(r.choices).toEqual([]);
    expect(r.notes).toEqual(["B isn't in the pipeline after the upgrade. Its customization note: Tuned for us."]);
  });

  it("lists the notes with their steps' names, blank ones left out", () => {
    const p = make((x) => (noted(x), (x.steps[1].customizationNote = "  ")));
    expect(customizationsOf(p)).toEqual([
      { id: "t", name: "t", note: "Our repo." },
      { id: "a", name: "A", note: "Runs our linter too." },
    ]);
  });
});

it("the review moves to the next undecided change, going round", () => {
  const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
  expect(nextOpen(list, { a: "mine" }, 0)).toBe(1);
  expect(nextOpen(list, { b: "mine", c: "mine" }, 2)).toBe(0);
  expect(nextOpen(list, { a: "mine", b: "mine", c: "sample" }, 1)).toBe(1);
});
