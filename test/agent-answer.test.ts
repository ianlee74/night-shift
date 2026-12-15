import { describe, expect, it } from "vitest";
import { z } from "zod";
import { readAgentFields } from "../src/core/engine.js";

/**
 * An agent's reply ends with a JSON object. Its text fields often quote code, so the braces inside
 * its strings needn't balance (work item 333: three good triage reports read as "not JSON").
 */
const schema = z.object({ intent: z.string(), type: z.string() });
const report = (intent: string) => JSON.stringify({ intent, type: "Feature" });

describe("readAgentFields", () => {
  it("reads an answer whose text has more { than }", () => {
    const text = report("Order: Settings, then **`{update && <button className=\"upd\">`** and `{!s.full && (<><i />`.");
    expect(readAgentFields(text, schema)).toEqual({ fields: { intent: expect.stringContaining("{update &&"), type: "Feature" }, before: "" });
  });

  it("reads an answer whose text has more } than {", () => {
    const text = report("`updates()`: `if (updateReady) { if (manual) …; return; }` then } and } again.");
    expect(readAgentFields(text, schema)).toMatchObject({ fields: { type: "Feature" } });
  });

  it("reads an answer after a summary and inside a ```json fence", () => {
    const text = `I've triaged it as a {Feature}.\n\n\`\`\`json\n${report("Pushes the icons left. }")}\n\`\`\``;
    expect(readAgentFields(text, schema)).toMatchObject({ fields: { type: "Feature" }, before: "I've triaged it as a {Feature}." });
  });

  it("says when there's no JSON, and when it doesn't match", () => {
    expect(readAgentFields("No braces here", schema)).toEqual({ problem: "it has no JSON object at the end" });
    expect(readAgentFields('{"intent": 3}', schema)).toMatchObject({ problem: expect.stringContaining("intent") });
  });
});
