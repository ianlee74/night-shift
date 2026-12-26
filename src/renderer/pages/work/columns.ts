/** Which of the ledger's columns fit. */
export interface Columns {
  ref: boolean;
  step: boolean;
  runTime: boolean;
}

/**
 * Beside the inspector there isn't room for every column: Step goes first, then Run time (the
 * inspector shows both), then Ref, so Cost isn't cut off. `width` in px; 0 when it isn't known yet.
 * `extra`: whether the step, run time and cost are known at all.
 */
export function columnsFor(width: number, extra: boolean): Columns {
  const w = width || Infinity;
  return { step: extra && w >= 860, runTime: extra && w >= 740, ref: w >= 640 };
}

/** How many columns come before Run time and Cost: #, Title, Pipeline, Stage and Age, and those that are shown of Ref and Step. */
export const leadColumns = (c: Columns) => 5 + (c.ref ? 1 : 0) + (c.step ? 1 : 0);
