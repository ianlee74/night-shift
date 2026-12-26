/** How wide Spend's charts are drawn, so their text keeps its size in a narrow card. */

/** The widest drawing: a wider card scales it up. */
export const CHART_MAX = 760;
const CHART_MIN = 320;
/** Room for one time label. */
const LABEL_ROOM = 70;

/** The drawing's width for a card `measured` px wide (0 or undefined: not known yet). */
export const chartWidth = (measured?: number) => (measured ? Math.min(CHART_MAX, Math.max(CHART_MIN, Math.round(measured))) : CHART_MAX);

/** Every how many bars a time label is written. */
export const labelStep = (points: number, width: number) => Math.max(1, Math.ceil(points / Math.max(1, Math.floor(width / LABEL_ROOM))));

/**
 * The value axis for bars up to `max`: gridlines a round step apart (1, 2 or 5 times a power of
 * ten), the value at the top, and the decimals its labels need. `whole`: the values are counts.
 */
export function axis(max: number, whole = false): { ticks: number[]; top: number; digits: number } {
  if (!(max > 0)) return { ticks: [0, 1], top: 1, digits: 0 };
  const rough = max / 4;
  const p = 10 ** Math.floor(Math.log10(rough));
  // A hair of slack, so 0.2 / 0.1 doesn't count as more than 2.
  const nice = [1, 2, 5, 10].find((m) => m * p >= rough * (1 - 1e-9))! * p;
  const step = whole ? Math.max(1, nice) : nice;
  const n = Math.max(1, Math.ceil(max / step - 1e-9));
  const digits = Math.min(6, Math.max(0, -Math.floor(Math.log10(step) + 1e-9)));
  const ticks = Array.from({ length: n + 1 }, (_, i) => Number((i * step).toFixed(digits)));
  return { ticks, top: ticks[n]!, digits };
}
