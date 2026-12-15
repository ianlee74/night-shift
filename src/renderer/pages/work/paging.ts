import { refStringMatches } from "../../../shared/reference.js";
import type { Need, WorkItem } from "./types.js";

/** How many work items the ledger loads at a time. */
export const PAGE = 25;

/**
 * Whether to ask for the next page: the list end is near, nothing is loading, and the last answer
 * (for the current `shown`) held more than `shown` rows. An answer for an older, smaller `shown`
 * has at most the new `shown` rows, so it never asks twice for the same page.
 */
export function wantMore(s: { nearEnd: boolean; loading: boolean; loaded: number | null; shown: number }): boolean {
  return s.nearEnd && !s.loading && s.loaded !== null && s.loaded > s.shown;
}

/** The `shown` after loading one more page. */
export const nextShown = (shown: number): number => shown + PAGE;

/** The first `shown` rows of a list fetched with `limit: shown + 1`; the extra row means there is more. */
export function pageOf<T>(data: T[] | null, shown: number): { rows: T[]; more: boolean } {
  if (!data) return { rows: [], more: false };
  return { rows: data.slice(0, shown), more: data.length > shown };
}

/** A row made from an open question, for an item outside the loaded rows. */
export function needRow(n: Need): WorkItem {
  return {
    id: n.work_id,
    ref: n.workRef ?? null,
    pipeline: n.pipeline ?? "",
    stage: "needs_you",
    title: n.workTitle ?? n.question,
    type: null,
    target: null,
    reason: n.question,
    running: false,
    updatedAt: n.created_at,
    createdAt: n.created_at,
    stageSince: n.created_at,
  };
}

/**
 * The loaded page, then active items older than the page, then items that wait on you and aren't
 * loaded at all (a row made from their question), deduped by id (earlier wins), newest first.
 */
export function mergeRows(page: WorkItem[], active: WorkItem[], needs: Need[], refArg?: string): WorkItem[] {
  const out = new Map<number, WorkItem>();
  for (const w of page) if (!out.has(w.id)) out.set(w.id, w);
  for (const w of active) if (!out.has(w.id)) out.set(w.id, w);
  for (const n of needs) {
    if (out.has(n.work_id)) continue;
    if (refArg !== undefined && !refStringMatches(n.workRef?.full ?? "", undefined, refArg)) continue;
    out.set(n.work_id, needRow(n));
  }
  return [...out.values()].sort((a, b) => b.id - a.id);
}
