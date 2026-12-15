import { describe, expect, it } from "vitest";
import { targets } from "../src/core/graph.js";
import { boxes } from "../src/renderer/pages/pipeline/boxes.js";
import { bypasses } from "../src/renderer/pages/pipeline/bypass.js";
import { offOutputs, type Edge, type Pipeline } from "../src/renderer/pages/pipeline/types.js";

const build = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id, kind: "build", mode: "text", prompt: "x", ...extra });
const decide = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id, kind: "decision", method: "ai", prompt: "x", outputs: ["a", "b"], ...extra });

function mk(steps: unknown[], edges: Edge[], extra: Record<string, unknown> = {}): Pipeline {
  return { id: "p", name: "p", running: false, retries: [], triggers: [{ id: "t", kind: "connector" }], steps, edges, ...extra } as unknown as Pipeline;
}
const run = (p: Pipeline) => bypasses(p, boxes(p));
const pairs = (es: Edge[]) => es.map((e) => `${e.from}>${e.to}`).sort();

describe("bypass lines", () => {
  it("skips one off step: source to its target", () => {
    const p = mk([build("A"), build("off", { disabled: true }), build("B")], [{ from: "A", to: "off" }, { from: "off", to: "B" }]);
    expect(run(p)).toEqual([{ from: "A", to: "B" }]);
  });

  it("keeps the source output on the bypass", () => {
    const p = mk([decide("A"), build("off", { disabled: true }), build("B")], [{ from: "A", output: "b", to: "off" }, { from: "off", to: "B" }]);
    expect(run(p)).toEqual([{ from: "A", output: "b", to: "B" }]);
  });

  it("draws none where items wait (two or more own outputs)", () => {
    const p = mk([build("A"), decide("off", { disabled: true }), build("B")], [{ from: "A", to: "off" }, { from: "off", output: "a", to: "B" }]);
    expect(run(p)).toEqual([]);
  });

  it("fans out to every target", () => {
    const p = mk([build("A"), build("off", { disabled: true }), build("B"), build("C")], [{ from: "A", to: "off" }, { from: "off", to: "B" }, { from: "off", to: "C" }]);
    expect(pairs(run(p))).toEqual(["A>B", "A>C"]);
  });

  it("draws none when the skip output isn't wired", () => {
    const p = mk([build("A"), build("off", { disabled: true })], [{ from: "A", to: "off" }]);
    expect(run(p)).toEqual([]);
  });

  it("passes over a chain of off skip steps", () => {
    const p = mk([build("A"), build("o1", { disabled: true }), build("o2", { disabled: true }), build("B")], [{ from: "A", to: "o1" }, { from: "o1", to: "o2" }, { from: "o2", to: "B" }]);
    expect(pairs(run(p))).toEqual(["A>B"]);
  });

  it("stops at an off step where items wait", () => {
    const p = mk([build("A"), build("o1", { disabled: true }), decide("o2", { disabled: true })], [{ from: "A", to: "o1" }, { from: "o1", to: "o2" }]);
    expect(pairs(run(p))).toEqual(["A>o2"]);
  });

  it("ends on a loop of off skip steps with no bypass", () => {
    const p = mk([build("A"), build("o1", { disabled: true }), build("o2", { disabled: true })], [{ from: "A", to: "o1" }, { from: "o1", to: "o2" }, { from: "o2", to: "o1" }]);
    expect(run(p)).toEqual([]);
  });

  it("draws none into a sub-pipeline", () => {
    const p = mk([build("A"), build("off", { disabled: true })], [{ from: "A", to: "off" }, { from: "off", to: "sp" }], { subpipelines: [{ id: "sp", name: "Sub" }] });
    expect(run(p)).toEqual([]);
  });

  it("starts from a sub-pipeline marker", () => {
    const p = mk([build("off", { disabled: true }), build("B")], [{ from: "sp", to: "off" }, { from: "off", to: "B" }], { subpipelines: [{ id: "sp", name: "Sub" }] });
    expect(run(p)).toEqual([{ from: "sp", to: "B" }]);
  });

  it("gives one bypass per source", () => {
    const p = mk([build("A1"), build("A2"), build("off", { disabled: true }), build("B")], [{ from: "A1", to: "off" }, { from: "A2", to: "off" }, { from: "off", to: "B" }]);
    expect(pairs(run(p))).toEqual(["A1>B", "A2>B"]);
  });

  it("adds none where a real line already joins the same port", () => {
    const p = mk([build("A"), build("off", { disabled: true }), build("B")], [{ from: "A", to: "off" }, { from: "off", to: "B" }, { from: "A", to: "B" }]);
    expect(run(p)).toEqual([]);
  });

  it("drops a bypass back onto its own source", () => {
    const p = mk([build("A"), build("off", { disabled: true })], [{ from: "A", to: "off" }, { from: "off", to: "A" }]);
    expect(run(p)).toEqual([]);
  });

  it("ignores Ask me and Join with disabled in the file", () => {
    const p = mk([build("A"), { id: "q", name: "q", kind: "ask", question: "go?", outputs: ["yes"], disabled: true }, { id: "j", name: "j", kind: "join", disabled: true }, build("B")], [{ from: "A", to: "q" }, { from: "q", output: "yes", to: "B" }, { from: "A", to: "j" }, { from: "j", to: "B" }]);
    expect(run(p)).toEqual([]);
  });

  it("handles an edge with no output field from a trigger", () => {
    const p = mk([build("off", { disabled: true }), build("B")], [{ from: "t", to: "off" }, { from: "off", to: "B" }]);
    expect(run(p)).toEqual([{ from: "t", to: "B" }]);
  });

  it("ends where the engine routes a skipped item", () => {
    const p = mk([build("A"), build("off", { disabled: true }), build("B"), build("C")], [{ from: "A", to: "off" }, { from: "off", output: "done", to: "B" }, { from: "off", output: "done", to: "C" }]);
    const step = p.steps.find((s) => s.id === "off")!;
    const engine = targets(p as never, "off", offOutputs(step)[0]);
    expect(run(p).map((e) => e.to).sort()).toEqual([...engine].sort());
  });
});
