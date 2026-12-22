import { describe, expect, it } from "vitest";
import { copyIds, fragmentOf, fragmentText, pasteFragment, readFragment, type Fragment } from "../src/renderer/pages/pipeline/clipboard.js";
import { withoutBoxes } from "../src/renderer/pages/pipeline/selection.js";
import { subColor, type Pipeline, type Step } from "../src/renderer/pages/pipeline/types.js";

const step = (id: string, x: number, y: number, extra: Partial<Step> = {}): Step => ({ id, name: id, kind: "build", mode: "text", prompt: "p", x, y, ...extra });
const pipe = (over: Partial<Pipeline> = {}): Pipeline => ({
  id: "p",
  name: "P",
  running: false,
  retries: [],
  triggers: [{ id: "t", kind: "connector", connector: "c", x: 0, y: 0 }],
  steps: [step("a", 240, 0), step("b", 480, 0), step("c", 720, 0), step("d", 960, 0)],
  edges: [
    { from: "t", to: "a" },
    { from: "a", output: "done", to: "b" },
    { from: "b", output: "done", to: "c" },
    { from: "c", output: "done", to: "d" },
  ],
  ...over,
});
const sets = (p: Pipeline) => ({
  steps: p.steps.map((s) => JSON.stringify(s)).sort(),
  triggers: p.triggers.map((s) => JSON.stringify(s)).sort(),
  subs: (p.subpipelines ?? []).map((s) => JSON.stringify(s)).sort(),
  edges: p.edges.map((s) => JSON.stringify(s)).sort(),
});

describe("copy", () => {
  it("copies three linked steps with only the lines between them", () => {
    const f = fragmentOf(pipe(), copyIds(pipe(), ["a", "b", "c"]));
    expect(f.steps.map((s) => s.id)).toEqual(["a", "b", "c"]);
    expect(f.edges).toEqual([
      { from: "a", output: "done", to: "b" },
      { from: "b", output: "done", to: "c" },
    ]);
  });

  it("orders ids, drops unknown and duplicate ones", () => {
    expect(copyIds(pipe(), ["c", "zzz", "t", "c"])).toEqual(["t", "c"]);
  });

  it("copying a marker brings its frame, with its color", () => {
    const p = pipe({
      subpipelines: [{ id: "s1", name: "Errors", x: 0, y: 300 }, { id: "s2", name: "Other", x: 0, y: 500 }],
      steps: [step("a", 240, 0), step("e", 240, 300)],
      edges: [{ from: "t", to: "a" }, { from: "a", output: "error", to: "s2" }, { from: "s2", to: "e" }],
    });
    expect(copyIds(p, ["s2"])).toEqual(["e", "s2"]);
    const f = fragmentOf(p, copyIds(p, ["s2"]));
    expect(f.subpipelines[0]!.color).toBe(subColor(p, "s2"));
    expect(f.edges).toEqual([{ from: "s2", to: "e" }]);
  });

  it("drops a line into a sub-pipeline that wasn't copied", () => {
    const p = pipe({ subpipelines: [{ id: "s1", name: "Errors" }], edges: [{ from: "a", output: "error", to: "s1" }, { from: "a", output: "done", to: "b" }] });
    expect(fragmentOf(p, ["a", "b"]).edges).toEqual([{ from: "a", output: "done", to: "b" }]);
  });
});

describe("paste", () => {
  it("into the same pipeline gives new ids and linked lines", () => {
    const p = pipe();
    const before = structuredClone(p);
    const f = fragmentOf(p, ["a", "b", "c"]);
    const r = pasteFragment(p, f);
    expect(r.ids).toEqual(["a-2", "b-2", "c-2"]);
    expect(r.pipeline.edges.slice(p.edges.length)).toEqual([
      { from: "a-2", output: "done", to: "b-2" },
      { from: "b-2", output: "done", to: "c-2" },
    ]);
    expect(r.pipeline.steps.slice(0, 4)).toEqual(before.steps);
    expect(p).toEqual(before);
  });

  it("numbers on from a numbered id, and never gives two boxes one id", () => {
    const p = pipe({ steps: [step("implement", 0, 0), step("implement-2", 300, 0)], triggers: [], edges: [] });
    const f = fragmentOf(p, ["implement-2", "implement"]);
    const r = pasteFragment(p, f);
    expect(r.ids).toEqual(["implement-3", "implement-4"]);
  });

  it("into an empty pipeline keeps ids and places", () => {
    const f = fragmentOf(pipe(), ["a", "b"]);
    const r = pasteFragment(pipe({ steps: [], triggers: [], edges: [] }), f);
    expect(r.ids).toEqual(["a", "b"]);
    expect(r.pipeline.steps.map((s) => [s.x, s.y])).toEqual([[240, 0], [480, 0]]);
  });

  it("goes below everything when it overlaps, keeping spacing", () => {
    const p = pipe();
    const f = fragmentOf(p, ["a", "b"]);
    const r = pasteFragment(p, f);
    const [a2, b2] = r.pipeline.steps.slice(4);
    const bottom = Math.max(...p.steps.map((s) => (s.y ?? 0) + 30 + 3 * 20 + 6));
    expect(a2!.y!).toBeGreaterThanOrEqual(bottom + 40);
    expect(a2!.y! % 10).toBe(0);
    expect(b2!.x! - a2!.x!).toBe(240);
    expect(b2!.y).toBe(a2!.y);
  });

  it("rewrites references to copied steps only", () => {
    const p = pipe({
      steps: [
        step("build", 0, 0),
        step("ask", 240, 0, { kind: "ask", session: "build", question: "q", outputs: ["yes"] }),
        step("dec", 480, 0, { kind: "decision", method: "rule", rules: [{ if: "visits('build') < 3", then: "x" }, { if: 'visits("build") > 1', then: "y" }, { if: "visits('build-x') > 1", then: "z" }], else: "w" }),
      ],
      triggers: [],
      edges: [],
    });
    const both = pasteFragment(p, fragmentOf(p, ["build", "ask", "dec"])).pipeline.steps;
    expect(both[4]!.session).toBe("build-2");
    expect(both[5]!.rules!.map((r) => r.if)).toEqual(["visits('build-2') < 3", 'visits("build-2") > 1', "visits('build-x') > 1"]);
    const alone = pasteFragment(p, fragmentOf(p, ["ask"])).pipeline.steps[3]!;
    expect(alone.session).toBe("build");
  });

  it("renames a pasted sub-pipeline that repeats a name, with its color", () => {
    const p = pipe({ subpipelines: [{ id: "s1", name: "Errors" }] });
    const r = pasteFragment(p, fragmentOf(p, ["s1"]));
    expect(r.ids).toEqual(["s1-2"]);
    expect(r.pipeline.subpipelines![1]).toMatchObject({ name: "Errors 2", color: subColor(p, "s1") });
  });

  it("pastes a trigger with its line", () => {
    const p = pipe();
    const r = pasteFragment(p, fragmentOf(p, ["t", "a"]));
    expect(r.ids).toEqual(["t-2", "a-2"]);
    expect(r.pipeline.edges.at(-1)).toEqual({ from: "t-2", to: "a-2" });
  });

  it("doesn't change the fragment", () => {
    const f = fragmentOf(pipe(), ["a", "b"]);
    const copy = structuredClone(f);
    pasteFragment(pipe(), f);
    expect(f).toEqual(copy);
  });

  it("Cut then Paste puts things back", () => {
    const p = pipe({ subpipelines: [{ id: "s1", name: "Errors", x: 0, y: 300 }], edges: [...pipe().edges, { from: "s1", to: "d" }] });
    const ids = copyIds(p, ["t", "a", "b", "s1"]);
    const f = fragmentOf(p, ids);
    const back = pasteFragment(withoutBoxes(p, ids), f).pipeline;
    const want = sets(p);
    const got = sets(back);
    expect(got.steps).toEqual(want.steps.filter((s) => got.steps.includes(s)));
    expect(got.steps).toHaveLength(want.steps.length);
    expect(got.triggers).toEqual(want.triggers);
    expect(got.subs).toEqual([JSON.stringify({ ...p.subpipelines![0], color: subColor(p, "s1") })].sort());
    for (const e of f.edges) expect(back.edges).toContainEqual(e);
  });
});

describe("clipboard text", () => {
  const f: Fragment = fragmentOf(pipe(), ["t", "a", "b"]);
  it("round trips", () => expect(readFragment(fragmentText(f))).toEqual(f));
  it("ignores ordinary text", () => {
    expect(readFragment("hello")).toBeNull();
    expect(readFragment('{"a":1}')).toBeNull();
  });
  it("refuses tagged text it can't use", () => {
    const bad = (x: object) => readFragment(JSON.stringify({ ...f, ...x }));
    expect(bad({ version: 2 })).toBe("bad");
    expect(bad({ steps: [{ ...f.steps[0]!, id: "Bad Id" }] })).toBe("bad");
    expect(bad({ steps: [f.steps[0]!, f.steps[0]!] })).toBe("bad");
    expect(bad({ triggers: [], steps: [], subpipelines: [], edges: [] })).toBe("bad");
    expect(bad({ steps: Array.from({ length: 501 }, (_, i) => ({ ...f.steps[0]!, id: `s${i}` })) })).toBe("bad");
    expect(bad({ steps: [{ ...f.steps[0]!, kind: "nope" }] })).toBe("bad");
    expect(bad({ edges: undefined })).toBe("bad");
  });
  it("drops edges pointing outside", () => {
    const r = readFragment(JSON.stringify({ ...f, edges: [...f.edges, { from: "a", to: "zzz" }] })) as Fragment;
    expect(r.edges).toEqual(f.edges);
  });
});
