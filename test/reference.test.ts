import { describe, expect, it } from "vitest";
import { groupByRef, itemRef, normRef, parseRefQuery, refStringMatches } from "../src/shared/reference.js";

const label = (connector: string, ref: string, data?: unknown) => itemRef({ connector, ref, data })?.label ?? null;

describe("itemRef", () => {
  it("labels GitHub issues, PRs and releases", () => {
    expect(label("github", "o/r#204", { kind: "issue", number: 204 })).toBe("#204");
    expect(label("github", "o/r#7", { kind: "pr", number: 7 })).toBe("#7");
    expect(label("github", "o/r/releases/55", { kind: "release", tag: "v1.2.3" })).toBe("v1.2.3");
  });
  it("labels Azure DevOps and Freshdesk", () => {
    expect(label("azure-devops", "Proj#123")).toBe("#123");
    expect(label("azure-devops", "repo!45")).toBe("!45");
    expect(label("freshdesk", "98")).toBe("#98");
  });
  it("gives null where the source has no number", () => {
    expect(label("schedule", "t@1700000000")).toBeNull();
    expect(label("test", "test-ab12cd34")).toBeNull();
    expect(label("slack", "C123/1700000000.000100")).toBeNull();
    expect(label("folder", "a/b.md")).toBeNull();
  });
  it("prefers data.number and keeps full and url", () => {
    expect(itemRef({ connector: "x", ref: "p#5", url: "https://u", data: { number: 9 } })).toEqual({ label: "#9", full: "p#5", url: "https://u" });
  });
});

describe("parseRefQuery", () => {
  it("reads ref: queries", () => {
    expect(parseRefQuery("ref:1234")).toBe("1234");
    expect(parseRefQuery("REF: #1234")).toBe("1234");
    expect(parseRefQuery("ref:v1.2.3")).toBe("v1.2.3");
    expect(parseRefQuery("ref:ianlee74/night-shift#1234")).toBe("ianlee74/night-shift#1234");
    expect(parseRefQuery("ref:204 foo")).toBe("204 foo");
  });
  it("gives null for plain text and an empty value", () => {
    expect(parseRefQuery("hello")).toBeNull();
    expect(parseRefQuery("ref:")).toBeNull();
    expect(normRef(" #AB ")).toBe("ab");
  });
});

describe("refStringMatches", () => {
  it("matches exactly", () => {
    expect(refStringMatches("o/r#12345", undefined, "1234")).toBe(false);
    expect(refStringMatches("o/r#123", undefined, "1234")).toBe(false);
    expect(refStringMatches("o/r#1234", undefined, "1234")).toBe(true);
    expect(refStringMatches("repo!45", undefined, "45")).toBe(true);
    expect(refStringMatches("o/r#1234", undefined, "o/r#1234")).toBe(true);
    expect(refStringMatches("o/r/releases/1", "V1.2.3", "v1.2.3")).toBe(true);
    expect(refStringMatches("o/r#204#comment-9", undefined, "204")).toBe(false);
  });
});

describe("grouping by ref", () => {
  it("puts each reference's items together, oldest first, in the order the newest of each comes, and leaves items without one in place", () => {
    
    const r = (full: string) => ({ full, label: full.slice(full.indexOf("#")) });
    const rows = [
      { id: 9, ref: r("o/app#2") },
      { id: 8, ref: null },
      { id: 7, ref: r("o/app#1") },
      { id: 5, ref: r("O/App#2") },
      { id: 3, ref: r("o/app#1") },
    ];
    expect(groupByRef(rows).map((x) => x.id)).toEqual([5, 9, 8, 3, 7]);
  });
});
