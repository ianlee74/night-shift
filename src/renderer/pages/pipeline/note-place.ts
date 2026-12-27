/** Space between the icon and the note, and between the note and the window's edge. */
const GAP = 4;
const EDGE = 8;

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Where a note opens, in the window: under its icon and lined up with it, or above when there is no
 * room under it (and more above), always inside the window.
 */
export function placeNote(icon: Rect, note: { w: number; h: number }, view: { w: number; h: number }): { left: number; top: number } {
  const under = icon.bottom + GAP;
  const above = icon.top - GAP - note.h;
  const flip = under + note.h > view.h - EDGE && icon.top > view.h - icon.bottom;
  const within = (v: number, max: number) => Math.max(EDGE, Math.min(v, max - EDGE));
  return { left: within(icon.left, view.w - note.w), top: within(flip ? above : under, view.h - note.h) };
}
