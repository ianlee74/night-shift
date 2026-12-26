import { describe, expect, it } from "vitest";
import { draftReducer, emptyDraft, isDirty, sameDesign, saveDraft, type DraftAction, type DraftState } from "../src/renderer/pages/pipeline/draft-state.js";
import type { Pipeline } from "../src/renderer/pages/pipeline/types.js";

const base: Pipeline = {
  id: "p",
  name: "P",
  running: true,
  retries: [60],
  triggers: [{ id: "t", kind: "connector", x: 0, y: 0 }],
  steps: [{ id: "a", name: "A", kind: "build", prompt: "x", x: 240, y: 0 }],
  edges: [{ from: "t", to: "a" }],
};
const run = (...actions: DraftAction[]) => actions.reduce<DraftState>(draftReducer, draftReducer(emptyDraft, { type: "loaded", pipeline: base }));
const prompt = (text: string, at = 0): DraftAction => ({ type: "edit", at, fn: (p) => ({ ...p, steps: p.steps.map((s) => (s.id === "a" ? { ...s, prompt: text } : s)) }) });
const named = (name: string, at = 0): DraftAction => ({ type: "edit", at, fn: (p) => ({ ...p, name }) });
const said = (s: DraftState) => (s.draft ?? s.saved)!.steps[0]!.prompt;

describe("undo and redo (B2)", () => {
  it("goes back and forward through edits, and back to clean", () => {
    let s = run(prompt("y"), named("Q"));
    expect(isDirty(s)).toBe(true);
    s = draftReducer(s, { type: "undo" });
    expect([said(s), s.draft!.name]).toEqual(["y", "P"]);
    s = draftReducer(s, { type: "undo" });
    expect(isDirty(s)).toBe(false);
    s = draftReducer(draftReducer(s, { type: "redo" }), { type: "redo" });
    expect([said(s), s.draft!.name]).toEqual(["y", "Q"]);
    expect(draftReducer(s, { type: "redo" })).toBe(s);
  });

  it("takes a burst of typing in one box as one step, and a pause as another", () => {
    const s = run(prompt("xa", 0), prompt("xab", 200), prompt("xabc", 400), prompt("xabcd", 5000));
    expect(s.past).toHaveLength(2);
    expect(said(draftReducer(s, { type: "undo" }))).toBe("xabc");
  });

  it("makes no step, and no unsaved change, of an edit that changes nothing", () => {
    const s = run({ type: "edit", at: 0, fn: (p) => structuredClone(p) });
    expect(s.draft).toBeNull();
    expect(s.past).toEqual([]);
  });

  it("applies two edits made in the same moment on top of each other", () => {
    const s = run(prompt("y"), { type: "edit", at: 0, fn: (p) => ({ ...p, edges: [] }) });
    expect([said(s), s.draft!.edges]).toEqual(["y", []]);
  });

  it("a new edit drops what was undone; Discard drops everything", () => {
    const s = run(prompt("y"), { type: "undo" }, prompt("z"));
    expect(s.future).toEqual([]);
    expect(draftReducer(s, { type: "discard" })).toEqual({ ...emptyDraft, saved: base });
  });
});

describe("the saved pipeline changing under a draft (B3)", () => {
  const described = { ...base, steps: [{ ...base.steps[0]!, description: "Writes it." }] };
  const other = { ...base, name: "Theirs" };

  it("takes AI's descriptions and Start/Stop without calling it a conflict", () => {
    const s = run(prompt("y"), { type: "loaded", pipeline: { ...described, running: false } });
    expect(s.theirs).toBeNull();
    expect(s.saved!.running).toBe(false);
    expect(s.draft!.steps[0]).toMatchObject({ prompt: "y", description: "Writes it." });
    expect(draftReducer(s, { type: "undo" }).draft!.steps[0]!.description).toBe("Writes it.");
  });

  it("keeps the draft and the other save apart until the owner chooses", () => {
    const s = run(prompt("y"), { type: "loaded", pipeline: other });
    expect(s.theirs).toBe(other);
    expect(said(s)).toBe("y");
    expect(draftReducer(s, { type: "load-theirs" })).toEqual({ ...emptyDraft, saved: other });
    expect(draftReducer(s, { type: "keep-mine" })).toMatchObject({ saved: other, theirs: null, draft: { name: "P" } });
  });

  it("follows the other save when nothing is edited", () => {
    expect(run(prompt("y"), { type: "undo" }, { type: "loaded", pipeline: other })).toEqual({ ...emptyDraft, saved: other });
  });
});

describe("after a save (B9)", () => {
  it("keeps what was edited while it was being saved, as an edit to the new copy", () => {
    const sent = run(prompt("y")).draft!;
    const s = run(prompt("y"), named("Later"), { type: "saved", sent, stored: { ...sent } });
    expect(s.saved!.steps[0]!.prompt).toBe("y");
    expect(s.draft).toMatchObject({ name: "Later", steps: [{ prompt: "y" }] });
    expect(isDirty(s)).toBe(true);
  });

  it("starts the next edit from what was just saved, not from the copy still being reloaded", () => {
    const sent = run(prompt("y")).draft!;
    const s = [{ type: "saved", sent, stored: { ...sent } } as DraftAction, named("Next")].reduce(draftReducer, run(prompt("y")));
    expect(s.draft).toMatchObject({ name: "Next", steps: [{ prompt: "y" }] });
  });
});

describe("saving", () => {
  /** An engine that keeps one pipeline and its build number, as the host's pipeline.put does. */
  const engine = (saved: Pipeline, build = 5) => {
    const e = {
      saved,
      build,
      puts: [] as { config: Pipeline; base?: number }[],
      before: (_cmd: string) => {},
      call: async (cmd: string, args: unknown) => {
        e.before(cmd);
        if (cmd === "pipeline.live") return { ok: true, result: { version: { version: e.build } } };
        if (cmd === "pipeline.show") return { ok: true, result: e.saved };
        const a = args as { config: Pipeline; base?: number };
        if (a.base !== undefined && a.base < e.build) return { ok: false, error: { code: "conflict", message: "newer" } };
        e.puts.push(a);
        e.saved = a.config;
        e.build++;
        return { ok: true, result: { pipeline: a.config, problems: [], stopped: false } };
      },
    };
    return e;
  };
  const save = (e: ReturnType<typeof engine>, draft: Pipeline, from: Pipeline) => saveDraft(e.call as never, "p", draft, from);
  const mine = { ...base, name: "Mine" };

  it("sends the build it was made from, and doesn't start a pipeline stopped elsewhere", async () => {
    const e = engine({ ...base, running: false });
    expect(await save(e, mine, base)).toMatchObject({ kind: "saved" });
    expect(e.puts).toMatchObject([{ base: 5, config: { name: "Mine", running: false } }]);
  });

  it("saves nothing over somebody else's change, and hands it back", async () => {
    const theirs = { ...base, name: "Theirs" };
    const e = engine(theirs);
    expect(await save(e, mine, base)).toEqual({ kind: "conflict", theirs });
    expect(e.puts).toEqual([]);
    // Save mine anyway: made from the copy the owner was shown.
    expect(await save(e, mine, theirs)).toMatchObject({ kind: "saved" });
    expect(e.saved.name).toBe("Mine");
  });

  it("sees a save that lands between looking and saving", async () => {
    const e = engine(base);
    e.before = (cmd) => {
      if (cmd === "pipeline.put" && e.saved === base) (e.saved = { ...base, name: "Theirs" }), e.build++;
    };
    expect(await save(e, mine, base)).toMatchObject({ kind: "conflict", theirs: { name: "Theirs" } });
    expect(e.puts).toEqual([]);
  });

  it("goes on by itself when all that landed was AI's descriptions, and keeps them", async () => {
    const e = engine(base);
    e.before = (cmd) => {
      if (cmd === "pipeline.put" && e.saved === base) (e.saved = { ...base, steps: [{ ...base.steps[0]!, description: "Writes it." }] }), e.build++;
    };
    expect(await save(e, mine, base)).toMatchObject({ kind: "saved", stored: { name: "Mine", steps: [{ description: "Writes it." }] } });
  });

  it("says why when the engine refuses", async () => {
    const e = engine(base);
    const call = async (cmd: string, args: unknown) => (cmd === "pipeline.put" ? { ok: false, error: { code: "bad_args", message: "name: too long" } } : e.call(cmd, args));
    expect(await saveDraft(call as never, "p", mine, base)).toEqual({ kind: "failed", message: "name: too long" });
  });
});

it("compares designs whatever the key order, leaving Start/Stop out", () => {
  expect(sameDesign(base, { ...Object.fromEntries(Object.entries(base).reverse()), running: false, description: undefined } as Pipeline)).toBe(true);
});
