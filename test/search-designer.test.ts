import { describe, expect, it } from "vitest";
import { editSearch, follow, modelOf, type SearchModel } from "../src/renderer/pages/pipeline/search-model.js";
import { CONDITIONS, readDate, sayAll, unfinished, writeDate, type Search } from "../src/shared/github-search.js";

/** The designer and the trigger's query going round: each edit is written to the query and read back from it, as on the page. */
const edit = (m: SearchModel, fn: (s: Search) => Search): SearchModel => {
  const next = editSearch(m, fn(m.s));
  return follow(next, next.query);
};
const add = (m: SearchModel, id: string) => edit(m, (s) => ({ ...s, conds: [...s.conds, { id, value: CONDITIONS.find((c) => c.id === id)!.start ?? "" }] }));
const value = (m: SearchModel, v: string) => edit(m, (s) => ({ ...s, conds: s.conds.map((c, i) => (i === s.conds.length - 1 ? { ...c, value: v } : c)) }));

describe("the search designer", () => {
  it("adds every condition in its menu, and leaves one without a value out of the query (B4)", () => {
    for (const d of CONDITIONS) {
      const m = add(modelOf("is:issue is:open"), d.id);
      expect(m.s.conds, d.id).toHaveLength(1);
      expect(sayAll(m.s)).toMatch(unfinished(m.s.conds[0]!) ? /…$/ : /[^…]$/);
      if (unfinished(m.s.conds[0]!)) expect(m.query).toBe("is:issue is:open");
    }
    const m = value(add(modelOf(""), "author"), "octocat");
    expect(m.query).toBe("is:issue is:open author:octocat");
  });

  it("adds a repo row before its name is typed (B4)", () => {
    const m = edit(modelOf(""), (s) => ({ ...s, where: [{ type: "repo", value: "" }] }));
    expect(m.s.where).toHaveLength(1);
    expect(m.query).toBe("");
  });

  it("keeps a space while it's being typed (B5)", () => {
    const words = edit(modelOf(""), (s) => ({ ...s, words: "save " }));
    expect(words.s.words).toBe("save ");
    expect(words.query).toBe("is:issue is:open save");
    expect(value(add(modelOf(""), "milestone"), "Version ").s.conds[0]!.value).toBe("Version ");
  });

  it("keeps the kind of date picked until a day is chosen (B6)", () => {
    let m = add(modelOf(""), "created");
    for (const mode of ["since", "before", "between", "ago", "last"] as const) {
      m = value(m, writeDate({ ...readDate(m.s.conds[0]!.value), mode }));
      expect(readDate(m.s.conds[0]!.value).mode).toBe(mode);
      expect(m.query).not.toMatch(/created:(>=|<|\.\.)?(\s|$)/);
    }
    m = value(m, writeDate({ ...readDate(m.s.conds[0]!.value), mode: "between", a: "2026-01-02" }));
    expect(m.query).toBe("is:issue is:open");
    m = value(m, writeDate({ ...readDate(m.s.conds[0]!.value), b: "2026-02-03" }));
    expect(m.query).toBe("is:issue is:open created:2026-01-02..2026-02-03");
    // Cleared to type another number, it doesn't turn into 1.
    expect(readDate(writeDate({ ...readDate(">=@today-7d"), n: "" }))).toMatchObject({ mode: "last", n: "" });
  });

  it("reads a query changed from outside afresh, and leaves an open one in peace", () => {
    const m = add(modelOf("label:bug"), "author");
    expect(follow(m, m.query)).toBe(m);
    expect(follow(m, "is:pr").s).toMatchObject({ kind: "pr", conds: [] });
  });

  it("leaves a date it can't show as it was typed", () => {
    expect(edit(modelOf("created:>2024-01-01T10:00"), (s) => ({ ...s, words: "x" })).query).toBe("is:issue is:open created:>2024-01-01T10:00 x");
    expect(edit(modelOf("created:*..2024-01-01"), (s) => ({ ...s, words: "x" })).query).toContain("created:*..2024-01-01");
  });
});
