import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AssistantIcon, BugIcon } from "../src/renderer/icons.js";
import { ReportButton } from "../src/renderer/ReportButton.js";

describe("BugIcon", () => {
  it("is a decorative svg that differs from the Assistant's", () => {
    const html = renderToStaticMarkup(createElement(BugIcon, { size: 16 }));
    expect(html).toContain("<svg");
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toBe(renderToStaticMarkup(createElement(AssistantIcon, { size: 16 })));
  });
});

describe("ReportButton", () => {
  it("is labelled for bugs and feature requests, and isn't a toggle", () => {
    const html = renderToStaticMarkup(createElement(ReportButton, { onReport: () => {} }));
    expect(html).toContain('aria-label="Report a bug or request a feature"');
    expect(html).toContain('title="Report a bug or request a feature"');
    expect(html).toContain('data-testid="report-issue"');
    expect(html).not.toContain("aria-pressed");
  });

  it.each([
    [0, 1], // the keyboard
    [1, 1],
    [2, 0], // the second click of a double-click
    [3, 0],
  ])("a click with detail %i reports %i time(s)", (detail, times) => {
    const onReport = vi.fn();
    // No hooks, so it can be called as a function.
    const button = ReportButton({ onReport }) as unknown as { props: { onClick: (e: { detail: number }) => void } };
    button.props.onClick({ detail });
    expect(onReport).toHaveBeenCalledTimes(times);
  });
});
