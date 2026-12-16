import { describe, expect, it } from "vitest";
import { groupByProject } from "../src/shared/pipeline-order.js";

type P = { id: string; name: string };
const proj = (id: string, name: string): P => ({ id, name });
/** Rows are `<project id>/<name>`; "-" means no project. */
const run = (rows: string[], projects: P[]) =>
  groupByProject(
    rows.map((r) => ({ id: r, name: r.split("/")[1] })),
    (id) => projects.find((p) => p.id === id.split("/")[0]) ?? null,
  );
const names = (g: ReturnType<typeof run>) => g.map((x) => x.project?.name ?? null);

describe("groupByProject", () => {
  it("sorts projects A to Z, ignoring case and accents", () => {
    const ps = [proj("z", "Zeta"), proj("e", "école"), proj("b", "Beta"), proj("a", "alpha")];
    expect(names(run(["z/x", "e/x", "b/x", "a/x"], ps))).toEqual(["alpha", "Beta", "école", "Zeta"]);
  });
  it("sorts numbers in natural order", () => {
    const ps = [proj("10", "P10"), proj("2", "P2")];
    expect(names(run(["10/x", "2/x"], ps))).toEqual(["P2", "P10"]);
  });
  it("sorts rows inside a group by name", () => {
    const g = run(["a/b", "a/C", "a/a"], [proj("a", "A")]);
    expect(g[0]?.rows.map((r) => r.name)).toEqual(["a", "b", "C"]);
  });
  it("puts pipelines in no project in one null group, last", () => {
    const g = run(["-/x", "a/y", "-/w"], [proj("a", "Zed")]);
    expect(names(g)).toEqual(["Zed", null]);
    expect(g[1]?.rows.map((r) => r.name)).toEqual(["w", "x"]);
  });
  it("has no null group when every pipeline has a project", () => {
    expect(names(run(["a/x"], [proj("a", "A")]))).toEqual(["A"]);
  });
  it("leaves out a project none of the rows are in", () => {
    expect(names(run(["a/x"], [proj("a", "A"), proj("b", "B")]))).toEqual(["A"]);
  });
  it("keeps two projects with the same name apart, ordered by id", () => {
    const g = run(["q/x", "p/y"], [proj("q", "Same"), proj("p", "Same")]);
    expect(g.map((x) => x.project?.id)).toEqual(["p", "q"]);
  });
  it("sorts a blank project name by its id", () => {
    const g = run(["m/x", "b/x"], [proj("m", "  "), proj("b", "Cat")]);
    expect(g.map((x) => x.project?.id)).toEqual(["b", "m"]);
  });
});
