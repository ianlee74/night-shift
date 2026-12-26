/** Names with values (environment variables, headers), edited as rows. A row keeps its place while its name is being typed. */

export interface PairRow {
  /** Stays the same for the row's life, so React keeps the box you're typing in. */
  id: number;
  name: string;
  value: unknown;
}
let next = 1;
export const pairRow = (name = "", value: unknown = ""): PairRow => ({ id: next++, name, value });

/** What's saved: rows with a name. Two rows with one name: the last counts (the form says so). */
export function rowsToObject(rows: PairRow[]): Record<string, unknown> | undefined {
  const named = rows.filter((r) => r.name.trim());
  return named.length ? Object.fromEntries(named.map((r) => [r.name.trim(), r.value])) : undefined;
}

export const objectToRows = (v: unknown): PairRow[] => Object.entries((v && typeof v === "object" ? v : {}) as Record<string, unknown>).map(([k, x]) => pairRow(k, x));

/** Names used by more than one row. */
export function repeatedNames(rows: PairRow[]): string[] {
  const names = rows.map((r) => r.name.trim()).filter(Boolean);
  return [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
}
