import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PipelineName } from "../src/renderer/pages/work/PipelineName.js";
import type { PipelineLite } from "../src/renderer/pages/work/types.js";

const pipeline = { id: "fix-bugs", name: "Fix bugs" } as PipelineLite;

describe("PipelineName", () => {
  it("renders a link button for a known pipeline", () => {
    const html = renderToStaticMarkup(createElement(PipelineName, { id: "fix-bugs", pipeline, onOpen: () => {} }));
    expect(html).toContain("<button");
    expect(html).toContain('class="link wk-pipeline"');
    expect(html).toContain('data-testid="work-pipeline-link"');
    expect(html).toContain('title="Open pipeline Fix bugs"');
    expect(html).toContain(">Fix bugs<");
  });
  it("calls onOpen with the id when clicked", () => {
    const onOpen = vi.fn();
    const el = PipelineName({ id: "fix-bugs", pipeline, onOpen }) as ReactElement<{ onClick(): void }>;
    el.props.onClick();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("fix-bugs");
  });
  it("shows the id as plain text for an unknown pipeline", () => {
    const html = renderToStaticMarkup(createElement(PipelineName, { id: "gone", onOpen: () => {} }));
    expect(html).toBe('<span class="wk-soft">gone</span>');
  });
  it("shows the name as plain text without onOpen", () => {
    const html = renderToStaticMarkup(createElement(PipelineName, { id: "fix-bugs", pipeline }));
    expect(html).toBe('<span class="wk-soft">Fix bugs</span>');
  });
});
