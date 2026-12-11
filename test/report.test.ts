import { describe, expect, it } from "vitest";
import { isForbiddenLabel, MAX_URL, newIssueUrl, reportBody, reportLabels, reportMissing, reportReady, reportType, validShot, type ReportDraft } from "../src/shared/report.js";

const base: ReportDraft = { kind: "bug", title: "", summary: "", includeShot: true };

describe("reportMissing", () => {
  it("needs a title, summary and steps (or expected and actual) for a bug", () => {
    expect(reportMissing(base)).toEqual(expect.arrayContaining(["title", "summary"]));
    const d = { ...base, title: "T", summary: "S" };
    expect(reportReady(d)).toBe(false);
    expect(reportReady({ ...d, steps: "1. click" })).toBe(true);
    expect(reportReady({ ...d, expected: "a" })).toBe(false);
    expect(reportReady({ ...d, expected: "a", actual: "b" })).toBe(true);
  });
  it("needs why for a feature, and only title and summary for a question", () => {
    const f: ReportDraft = { ...base, kind: "feature", title: "T", summary: "S" };
    expect(reportMissing(f)).toEqual(["why"]);
    expect(reportReady({ ...f, why: "because" })).toBe(true);
    expect(reportReady({ ...base, kind: "question", title: "T", summary: "S" })).toBe(true);
  });
});

describe("reportBody", () => {
  it("has the sections, details and footer, and scrubs tokens", () => {
    const b = reportBody({ ...base, title: "T", summary: `Broke with ghp_${"a".repeat(30)}`, steps: "1. go", expected: "fine" }, { version: "2.0.0", os: "win32 10", page: "Home" }, "https://x/y.png");
    expect(b).toContain("### What happened");
    expect(b).toContain("### Steps to reproduce");
    expect(b).toContain("### Expected");
    expect(b).toContain("### Screenshot\n![Screenshot](https://x/y.png)");
    expect(b).toContain("### Details");
    expect(b).toContain("- Page: Home");
    expect(b).toContain("_Filed from the Night Shift app with /report._");
    expect(b).not.toContain("ghp_");
    expect(b).toContain("[secret]");
  });
  it("uses the feature sections", () => {
    const b = reportBody({ ...base, kind: "feature", title: "T", summary: "More", why: "Because" });
    expect(b).toContain("### What I'd like");
    expect(b).toContain("### Why");
    expect(b).not.toContain("### Details");
  });
});

describe("labels and types", () => {
  it("never allows ai-ready or triaged", () => {
    expect(isForbiddenLabel("ai-ready")).toBe(true);
    expect(isForbiddenLabel("triaged")).toBe(true);
    expect(isForbiddenLabel("from-app")).toBe(false);
  });
  it("keeps only allowed labels the repo has", () => {
    expect(reportLabels("bug", ["bug", "ai-ready", "triaged"])).toEqual(["bug"]);
    expect(reportLabels("feature", ["from-app", "enhancement", "bug"])).toEqual(["from-app", "enhancement"]);
    expect(reportLabels("question", ["from-app", "bug"])).toEqual(["from-app"]);
  });
  it("picks the type only if the repo has it", () => {
    expect(reportType("bug", ["Bug", "Task"])).toBe("Bug");
    expect(reportType("feature", ["Bug"])).toBeUndefined();
    expect(reportType("question", ["Bug", "Feature"])).toBeUndefined();
  });
});

describe("newIssueUrl", () => {
  it("encodes the title, body and labels", () => {
    const u = new URL(newIssueUrl("A & B", "line1\nline2", ["bug", "from-app"]));
    expect(u.origin + u.pathname).toBe("https://github.com/ianlee74/night-shift/issues/new");
    expect(u.searchParams.get("title")).toBe("A & B");
    expect(u.searchParams.get("body")).toBe("line1\nline2");
    expect(u.searchParams.get("labels")).toBe("bug,from-app");
  });
  it("cuts a long body to the cap", () => {
    const url = newIssueUrl("T", "x ".repeat(10_000), []);
    expect(url.length).toBeLessThanOrEqual(MAX_URL);
    expect(new URL(url).searchParams.get("body")!.endsWith("…(cut; paste the rest)")).toBe(true);
  });
});

describe("validShot", () => {
  it("accepts only plain png names", () => {
    expect(validShot("2026-01-01-abcd1234.png")).toBe(true);
    for (const bad of ["../a.png", "a/b.png", "a.b.png", "a.png.exe", "", 5]) expect(validShot(bad)).toBe(false);
  });
});
