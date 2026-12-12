import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AssistantIcon } from "../src/renderer/icons.js";

describe("AssistantIcon", () => {
  it("is a decorative svg", () => {
    const html = renderToStaticMarkup(createElement(AssistantIcon, { size: 16 }));
    expect(html).toContain("<svg");
    expect(html).toContain('aria-hidden="true"');
  });
  it("is outline only when not filled", () => {
    expect(renderToStaticMarkup(createElement(AssistantIcon, { filled: false }))).not.toContain("fill-opacity");
  });
  it("fills the bubble softly when filled", () => {
    const html = renderToStaticMarkup(createElement(AssistantIcon, { filled: true }));
    expect(html).toContain('fill-opacity="0.18"');
    expect(html).toContain('fill="currentColor"');
  });
});
