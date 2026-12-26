import type { WorkItem } from "./types.js";

/**
 * Which lines of a long list to draw: the ones on screen and some either side. The rest are left out,
 * with blank space of the same height in their place. Lines are the list's rows, headings included.
 */

/** Lists up to this many lines are drawn whole. */
export const DRAW_ALL = 100;
/** Pixels drawn beyond each edge of the screen, so scrolling meets rows and not blank space. */
export const BEYOND = 800;

/** A stretch of the list, in pixels from its top. */
export interface Stretch {
  from: number;
  to: number;
}

/**
 * The stretch to draw when `top` to `bottom` shows. The one drawn now stays while it reaches half of
 * BEYOND past both edges, so not every pixel scrolled draws again, and a row a little higher than
 * expected can't make it go back and forth.
 */
export function stretch(top: number, bottom: number, now?: Stretch): Stretch {
  if (now && (now.from === 0 || top - now.from >= BEYOND / 2) && now.to - bottom >= BEYOND / 2) return now;
  return { from: Math.max(0, top - BEYOND), to: bottom + BEYOND };
}

/** Where each line starts, in pixels from the list's top; one more entry than there are lines, for its end. */
export function offsets(n: number, height: (i: number) => number): number[] {
  const out = [0];
  for (let i = 0; i < n; i++) out.push(out[i]! + height(i));
  return out;
}

/** Lines to draw, or blank space of `px` before line `next` (or at the end). */
export type Piece = { line: number } | { px: number; next: number };

/**
 * The lines in the stretch, with blank space for the others. The `keep` lines are drawn wherever they
 * are: the row the keyboard is on has to stay in the page to keep its focus.
 */
export function pieces(at: number[], { from, to }: Stretch, keep: number[]): Piece[] {
  const n = at.length - 1;
  const kept = new Set(keep);
  const out: Piece[] = [];
  let blank = 0;
  for (let i = 0; i < n; i++) {
    if (n <= DRAW_ALL || kept.has(i) || (at[i + 1]! > from && at[i]! < to)) {
      if (blank < i) out.push({ px: at[i]! - at[blank]!, next: i });
      out.push({ line: i });
      blank = i + 1;
    }
  }
  if (blank < n) out.push({ px: at[n]! - at[blank]!, next: n });
  return out;
}

/** A line of Work's table: an item, or the heading of a group of items with the same source reference. */
export type Line = { item: WorkItem } | { head: string; members: WorkItem[] };

/** The table's lines: every item, and with `byRef` a heading before each group. `rows` has a group's items together. */
export function linesOf(rows: WorkItem[], byRef: boolean): Line[] {
  if (!byRef) return rows.map((item) => ({ item }));
  const out: Line[] = [];
  let key: string | null = null;
  let members: WorkItem[] = [];
  for (const item of rows) {
    // Their source reference, case ignored; items without one aren't grouped.
    const ref = item.ref?.full?.toLowerCase() || null;
    if (ref && ref !== key) out.push({ head: ref, members: (members = []) });
    key = ref;
    if (ref) members.push(item);
    out.push({ item });
  }
  return out;
}
