/** Pure helpers for Preview's scale and panning (no React). */

export type PreviewView = "fit" | "wide" | "hidden";
export interface Size {
  w: number;
  h: number;
}

/** The drawing's scale: fits the width (never above 1), but not below `minScale`. */
export function previewScale(_view: PreviewView, avail: number, w: number, minScale = 0): number {
  const fit = Math.min(1, avail / Math.max(1, w));
  return Math.max(minScale, fit);
}

/** Keeps the drawing's edges from coming inside the box's edges. box and drawing are in screen pixels. */
export function clampPan(offset: { x: number; y: number }, box: Size, drawing: Size): { x: number; y: number } {
  const one = (o: number, b: number, d: number) => (d <= b ? 0 : Math.min(0, Math.max(b - d, o)));
  return { x: one(offset.x, box.w, drawing.w), y: one(offset.y, box.h, drawing.h) };
}

/** Whether the drawing is bigger than the box, so dragging shows something. */
export function pannable(box: Size, drawing: Size): boolean {
  return drawing.w > box.w + 0.5 || drawing.h > box.h + 0.5;
}
