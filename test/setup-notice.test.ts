import { describe, expect, it } from "vitest";
import { checkOnOpen } from "../src/renderer/pages/pipeline/setup-notice.js";

describe("checkOnOpen", () => {
  it("checks a just-made pipeline and one that is Not reviewed", () => {
    expect(checkOnOpen({ check: true })).toBe(true);
    expect(checkOnOpen({ unreviewed: true })).toBe(true);
    expect(checkOnOpen({ check: true, unreviewed: true })).toBe(true);
  });
  it("leaves a reviewed pipeline alone", () => {
    expect(checkOnOpen({})).toBe(false);
    expect(checkOnOpen({ check: false, unreviewed: undefined })).toBe(false);
  });
});
