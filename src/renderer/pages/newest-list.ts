/** A list shown newest first and loaded a page at a time, that gains rows at the top while you read further down. */
export interface Paged<T> {
  rows: T[];
  /** Whether there are older rows that aren't loaded. */
  more: boolean;
}

/**
 * The newest page loaded again: it replaces the top of the list and what was loaded further back
 * stays. When so much is new that the page doesn't reach the old rows, the list starts over from the
 * page, since what lies between isn't loaded.
 */
export function takeNewest<T extends { id: number }>(cur: Paged<T> | null, page: Paged<T>): Paged<T> {
  const oldest = page.rows.at(-1)?.id;
  if (!cur?.rows.length || oldest === undefined || oldest > cur.rows[0]!.id) return page;
  const older = cur.rows.filter((r) => r.id < oldest);
  return { rows: [...page.rows, ...older], more: older.length ? cur.more : page.more };
}

/** A page of rows older than `before`, added at the end; dropped when the list no longer ends there. */
export function addOlder<T extends { id: number }>(cur: Paged<T>, before: number, page: Paged<T>): Paged<T> {
  return cur.rows.at(-1)?.id === before ? { rows: [...cur.rows, ...page.rows], more: page.more } : cur;
}
