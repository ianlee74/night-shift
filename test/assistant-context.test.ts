import { describe, expect, it } from "vitest";
import { discussedPipelines, mentionedPipelines, pickVersions, planComparison, versionTokens } from "../src/renderer/assistant/context.js";

/** Builds 1 to 17: 1.0.1 to 1.0.9, then 1.2.10 to 1.2.17. */
const versions = Array.from({ length: 17 }, (_, i) => ({ version: i + 1, label: i < 9 ? `1.0.${i + 1}` : `1.2.${i + 1}` })).reverse();

describe("the versions a question names", () => {
  it("reads labels and build numbers", () => {
    expect(versionTokens("compare 1.2.3 and 1.2.7")).toEqual(["1.2.3", "1.2.7"]);
    expect(versionTokens("What changed since v1.2.17?")).toEqual(["1.2.17"]);
    expect(versionTokens("versions 12 and 15")).toEqual(["12", "15"]);
    expect(versionTokens("builds 12, 15, and 16")).toEqual(["12", "15", "16"]);
    expect(versionTokens("version 12 to 15")).toEqual(["12", "15"]);
    expect(versionTokens("v12 vs v15")).toEqual(["12", "15"]);
    expect(versionTokens("Build 4 against 1.0.2, then version 4 again")).toEqual(["4", "1.0.2"]);
    expect(versionTokens("version 1.2.3 with 9.")).toEqual(["1.2.3", "9"]);
  });

  it("doesn't count other numbers", () => {
    for (const text of ["why did #12 fail?", "it cost $1.20", "version 1.2", "1.2.17.4", "claude-1.2.3", "1.2.3-beta", "Night Shift 2.2.11", "Night Shift version 3", "Night Shift v2.2.11", "Night Shift v3", "wait 12 and 15 minutes", "version #12", "rebuild 12", "the build-12 machine"])
      expect(versionTokens(text), text).toEqual([]);
  });

  it("sorts them into a pipeline's versions and unknown ones", () => {
    expect(pickVersions(["1.2.17", "3", "17", "1.3.17", "99", "1.0.3"], versions)).toEqual({
      known: [{ version: 3, label: "1.0.3" }, { version: 17, label: "1.2.17" }],
      unknown: ["1.3.17", "99"],
    });
  });

  const inbox = { id: "inbox", name: "Inbox", versions };
  const plan = (tokens: string[], extra: Partial<Parameters<typeof planComparison>[0]> = {}) => planComparison({ tokens, candidates: [inbox], room: 5, ...extra });
  const pairs = (p: ReturnType<typeof planComparison>) => p.attach.map((a) => [a.args.from, a.args.to]);

  it("compares two or more versions, oldest first", () => {
    const two = plan(["1.0.7", "1.0.3"]);
    expect(two.attach).toEqual([{ cmd: "pipeline.diff", args: { id: "inbox", from: "1.0.3", to: "1.0.7" }, optional: true }]);
    expect(two.context).toContain('"Inbox" (id inbox)');
    expect(two.context).toContain("1.0.3 to 1.0.7");
    expect(pairs(plan(["5", "3", "4"]))).toEqual([["1.0.3", "1.0.4"], ["1.0.4", "1.0.5"]]);
    const four = plan(["3", "4", "5", "6"]);
    expect(four.attach).toHaveLength(2);
    expect(four.context).toMatch(/1\.0\.6 of .* wasn't compared/);
    const some = plan(["3", "4", "1.2.99"]);
    expect(pairs(some)).toEqual([["1.0.3", "1.0.4"]]);
    expect(some.context).toContain("has no version 1.2.99; its versions run from 1.0.1 to 1.2.17.");
  });

  it("compares one version with the saved pipeline, and with the draft when it has unsaved changes", () => {
    const one = plan(["1.0.3"]);
    expect(one.attach).toEqual([{ cmd: "pipeline.diff", args: { id: "inbox", from: "1.0.3" }, optional: true }]);
    expect(one.since).toBeUndefined();
    expect(plan(["1.0.3"], { editor: { pipeline: "inbox", dirty: true } }).since).toBe("1.0.3");
    expect(plan(["1.0.3"], { editor: { pipeline: "inbox", dirty: false } }).since).toBeUndefined();
    expect(plan(["1.0.3"], { editor: { pipeline: "other", dirty: true } }).since).toBeUndefined();
  });

  it("attaches nothing when an unknown version leaves fewer than two", () => {
    for (const tokens of [["1.2.99"], ["1.0.3", "1.2.99"]]) {
      const p = plan(tokens, { editor: { pipeline: "inbox", dirty: true } });
      expect(p.attach).toEqual([]);
      expect(p.since).toBeUndefined();
      expect(p.context).toContain("has no version 1.2.99");
    }
    expect(plan([])).toEqual({ attach: [], context: "" });
    expect(plan(["3"], { candidates: [] })).toEqual({ attach: [], context: "" });
  });

  it("keeps to the room left and says what wasn't compared", () => {
    const one = plan(["3", "4", "5"], { room: 1 });
    expect(pairs(one)).toEqual([["1.0.3", "1.0.4"]]);
    expect(one.context).toContain("no room to compare 1.0.4 to 1.0.5");
    expect(plan(["3", "4"], { room: 0 }).attach).toEqual([]);
  });

  it("takes the pipeline that knows the most of them, the earlier one on a tie", () => {
    const review = { id: "review", name: "Review", versions: versions.slice(-3) };
    expect(plan(["2", "5"], { candidates: [review, inbox] }).attach[0]!.args.id).toBe("inbox");
    expect(plan(["2", "3"], { candidates: [review, inbox] }).attach[0]!.args.id).toBe("review");
  });
});

describe("the pipelines an Assistant conversation is about", () => {
  it("lists the pipelines its answers were sent with, newest first, each once", () => {
    expect(
      discussedPipelines([
        { kind: "you" },
        { kind: "ai", answer: { attached: [{ cmd: "pipeline.live", args: { id: "old" } }, { cmd: "work.list", args: { pipeline: "old", limit: 30 } }, { cmd: "engine.summary" }] } },
        { kind: "designer" },
        { kind: "ai", answer: { attached: [{ cmd: "work.research-data", args: { id: 4 } }], item: { pipeline: "item-one" } } },
        { kind: "ai", answer: { attached: [{ cmd: "runs.list", args: { pipeline: "new" } }, { cmd: "pipeline.show", args: { id: "old" } }], editing: { pipeline: "edited" } } },
      ]),
    ).toEqual(["edited", "new", "old", "item-one"]);
    expect(discussedPipelines([{ kind: "you" }, { kind: "ai", answer: { attached: [{ cmd: "work.show", args: { id: 3 } }] } }])).toEqual([]);
    expect(discussedPipelines([{ kind: "ai", answer: { attached: [{ cmd: "pipeline.diff", args: { id: "compared", from: "1.0.1" } }] } }])).toEqual(["compared"]);
  });

  it("finds pipelines named in a question, by id or name, as whole words", () => {
    const list = [
      { id: "ai-ready-issues", name: "Night Shift - AI Build Issues" },
      { id: "docs", name: "Docs" },
      { id: "ai", name: "AI" },
    ];
    expect(mentionedPipelines("Split night shift - ai build issues in two", list)).toEqual(["ai-ready-issues"]);
    expect(mentionedPipelines("what does ai-ready-issues do? and docs?", list)).toEqual(["ai-ready-issues", "docs"]);
    // Part of a word, or a name too short to tell, doesn't count.
    expect(mentionedPipelines("the docstring and the ai", list)).toEqual([]);
  });
});
