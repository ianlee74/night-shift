import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CheckField, Toggle } from "../src/renderer/toggle.js";

const noop = () => {};

describe("Toggle", () => {
  it("puts the checkbox before the text and keeps the test id on the input", () => {
    const html = renderToStaticMarkup(createElement(Toggle, { on: false, onChange: noop, label: "Hide it", testid: "hide-previous" }));
    expect(html).toContain('<label class="toggle">');
    expect(html).toMatch(/<input type="checkbox"[^>]*data-testid="hide-previous"/);
    expect(html.indexOf('type="checkbox"')).toBeLessThan(html.indexOf("Hide it"));
  });
  it("has no test id by default", () => {
    expect(renderToStaticMarkup(createElement(Toggle, { on: true, onChange: noop, label: "x" }))).not.toContain("data-testid");
  });
});

describe("CheckField", () => {
  it("renders the toggle then the help, not inside a label.field", () => {
    const html = renderToStaticMarkup(createElement(CheckField, { on: false, onChange: noop, label: "Lbl", help: "Some help" }));
    expect(html.startsWith('<div class="field"><label class="toggle">')).toBe(true);
    expect(html.indexOf('type="checkbox"')).toBeLessThan(html.indexOf("Lbl"));
    expect(html.indexOf("Lbl")).toBeLessThan(html.indexOf('<span class="field-help dim">Some help</span>'));
    expect(html).not.toContain('<label class="field"');
  });
});
