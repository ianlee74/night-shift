import { describe, expect, it } from "vitest";
import { ruleRefs } from "../src/core/rules.js";
import { carryOutput, idProblem, renameBox, renameInRule } from "../src/renderer/pages/pipeline/refs.js";
import type { Pipeline, Step } from "../src/renderer/pages/pipeline/types.js";

const p: Pipeline = {
  id: "p",
  name: "P",
  running: false,
  retries: [],
  triggers: [
    { id: "issues", kind: "connector", x: 0, y: 0 },
    { id: "nightly", name: "Nightly", kind: "schedule", filter: "source == 'issues'" },
  ],
  steps: [
    { id: "fix", name: "Fix", kind: "build", outputs: ["unsure"] },
    { id: "tries", name: "Tries", kind: "decision", method: "rule", rules: [{ if: `visits( "fix" ) > 3 and title != 'fix'`, then: "stop" }, { if: "source in ['issues', 'nightly']", then: "again" }], else: "go" },
    { id: "ask", name: "Ask", kind: "ask", session: "fix", outputs: ["yes", "no"], goOn: "yes" },
  ],
  edges: [
    { from: "issues", to: "fix" },
    { from: "fix", output: "done", to: "tries" },
    { from: "tries", output: "again", to: "fix" },
    { from: "ask", output: "yes", to: "fix" },
    { from: "ask", output: "no", to: "tries" },
  ],
  subpipelines: [{ id: "sub", name: "Errors" }],
};

describe("renaming a box", () => {
  it("takes its lines, chat step and visits() along, so a loop limit keeps counting (B7)", () => {
    const q = renameBox(p, "fix", "build-it");
    expect(q.steps.map((s) => s.id)).toEqual(["build-it", "tries", "ask"]);
    expect(q.steps[2]!.session).toBe("build-it");
    expect(ruleRefs(q.steps[1]!.rules![0]!.if).visits).toEqual(["build-it"]);
    expect(q.steps[1]!.rules![0]!.if).toBe(`visits( "build-it" ) > 3 and title != 'fix'`);
    expect(JSON.stringify(q.edges)).not.toContain('"fix"');
  });

  it("takes a trigger's `source` comparisons along, in rules and filters", () => {
    const q = renameBox(p, "issues", "bugs");
    expect(q.steps[1]!.rules![1]!.if).toBe("source in ['bugs', 'nightly']");
    expect(q.triggers[1]!.filter).toBe("source == 'bugs'");
    expect(q.edges[0]).toEqual({ from: "bugs", to: "fix" });
  });

  it("refuses a taken id, whatever kind of box has it, and changes nothing (B8)", () => {
    for (const to of ["ask", "issues", "sub"]) {
      expect(idProblem(p, "fix", to)).toContain("already the id of");
      expect(renameBox(p, "fix", to)).toBe(p);
    }
    expect(idProblem(p, "fix", "Not ok")).toBeTruthy();
    expect(idProblem(p, "fix", "")).toBeTruthy();
    expect(idProblem(p, "fix", "fix")).toBeNull();
    expect(idProblem(p, "fix", "fine-2")).toBeNull();
  });
});

describe("ids inside a rule", () => {
  const ids = { visits: new Map([["a", "b"]]), source: new Map([["a", "b"]]) };
  it.each([
    ["visits('a') >= 2", "visits('b') >= 2"],
    ["source == 'a' or source != \"a\"", "source == 'b' or source != \"b\""],
    ["'a' == source", "'b' == source"],
    ["source not in ['x', 'a']", "source not in ['x', 'b']"],
    // Not a box's id: another field, a field inside something, or text that looks like a rule.
    ["title == 'a'", "title == 'a'"],
    ["data.source == 'a'", "data.source == 'a'"],
    ["kind in ['a']", "kind in ['a']"],
    [`title contains "visits('a')"`, `title contains "visits('a')"`],
    ["title == 'it\\'s' and visits('a') > 1", "title == 'it\\'s' and visits('b') > 1"],
    ["visits('a", "visits('a"],
  ])("%s", (from, to) => expect(renameInRule(from, ids)).toBe(to));
});

describe("renaming an output (B31)", () => {
  const ask = p.steps[2]!;
  const typed = (outputs: string[]): Step => ({ ...ask, outputs });

  it("keeps its line and Go on with it", () => {
    const r = carryOutput(ask, typed(["ship", "no"]), p.edges);
    expect(r.step.goOn).toBe("ship");
    expect(r.edges.filter((e) => e.from === "ask").map((e) => e.output)).toEqual(["ship", "no"]);
  });

  it("doesn't merge two outputs' lines when the name passes through the other's, or is empty for a moment", () => {
    for (const passing of ["no", ""]) {
      const mid = carryOutput(ask, typed([passing, "no"]), p.edges);
      expect(mid.edges).toEqual(p.edges);
    }
    expect(carryOutput(ask, typed(["note", "no"]), p.edges).edges[3]).toEqual({ from: "ask", output: "note", to: "fix" });
  });

  it("follows the output a rule names, unless another rule still gives it", () => {
    const tries = p.steps[1]!;
    const to = (then: string): Step => ({ ...tries, rules: [tries.rules![0]!, { ...tries.rules![1]!, then }] });
    expect(carryOutput(tries, to("retry"), p.edges).edges[2]).toEqual({ from: "tries", output: "retry", to: "fix" });
    const both: Step = { ...tries, rules: [{ if: "true", then: "again" }, { if: "false", then: "again" }] };
    expect(carryOutput(both, { ...both, rules: [{ if: "true", then: "again" }, { if: "false", then: "retry" }] }, p.edges).edges).toEqual(p.edges);
  });
});
