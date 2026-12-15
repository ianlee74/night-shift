import { describe, expect, it } from "vitest";
import { flattenSubpipelines, graphHash, PipelineConfig } from "../src/core/graph.js";
import { checkPipeline, normalize, type CheckContext } from "../src/core/validate.js";
import { graphOf as draftGraph } from "../src/host/designer.js";
import { boxes } from "../src/renderer/pages/pipeline/boxes.js";
import { FRAME_PAD, boxHeight as heightOf } from "../src/renderer/pages/pipeline/geometry.js";
import { autoArrange, BAND_GAP } from "../src/renderer/pages/pipeline/layout.js";
import { flatEdges, freshId, nextSubColor, SUB_COLORS, subColor, subMembers, withoutSub, type Pipeline } from "../src/renderer/pages/pipeline/types.js";

/**
 * Sub-pipelines (#250): a named marker that outputs go to instead of a drawn line. Items run on the
 * plain lines it stands for, so the engine never sees one.
 */

const ctx: CheckContext = {
  connectors: new Map([["slack", { type: "slack", replyable: true, reactable: true, trigger: true }]]),
  functions: new Map(),
};

const steps = [
  { id: "kind", name: "Kind", kind: "decision", method: "ai", prompt: "x", outputs: ["joke", "other"] },
  { id: "punch", name: "Punch", kind: "build", mode: "text", prompt: "go" },
  { id: "reply", name: "Reply", kind: "action", function: "reply-to-source", input: { text: "{{result}}" } },
  { id: "sorry", name: "Sorry", kind: "action", function: "reply-to-source", input: { text: "Something went wrong: {{error}}" } },
];

/** Errors from Kind and Punch drawn as lines to Sorry. */
const drawn = () =>
  PipelineConfig.parse({
    id: "p",
    name: "P",
    triggers: [{ id: "in", kind: "connector", connector: "slack" }],
    steps,
    edges: [
      { from: "in", to: "kind" },
      { from: "kind", output: "joke", to: "punch" },
      { from: "kind", output: "other", to: "reply" },
      { from: "punch", output: "done", to: "reply" },
      { from: "kind", output: "error", to: "sorry" },
      { from: "punch", output: "error", to: "sorry" },
    ],
  });

/** The same pipeline with the errors sent to sub-pipeline On error, which starts at Sorry. */
const marked = () =>
  PipelineConfig.parse({
    ...drawn(),
    subpipelines: [{ id: "on-error", name: "On error", x: 0, y: 300 }],
    edges: [
      { from: "in", to: "kind" },
      { from: "kind", output: "joke", to: "punch" },
      { from: "kind", output: "other", to: "reply" },
      { from: "punch", output: "done", to: "reply" },
      { from: "kind", output: "error", to: "on-error" },
      { from: "punch", output: "error", to: "on-error" },
      { from: "on-error", to: "sorry" },
    ],
  });

const problems = (p: PipelineConfig) => checkPipeline(p, ctx).map((x) => `${x.level}: ${x.message}`);

describe("sub-pipelines", () => {
  it("run as the plain lines they stand for: the same graph as drawing every line", () => {
    const flat = flattenSubpipelines(marked());
    expect(flat.subpipelines).toBeUndefined();
    expect(flat.edges).toEqual(drawn().edges);
    expect(graphHash(marked())).toBe(graphHash(drawn()));
  });

  it("leave pipelines without them, and their hashes, as they were", () => {
    const p = drawn();
    expect(flattenSubpipelines(p)).toBe(p);
    expect("subpipelines" in normalize(p)).toBe(false);
    expect("subpipelines" in normalize({ ...p, subpipelines: [] })).toBe(false);
  });

  it("pass the checks, with no warning for one nothing is sent to", () => {
    expect(problems(drawn())).toEqual([]);
    expect(problems(marked())).toEqual([]);
    const spare = PipelineConfig.parse({ ...marked(), edges: marked().edges.filter((e) => e.to !== "on-error") });
    expect(problems(spare)).toEqual([]);
  });

  it("are checked: unique names and ids, lines out have no output, a used one leads somewhere", () => {
    const twice = PipelineConfig.parse({ ...marked(), subpipelines: [...marked().subpipelines!, { id: "again", name: "on error" }] });
    expect(problems(twice)).toContain('error: Two sub-pipelines are called "on error"; give one another name.');
    const clash = PipelineConfig.parse({ ...marked(), subpipelines: [{ id: "sorry", name: "On error" }] });
    expect(problems(clash)).toContain('error: Two parts are called "sorry"; ids must be unique.');
    const nowhere = PipelineConfig.parse({ ...marked(), edges: marked().edges.filter((e) => e.from !== "on-error") });
    expect(problems(nowhere)).toContain('warning: Sub-pipeline "On error" has lines into it but leads to no step, so outputs sent to it act as if unwired (an error or needs you comes to you; any other output ends its branch).');
    const named = PipelineConfig.parse({ ...marked(), edges: marked().edges.map((e) => (e.from === "on-error" ? { ...e, output: "x" } : e)) });
    expect(problems(named)).toContain('error: Lines from sub-pipeline "On error" have no output name.');
  });

  it("keep the Assistant's draft diagram's sub-pipelines", () => {
    const g = draftGraph(marked())!;
    expect(g.subpipelines).toEqual([{ id: "on-error", name: "On error", x: 0, y: 300 }]);
    expect(g.edges).toContainEqual({ from: "kind", output: "error", to: "on-error" });
  });
});

describe("sub-pipelines on the canvas", () => {
  const p = () => marked() as unknown as Pipeline;

  it("draw a marker box, and the canvas's flat lines match the engine's", () => {
    const b = boxes(p()).find((x) => x.id === "on-error")!;
    expect(b).toMatchObject({ marker: true, title: "On error", sub: "Sub-pipeline · 2 sent here", outs: [""], x: 0, y: 300 });
    expect(flatEdges(p())).toEqual(flattenSubpipelines(marked()).edges);
  });

  it("frame the steps they lead to, but not steps the main flow reaches", () => {
    expect(subMembers(p(), "on-error")).toEqual(["sorry"]);
    const back = { ...p(), edges: [...p().edges, { from: "on-error", to: "reply" }] };
    expect(subMembers(back, "on-error")).toEqual(["sorry"]);
  });

  it("delete by drawing their lines again", () => {
    const q = withoutSub(p(), "on-error");
    expect(q.subpipelines).toEqual([]);
    expect(q.edges).toEqual(drawn().edges);
  });

  it("show their own color, or a suggested one by their place, and a new one gets an unused color", () => {
    const two = { ...p(), subpipelines: [...p().subpipelines!, { id: "later", name: "Later" }] };
    expect(subColor(two, "on-error")).toBe(SUB_COLORS[0]!.color);
    expect(subColor(two, "later")).toBe(SUB_COLORS[1]!.color);
    expect(nextSubColor(two)).toBe(SUB_COLORS[2]!.color);
    const own = { ...two, subpipelines: [{ ...two.subpipelines[0]!, color: "#123456" }, two.subpipelines[1]!] };
    expect(subColor(own, "on-error")).toBe("#123456");
    expect(nextSubColor(own)).toBe(SUB_COLORS[0]!.color);
    expect(boxes(own).find((b) => b.id === "on-error")).toMatchObject({ color: "#123456", sent: 2 });
  });

  it("keep a pipeline's hash when only their color changes, and reject a color that isn't #rrggbb", () => {
    const colored = { ...marked(), subpipelines: [{ ...marked().subpipelines![0]!, color: "#6fd3a0" }] };
    expect(graphHash(PipelineConfig.parse(colored))).toBe(graphHash(PipelineConfig.parse(marked())));
    expect(PipelineConfig.safeParse({ ...marked(), subpipelines: [{ ...marked().subpipelines![0]!, color: "green" }] }).success).toBe(false);
  });

  it("get fresh ids that steps can't take, and a column of their own in Auto-arrange", () => {
    expect(freshId(p(), "on-error")).toBe("on-error-2");
    const pos = autoArrange(p());
    expect(pos["on-error"]!.x).toBeLessThan(pos.sorry!.x);
    expect(pos["on-error"]!.x).toBe(pos.in!.x);
  });

  it("put each in a band below the main flow, with its frame clear of every main-flow box", () => {
    const pos = autoArrange(p());
    const mainBottom = Math.max(...boxes(p()).filter((b) => !b.marker && b.id !== "sorry").map((b) => pos[b.id]!.y + heightOf(b)));
    expect(pos["on-error"]!.y).toBeGreaterThanOrEqual(mainBottom + BAND_GAP + FRAME_PAD);
  });
});
