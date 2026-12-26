import { objectToRows, repeatedNames, rowsToObject, type PairRow } from "../../pairs.js";

/**
 * Named things (the fields a step writes, the fields it saves) edited as rows. The rows are kept as
 * typed while they still say what the draft holds: a row with no name yet, or one that has another
 * row's name for a moment, stays on screen with its value although the draft can't hold it.
 */
export function shownRows(rows: PairRow[] | null, value: Record<string, unknown>): PairRow[] {
  return rows && canon(rowsToObject(rows) ?? {}) === canon(value) ? rows : objectToRows(value);
}

const canon = (o: Record<string, unknown>) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]));

/** What the draft gets from the rows. */
export const valueOf = (rows: PairRow[]): Record<string, unknown> => rowsToObject(rows) ?? {};

/** What keeps some rows out of the draft, in words, or null. */
export function rowsProblem(rows: PairRow[]): string | null {
  const twice = repeatedNames(rows);
  if (twice.length) return `Two rows are named ${twice.join(" and ")}: only the last counts.`;
  return rows.some((r) => !r.name.trim()) ? "A row with no name isn't kept." : null;
}

/** A name for a new row that no other row has. */
export function freshName(rows: PairRow[]): string {
  const have = new Set(rows.map((r) => r.name.trim()));
  for (let i = rows.length + 1; ; i++) if (!have.has(`field_${i}`)) return `field_${i}`;
}
