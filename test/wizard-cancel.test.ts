import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WizardCancel, WizardCancelContext } from "../src/renderer/pages/settings/wizard/cancel.js";

const frame = fs.readFileSync(path.join(import.meta.dirname, "..", "src", "renderer", "pages", "settings", "wizard", "Frame.tsx"), "utf8");

describe("wizard Cancel", () => {
  it("renders a Cancel button inside a shell's context", () => {
    const html = renderToStaticMarkup(createElement(WizardCancelContext.Provider, { value: () => {} }, createElement(WizardCancel)));
    expect(html).toContain('data-testid="wizard-cancel"');
    expect(html).toContain(">Cancel<");
    expect(html).toContain("Close without finishing. Anything already saved stays.");
  });
  it("renders nothing outside a shell", () => {
    expect(renderToStaticMarkup(createElement(WizardCancel))).toBe("");
  });
  it("the shell provides it to its nav and has no ✕", () => {
    expect(frame).toContain("<WizardCancelContext.Provider value={onClose}>");
    expect(frame).toMatch(/<WizardCancel \/>/);
    expect(frame).not.toContain("wizard-close");
    expect(frame).not.toContain("✕");
  });
});
