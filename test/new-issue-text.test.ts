import { describe, expect, it } from "vitest";
import { newIssueFromText } from "../src/codehost/tools.js";

/** create_issues' entries as a `list` field holds them: text. */
describe("an issue entry given as text", () => {
  it("reads JSON text of one object as that object", () => {
    expect(newIssueFromText('{"title":"A","body":"b"}')).toEqual({ title: "A", body: "b" });
  });
  it("reads plain text as a title line and a body", () => {
    expect(newIssueFromText("A title\n\nThe body\nmore")).toEqual({ title: "A title", body: "The body\nmore" });
  });
  it("leaves text that looks like JSON but isn't one object as text, so it fails rather than opening junk", () => {
    expect(newIssueFromText('{"title":"A","bo')).toBe('{"title":"A","bo');
    expect(newIssueFromText('["A"]')).toBe('["A"]');
  });
  it("leaves objects alone", () => {
    const o = { title: "A" };
    expect(newIssueFromText(o)).toBe(o);
  });
});
