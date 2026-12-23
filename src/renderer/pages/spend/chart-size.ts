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
