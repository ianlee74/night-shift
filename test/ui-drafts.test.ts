import { beforeEach, describe, expect, it, vi } from "vitest";
import { acceptSaved, followSaved, sameConfig, startDraft } from "../src/renderer/draft.js";
import { objectToRows, pairRow, repeatedNames, rowsToObject } from "../src/renderer/pairs.js";
import { reloader } from "../src/renderer/reloader.js";
import { nextIndex } from "../src/renderer/roving.js";
import { clearUnsaved, confirmLeave, hasUnsaved, leaveQuestion, leaving, setUnsaved, unsavedLabels, watchUnsaved } from "../src/renderer/unsaved.js";

describe("the unsaved list", () => {
  beforeEach(() => {
    leaveQuestion()?.answer(false);
    clearUnsaved();
  });

  it("lets you leave at once when nothing is unsaved", async () => {
    const go = vi.fn();
    leaving(go);
    expect(go).toHaveBeenCalledOnce();
    await expect(confirmLeave()).resolves.toBe(true);
    expect(leaveQuestion()).toBeNull();
  });

  it("asks once, naming everything unsaved, and stays on Stay", async () => {
    setUnsaved("pipeline:a", "the pipeline Triage");
    setUnsaved("project:x", "the project Website");
    const go = vi.fn();
    leaving(go);
    const again = confirmLeave();
    expect(leaveQuestion()?.labels).toEqual(["the pipeline Triage", "the project Website"]);
    leaveQuestion()!.answer(false);
    await expect(again).resolves.toBe(false);
    expect(go).not.toHaveBeenCalled();
    expect(hasUnsaved()).toBe(true);
  });

  it("goes once the owner agrees", async () => {
    setUnsaved("a", "A");
    const go = vi.fn();
    leaving(go);
    leaveQuestion()!.answer(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(go).toHaveBeenCalledOnce();
    expect(leaveQuestion()).toBeNull();
  });

  it("asks about one thing only, when only that would close", async () => {
    setUnsaved("project:x", "the project Website");
    const go = vi.fn();
    leaving(go, "variable:x");
    expect(go).toHaveBeenCalledOnce();
    await expect(confirmLeave("variable:x")).resolves.toBe(true);
    setUnsaved("variable:x", "the variable TOKEN, not added yet");
    leaving(go, "variable:x");
    expect(leaveQuestion()?.labels).toEqual(["the variable TOKEN, not added yet"]);
    leaveQuestion()!.answer(false);
    await Promise.resolve();
    expect(go).toHaveBeenCalledOnce();
  });

  it("tells its watchers only of changes", () => {
    const seen: string[][] = [];
    const off = watchUnsaved(() => seen.push(unsavedLabels()));
    setUnsaved("a", "A");
    setUnsaved("a", "A");
    setUnsaved("a", null);
    setUnsaved("a", null);
    off();
    setUnsaved("b", "B");
    expect(seen).toEqual([["A"], []]);
  });
});

describe("a form's draft", () => {
  it("compares by meaning: key order and undefined keys don't count", () => {
    expect(sameConfig({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toBe(true);
    expect(sameConfig({ id: "p", description: undefined }, { id: "p" })).toBe(true);
    expect(sameConfig({ a: null }, {})).toBe(false);
    expect(sameConfig([1, 2], [2, 1])).toBe(false);
    expect(sameConfig([], {})).toBe(false);
  });

  it("follows a change made elsewhere while clean", () => {
    const s = followSaved(startDraft({ v: 1 }), { v: 2 });
    expect(s).toMatchObject({ draft: { v: 2 }, theirs: null });
  });

  it("keeps the edits when the list reloads with the same content", () => {
    const s = { ...startDraft({ v: 1 }), draft: { v: 5 } };
    expect(followSaved(s, { v: 1 })).toBe(s);
  });

  it("keeps the edits and says so when it changed elsewhere", () => {
    const s = followSaved({ ...startDraft({ v: 1 }), draft: { v: 5 } }, { v: 2 });
    expect(s.draft).toEqual({ v: 5 });
    expect(s.theirs).toEqual({ v: 2 });
    // Changed back again: nothing to ask about any more.
    expect(followSaved(s, { v: 1 }).theirs).toBeNull();
  });

  it("is clean after a save, whatever order the engine writes the keys in, and isn't undone by the old copy", () => {
    const sent = { id: "p", description: "x" };
    let s: ReturnType<typeof startDraft<Record<string, string>>> = { ...startDraft<Record<string, string>>({ id: "p" }), draft: sent };
    s = acceptSaved(s, sent, { description: "x", id: "p" });
    expect(sameConfig(s.draft, s.base)).toBe(true);
    // The page still holds the copy from before the save until the list reloads.
    s = followSaved(s, { id: "p" });
    expect(s.draft).toEqual(sent);
    s = followSaved(s, { description: "x", id: "p" });
    expect(s.draft).toEqual(sent);
  });

  it("keeps what was typed while the save was under way", () => {
    const s = acceptSaved({ ...startDraft({ v: 1 }), draft: { v: 3 } }, { v: 2 }, { v: 2 });
    expect(s.draft).toEqual({ v: 3 });
    expect(s.base).toEqual({ v: 2 });
  });

  it("takes the first answer of something still loading", () => {
    expect(followSaved(startDraft<{ v: number } | null>(null), { v: 1 }).draft).toEqual({ v: 1 });
  });
});

describe("named values as rows", () => {
  it("keeps both rows while a name passes through one that's taken", () => {
    const rows = objectToRows({ NODE: "a", X: "b" });
    const typing = rows.map((r) => (r.name === "X" ? { ...r, name: "NODE" } : r));
    expect(typing.map((r) => r.value)).toEqual(["a", "b"]);
    expect(repeatedNames(typing)).toEqual(["NODE"]);
    const done = typing.map((r, i) => (i === 1 ? { ...r, name: "NODE_ENV" } : r));
    expect(rowsToObject(done)).toEqual({ NODE: "a", NODE_ENV: "b" });
    expect(done.map((r) => r.id)).toEqual(rows.map((r) => r.id));
  });
  it("leaves out rows without a name", () => {
    expect(rowsToObject([pairRow("", "v")])).toBeUndefined();
    expect(rowsToObject([pairRow(" A ", "v"), pairRow()])).toEqual({ A: "v" });
  });
});

describe("reloading on pushes", () => {
  it("reloads while the engine keeps pushing, and never two at once", async () => {
    vi.useFakeTimers();
    try {
      let running = 0;
      let most = 0;
      let loads = 0;
      const r = reloader(async () => {
        most = Math.max(most, ++running);
        await new Promise((ok) => setTimeout(ok, 300));
        running--;
        loads++;
      }, 200);
      for (let i = 0; i < 40; i++) {
        r.soon();
        await vi.advanceTimersByTimeAsync(50);
      }
      // 2 seconds of pushes every 50 ms: put off each time, it would not have loaded at all.
      expect(loads).toBeGreaterThanOrEqual(3);
      expect(most).toBe(1);
      r.stop();
      const at = loads;
      await vi.advanceTimersByTimeAsync(5000);
      expect(loads - at).toBeLessThanOrEqual(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("arrow keys", () => {
  it("wrap round and ignore other keys", () => {
    expect(nextIndex("ArrowRight", 2, 3)).toBe(0);
    expect(nextIndex("ArrowUp", 0, 3)).toBe(2);
    expect(nextIndex("Home", 2, 3)).toBe(0);
    expect(nextIndex("End", 0, 3)).toBe(2);
    expect(nextIndex("a", 0, 3)).toBeNull();
    expect(nextIndex("Home", 0, 0)).toBeNull();
  });
});
