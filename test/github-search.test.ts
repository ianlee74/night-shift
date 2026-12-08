import { describe, expect, it } from "vitest";
import { CONDITIONS, expandDates, isAdvanced, parseSearch, sayAll, triggerQuery, writeSearch, type Search } from "../src/shared/github-search.js";

/** The trigger search designer's model: GitHub search text in, conditions out, and back. */

const now = new Date("2026-12-08T12:00:00Z");

describe("what a trigger sends", () => {
  it("is open issues unless the search says otherwise, with Night Shift's own syntax turned into GitHub's", () => {
    expect(triggerQuery("label:bug", now)).toBe("is:issue is:open label:bug");
    expect(triggerQuery("is:pr is:merged", now)).toBe("is:pr is:merged");
    expect(triggerQuery("type:any state:any label:x", now)).toBe("label:x");
    expect(triggerQuery("updated:>=@today-14d created:<@today-2w closed:@today", now)).toBe("is:issue is:open updated:>=2026-11-24 created:<2026-11-24 closed:2026-12-08");
    expect(expandDates("@today-1d", now)).toBe("2026-12-07");
  });
});

describe("the designer's model", () => {
  it("reads a search into conditions and writes it back the same", () => {
    const q = 'is:issue is:open repo:o/app org:acme label:bug,crash -label:wontfix no:assignee updated:>=@today-14d author:@me -linked:pr comments:>5 in:title "save file" crash';
    const s = parseSearch(q);
    expect(s).toMatchObject({
      kind: "issue",
      state: "open",
      where: [
        { type: "repo", value: "o/app" },
        { type: "org", value: "acme" },
      ],
      words: '"save file" crash',
      other: [],
    });
    expect(s.conds.map((c) => [c.id, c.value, !!c.neg])).toEqual([
      ["label", "bug,crash", false],
      ["label", "wontfix", true],
      ["no-assignee", "", false],
      ["updated", ">=@today-14d", false],
      ["author", "@me", false],
      ["linked-pr", "", true],
      ["comments", ">5", false],
      ["in", "title", false],
    ]);
    expect(writeSearch(s)).toBe(q);
    expect(sayAll(s)).toBe(
      'open issues in o/app, the org acme, labelled bug or crash, not labelled wontfix, with no one assigned, updated in the last 14 days, opened by me, without a linked pull request, with more than 5 comments, (words in the title), containing "save file" crash',
    );
  });

  it("keeps what it can't show as it was typed", () => {
    const s = parseSearch("label:bug sort:created-asc -no:label status:Todo");
    // status:Todo (an issue status) isn't a checks value, so it stays text too.
    expect(s.other).toEqual(["sort:created-asc", "-no:label", "status:Todo"]);
    expect(writeSearch(s)).toBe("is:issue is:open label:bug sort:created-asc -no:label status:Todo");
    expect(isAdvanced("(repo:a/b OR repo:a/c) label:x")).toBe(true);
    expect(isAdvanced('label:"help wanted"')).toBe(false);
  });

  it("an empty search is open issues in the project's repos, and both kinds and all states can be picked", () => {
    const s = parseSearch("");
    expect(sayAll(s)).toBe("open issues in the project's repos");
    expect(writeSearch({ ...s, kind: "any", state: "any" })).toBe("type:any state:any");
    expect(parseSearch("type:any state:any")).toMatchObject({ kind: "any", state: "any" });
    expect(parseSearch("is:pr is:merged")).toMatchObject({ kind: "pr", state: "merged" });
  });

  it("quotes labels and values with spaces", () => {
    const s: Search = { ...parseSearch(""), conds: [{ id: "label", value: 'help wanted,"good first issue",bug' }, { id: "milestone", value: "Version 2" }] };
    const q = writeSearch(s);
    expect(q).toBe('is:issue is:open label:"help wanted","good first issue",bug milestone:"Version 2"');
    expect(parseSearch(q).conds).toEqual([
      { id: "label", value: '"help wanted","good first issue",bug' },
      { id: "milestone", value: "Version 2" },
    ]);
  });

  it("every condition round-trips and says something", () => {
    for (const d of CONDITIONS) {
      const value = d.fixed ? "" : d.input === "choice" ? Object.keys(d.choices!)[0]! : d.input === "date" ? ">=@today-7d" : d.input === "number" ? ">5" : d.input === "user" ? "octocat" : "x";
      for (const neg of d.negatable ? [false, true] : [false]) {
        const s: Search = { ...parseSearch(""), conds: [{ id: d.id, value, ...(neg ? { neg } : {}) }] };
        const back = parseSearch(writeSearch(s));
        expect(back.conds, `${d.id}${neg ? " (not)" : ""}`).toEqual(s.conds);
        expect(back.other).toEqual([]);
        expect(d.say(value, neg)).toBeTruthy();
      }
    }
  });
});
