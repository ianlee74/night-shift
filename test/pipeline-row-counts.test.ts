import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Count } from "../src/renderer/pages/home/Count.js";

describe("Count", () => {
  it("dims a zero", () => {
    expect(renderToStaticMarkup(createElement(Count, { n: 0 }))).toBe('<span class="dim">0</span>');
  });
  it("shows 1 and 42 in normal text", () => {
    for (const n of [1, 42]) {
      const html = renderToStaticMarkup(createElement(Count, { n }));
      expect(html).toBe(String(n));
      expect(html).not.toContain("dim");
    }
  });
});

describe("PipelineRows", () => {
  const src = readFileSync("src/renderer/pages/home/PipelineRows.tsx", "utf8");
  it("draws In flight and Today with Count", () => {
    expect(src).toContain("<Count n={r.inFlight} />");
    expect(src).toContain("<Count n={r.today} />");
    expect(src).not.toContain("{r.inFlight}</td>");
    expect(src).not.toContain("{r.today}</td>");
  });
  it("groups by project and keeps the project icon and tag off the rows", () => {
    expect(src).not.toContain("<ProjectIcon");
    expect(src).not.toContain("<ProjectTag");
    expect(src).toContain("groupByProject");
    expect(src).toContain("ov-group");
    expect(src).toContain("project.id === null");
  });
});
