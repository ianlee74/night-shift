import { afterEach, describe, expect, it } from "vitest";
import { contentHash, graphHash, PipelineConfig, stepHash } from "../src/core/graph.js";
import { setSamplesForTest } from "../src/core/samples.js";
import { boxes } from "../src/renderer/pages/pipeline/boxes.js";
import { boxName } from "../src/renderer/pages/pipeline/canvas-view.js";
import { placeNote } from "../src/renderer/pages/pipeline/note-place.js";
import { readChange } from "../src/host/assistant.js";
import { disposeHarness } from "./helpers/e2e-harness.js";
import { nextVersions, sampleHost } from "./helpers/sample-host.js";

/** Customization notes: the owner's own notes on how a trigger or step differs from its sample. */

afterEach(() => {
  setSamplesForTest(undefined);
  disposeHarness();
});

const make = (note?: string) =>
  PipelineConfig.parse({
    id: "p",
    name: "P",
    triggers: [{ id: "t", kind: "connector", connector: "c", ...(note ? { customizationNote: note } : {}) }],
    steps: [{ id: "a", name: "A", kind: "build", mode: "text", prompt: "x", ...(note ? { customizationNote: note } : {}) }],
    edges: [{ from: "t", to: "a" }],
  });

describe("customization notes", () => {
  it("don't change the graph or the step, but do make a new build", () => {
    expect(graphHash(make("ours"))).toBe(graphHash(make()));
    expect(stepHash(make("ours").steps[0]!)).toBe(stepHash(make().steps[0]!));
    expect(contentHash(make("ours"))).not.toBe(contentHash(make()));
  });

  it("are on the box of a trigger or step that has one, and in its name for a screen reader", () => {
    const [t, a] = boxes(make(" ours ") as never);
    expect([t!.note, a!.note]).toEqual(["ours", "ours"]);
    expect(boxName(a!)).toBe("A, AI Work, has a customization note");
    expect(boxes(make() as never).map((b) => b.note)).toEqual([undefined, undefined]);
  });

  it("open under the icon, above it at the bottom of the window, and never past an edge", () => {
    const view = { w: 1000, h: 600 };
    const icon = (left: number, top: number) => ({ left, top, right: left + 20, bottom: top + 20 });
    const note = { w: 300, h: 100 };
    expect(placeNote(icon(100, 100), note, view)).toEqual({ left: 100, top: 124 });
    expect(placeNote(icon(100, 550), note, view)).toEqual({ left: 100, top: 446 });
    expect(placeNote(icon(970, 100), note, view)).toEqual({ left: 692, top: 124 });
    expect(placeNote(icon(-30, 100), note, view).left).toBe(8);
  });

  it("stay when the Assistant's change leaves them out; one it writes is taken, and an empty one clears", () => {
    const read = (note?: string) => {
      const p = make();
      const config = { ...p, steps: p.steps.map((s) => ({ ...s, prompt: "better", ...(note === undefined ? {} : { customizationNote: note }) })) };
      return readChange(JSON.stringify(config), make("ours"), () => [], () => true).config;
    };
    expect(read().steps[0]).toMatchObject({ prompt: "better", customizationNote: "ours" });
    expect(read().triggers[0]!.customizationNote).toBe("ours");
    expect(read("ours, and better").steps[0]!.customizationNote).toBe("ours, and better");
    expect(read("").steps[0]).not.toHaveProperty("customizationNote");
  });

  it("on a step the new version drops are marked gone", async () => {
    const t = await sampleHost();
    const id = "folder-summarizer";
    await t.call("example.add", { id, answers: t.answers(id), project: "p" });
    setSamplesForTest(nextVersions({ [id]: ["Summarize this file in five bullet points", "Summarize this file in three bullet points"] }));
    const p = t.s.getConfig("pipeline", id)!;
    const extra = { id: "extra", name: "Extra", kind: "ask", outputs: ["ok"], customizationNote: "Ours." };
    await t.call("pipeline.put", { config: { ...p, steps: [...p.steps, extra] } });
    const plan = async (pick: string) => (await t.call("pipeline.upgrade", { ids: [id], choices: { [id]: { all: pick } }, dryRun: true })).pipelines[0];
    expect((await plan("mine")).customizations).toEqual([{ id: "extra", name: "Extra", note: "Ours." }]);
    expect(await plan("sample")).toMatchObject({ customizations: [{ id: "extra", gone: true }], notes: ["Extra isn't in the pipeline after the upgrade. Its customization note: Ours."] });
  });

  it("stay through an upgrade, which shows them, and through a preset", async () => {
    const t = await sampleHost();
    const id = "folder-summarizer";
    await t.call("example.add", { id, answers: t.answers(id), project: "p" });
    setSamplesForTest(nextVersions({ [id]: ["Summarize this file in five bullet points", "Summarize this file in three bullet points"] }));
    const p = t.s.getConfig("pipeline", id)!;
    const first = p.steps[0]!;
    await t.call("pipeline.put", { config: { ...p, steps: p.steps.map((s) => (s.id === first.id ? { ...s, customizationNote: "Shorter for us." } : s)) } });
    const plan = (await t.call("pipeline.upgrade", { ids: [id], dryRun: true })).pipelines[0];
    expect(plan).toMatchObject({ edited: false, choices: [], customizations: [{ id: first.id, name: first.name, note: "Shorter for us." }] });
    await t.call("pipeline.upgrade", { ids: [id] });
    const noteNow = () => t.s.getConfig("pipeline", id)!.steps.find((s) => s.id === first.id)!.customizationNote;
    expect(t.s.getConfig("pipeline", id)!.origin!.version).toBe(2);
    expect(noteNow()).toBe("Shorter for us.");

    const preset = await t.call("preset.from-step", { pipeline: id, step: first.id, id: "mine" });
    expect(preset.step).not.toHaveProperty("customizationNote");
    await t.call("preset.update-step", { pipeline: id, step: first.id });
    expect(noteNow()).toBe("Shorter for us.");
  });
});
