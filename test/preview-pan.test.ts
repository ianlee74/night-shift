import { describe, expect, it } from "vitest";
import { clampPan, pannable, previewScale } from "../src/renderer/pages/pipeline/preview-pan.js";

describe("previewScale", () => {
  it("with a floor never goes below it or above 1", () => {
    for (const avail of [100, 300, 552, 900, 2000]) {
      const s = previewScale("fit", avail, 920, 0.6);
      expect(s).toBeGreaterThanOrEqual(0.6);
      expect(s).toBeLessThanOrEqual(1);
    }
  });
  it("without a floor fits the width", () => {
    expect(previewScale("fit", 460, 920, 0)).toBe(0.5);
    expect(previewScale("fit", 2000, 920, 0)).toBe(1);
    expect(previewScale("wide", 300, 1000)).toBe(0.3);
  });
});

describe("clampPan", () => {
  it("keeps the drawing's edges outside the box's", () => {
    expect(clampPan({ x: 50, y: 20 }, { w: 400, h: 300 }, { w: 900, h: 700 })).toEqual({ x: 0, y: 0 });
    expect(clampPan({ x: -2000, y: -2000 }, { w: 400, h: 300 }, { w: 900, h: 700 })).toEqual({ x: -500, y: -400 });
    expect(clampPan({ x: -120, y: -60 }, { w: 400, h: 300 }, { w: 900, h: 700 })).toEqual({ x: -120, y: -60 });
  });
  it("is 0 on an axis where the drawing is smaller", () => {
    expect(clampPan({ x: -30, y: -30 }, { w: 400, h: 300 }, { w: 300, h: 700 })).toEqual({ x: 0, y: -30 });
  });
});

describe("pannable", () => {
  it("is true only when the drawing overflows the box", () => {
    expect(pannable({ w: 420, h: 200 }, { w: 400, h: 200 })).toBe(false);
    expect(pannable({ w: 420, h: 200 }, { w: 600, h: 200 })).toBe(true);
    expect(pannable({ w: 420, h: 200 }, { w: 400, h: 520 })).toBe(true);
  });
});
