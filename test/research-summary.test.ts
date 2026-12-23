import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { researchSummary, ResearchSummary, type ResearchInfo, type ResearchItem } from "../src/renderer/assistant/ResearchSummary.js";
import { itemRef } from "../src/shared/reference.js";

const AT = 1_700_000_000_000;
const WEB = "https://github.com/o/r/issues/350";

/** An item as work.research-data returns it, its ref worked out the same way. */
const item = (connector: string, ref: string, url?: string, data?: unknown): ResearchItem => ({
  title: "Broken",
  stage: "needs_you",
  origin: { connector, ref, url: url ?? null },
  ref: connector ? itemRef({ connector, ref, url, data }) : null,
});

describe("researchSummary", () => {
  it("is a snapshot of the item", () => {
    expect(researchSummary(12, item("gh", "o/r#350", WEB), "Fixes", AT)).toEqual({ work: 12, title: "Broken", pipeline: "Fixes", stage: "needs_you", at: AT, source: { text: "o/r#350", url: WEB } });
  });

  it.each<[string, ResearchItem, ResearchInfo["source"]]>([
    ["no connector", item("", "o/r#350", WEB), undefined],
    ["no ref", item("gh", "", WEB), undefined],
    ["no origin", { title: "T", stage: "done" }, undefined],
    ["a scheduled result without a URL", item("c", "daily@1700000000000#0"), undefined],
    ["a scheduled result with a URL", item("c", "daily@1700000000000#0", WEB), { text: "Open the source", url: WEB }],
    ["a scheduled run", item("c", "daily@1700000000000"), undefined],
    ["a test item without a URL", item("c", "test-1a2b3c4d"), undefined],
    ["a test item with a URL", item("c", "test-1a2b3c4d", WEB, { number: 350 }), { text: "Open the source", url: WEB }],
    ["a test item with a URL that isn't a web one", item("c", "test-1a2b3c4d", "file:///c:/x"), undefined],
    ["a full ref with its number", item("gh", "o/r#350", WEB), { text: "o/r#350", url: WEB }],
    ["a full ref without a URL", item("gh", "o/r#350"), { text: "o/r#350" }],
    ["a bare number", item("ado", "350", WEB), { text: "#350", url: WEB }],
    ["no number or tag", item("c", "r1", WEB), { text: "r1", url: WEB }],
    ["a javascript: URL", item("gh", "o/r#350", "javascript:alert(1)"), { text: "o/r#350" }],
    ["a file: URL", item("c", "r1", "file:///c:/x"), { text: "r1" }],
  ])("source with %s", (_what, it, source) => {
    const info = researchSummary(1, it, "P", AT);
    expect(info.source).toEqual(source);
    expect("source" in info).toBe(source !== undefined);
  });
});

describe("ResearchSummary", () => {
  const render = (info?: ResearchInfo) => renderToStaticMarkup(createElement(ResearchSummary, { info, onWork: () => {} }));
  const info: ResearchInfo = { work: 12, title: "Broken <thing>", pipeline: "Fixes", stage: "needs_you", at: AT };

  it("links to the item and its source", () => {
    const html = render({ ...info, source: { text: "o/r#350", url: WEB } });
    expect(html).toMatch(/<button[^>]*title="Open this item in Work"[^>]*>#12<\/button>/);
    expect(html).toContain("Broken &lt;thing&gt;");
    expect(html).toContain("Fixes");
    expect(html).toContain("Needs you");
    const links = html.match(/<a [^>]*>[^<]*<\/a>/g);
    expect(links).toHaveLength(1);
    expect(links![0]).toContain(`href="${WEB}"`);
    expect(links![0]).toContain('target="_blank"');
    expect(links![0]).toContain('rel="noreferrer"');
    expect(links![0]).toContain(">o/r#350<");
  });

  it("shows a source with no URL as text", () => {
    const html = render({ ...info, source: { text: "o/r#350" } });
    expect(html).toContain("o/r#350");
    expect(html).not.toContain("<a ");
  });

  it("has no Source row without a source", () => {
    const html = render(info);
    expect(html).not.toContain("Source");
    expect(html).not.toContain("<a ");
  });

  it("shows an unknown stage as it is, and nothing for a damaged save", () => {
    expect(render({ ...info, stage: "odd" })).toContain("odd");
    expect(render()).toBe("");
  });
});
