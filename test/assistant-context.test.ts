import { describe, expect, it } from "vitest";
import { discussedPipelines, mentionedPipelines } from "../src/renderer/assistant/context.js";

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
