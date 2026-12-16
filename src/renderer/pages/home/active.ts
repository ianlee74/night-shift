/** The fields of an overview row that the Home filter looks at. */
export interface ActiveRow {
  inFlight: number;
  errors: number;
}

/** Rows with work in flight (running or waiting on you), in the given order. */
export const activeOnly = <T extends ActiveRow>(rows: T[]): T[] => rows.filter((r) => r.inFlight > 0);

/** What Home leaves out: how many rows aren't shown, and how many of those have problems to fix. */
export function hiddenCounts(all: ActiveRow[]): { hidden: number; withProblems: number } {
  const idle = all.filter((r) => r.inFlight <= 0);
  return { hidden: idle.length, withProblems: idle.filter((r) => r.errors > 0).length };
}
