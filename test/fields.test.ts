import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { filledSamples } from "./helpers/sample-answers.js";
import { ITEM_FIELDS, PipelineConfig } from "../src/core/graph.js";
import { ancestors, normalize, writesOf } from "../src/core/validate.js";
import { fieldsBefore, writesOfStep } from "../src/renderer/pages/pipeline/fields.js";
import type { Pipeline } from "../src/renderer/pages/pipeline/types.js";

const data = (ty: string) => (ty === "github" ? { labels: "the labels", number: "its number" } : null);
const type = (id: string) => (id === "gh" ? "github" : undefined);
const names = (p: Pipeline, at: string) => fieldsBefore(p, at, data, type).offered.map((o) => o.name);

const pipe = (p: Partial<Pipeline>) => ({ id: "p", name: "p", triggers: [{ id: "t", name: "Issues", kind: "connector", connector: "gh" }], steps: [], edges: [], ...p }) as unknown as Pipeline;
const step = (id: string, o: object = {}) => ({ id, name: id.toUpperCase(), kind: "action", ...o });

describe("fieldsBefore", () => {
  it("offers item, trigger and step fields, grouped and in order", () => {
    const p = pipe({
      steps: [step("ai", { kind: "build", writes: { severity: "text" } }), step("a1", { save: { pr_url: "url" } }), step("a2")] as never,
      edges: [{ from: "t", to: "ai" }, { from: "ai", to: "a1" }, { from: "a1", to: "a2" }] as never,
    });
    const { offered, known } = fieldsBefore(p, "a2", data, type);
    const n = offered.map((o) => o.name);
    expect(n.slice(0, 9)).toEqual(["body", "connector", "id", "me", "pipeline", "ref", "source", "title", "url"]);
    expect(offered.find((o) => o.name === "me")).toMatchObject({ group: "item", hint: "the login the connection is signed in as" });
    expect(n.slice(9)).toEqual(["data", "data.labels", "data.number", "pr_url", "severity"]);
    expect(offered.filter((o) => o.group === "trigger").map((o) => o.name)).toEqual(["data", "data.labels", "data.number"]);
    expect(offered.find((o) => o.name === "severity")).toMatchObject({ group: "step", hint: "written by AI" });
    expect(known.has("data")).toBe(true);
  });

  it("offers fields from one branch after a join, but not from a step that isn't upstream", () => {
    const p = pipe({
      steps: [step("d", { kind: "decision" }), step("x", { save: { fromx: "a" } }), step("y"), step("j", { kind: "join" }), step("side", { save: { sidefield: "a" } })] as never,
      edges: [{ from: "t", to: "d" }, { from: "d", output: "a", to: "x" }, { from: "d", output: "b", to: "y" }, { from: "x", to: "j" }, { from: "y", to: "j" }, { from: "t", to: "side" }] as never,
    });
    expect(names(p, "j")).toContain("fromx");
    expect(names(p, "j")).not.toContain("sidefield");
    expect(names(p, "y")).not.toContain("fromx");
  });

  it("offers error only behind an error line", () => {
    const p = pipe({
      steps: [step("a"), step("b"), step("c")] as never,
      edges: [{ from: "t", to: "a" }, { from: "a", output: "error", to: "b" }, { from: "a", output: "done", to: "c" }] as never,
    });
    expect(names(p, "b")).toContain("error");
    expect(names(p, "c")).not.toContain("error");
  });

  it("offers answers and feedback after an Ask me", () => {
    const p = pipe({ steps: [step("q", { kind: "ask", questions: "qs" }), step("n")] as never, edges: [{ from: "t", to: "q" }, { from: "q", to: "n" }] as never });
    expect(names(p, "n")).toEqual(expect.arrayContaining(["answers", "feedback"]));
    expect(names(p, "q")).not.toContain("answers");
  });
});

describe("parity with the validator", () => {
  for (const ex of filledSamples()) {
    it(`${ex.id}: offers every field core accepts`, () => {
      for (const raw of ex.doc.pipelines as unknown[]) {
        const core = normalize(PipelineConfig.parse(raw));
        for (const s of core.steps) {
          expect(writesOfStep(s as never).sort()).toEqual(writesOf(s).sort());
          const up = ancestors(core, s.id);
          const want = new Set<string>(Object.keys(ITEM_FIELDS));
          for (const a of up) {
            const t = core.triggers.find((x) => x.id === a);
            if (t) [...Object.keys(t.writes), ...Object.keys(t.save)].forEach((f) => want.add(f));
            const st = core.steps.find((x) => x.id === a);
            if (st) writesOf(st).forEach((f) => want.add(f));
          }
          const { known } = fieldsBefore(core as unknown as Pipeline, s.id, () => null, () => undefined);
          for (const f of want) expect(known.has(f), `${ex.id}/${s.id}: ${f}`).toBe(true);
        }
      }
    });
  }
});
