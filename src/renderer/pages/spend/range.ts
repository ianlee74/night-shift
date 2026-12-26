/** Spend's date ranges, in local calendar days. A day isn't always 24 hours: the clocks change twice a year. */

export type Range = "today" | "7d" | "30d" | "month" | "custom";

/** Midnight at the start of the day `n` days after `t`'s (before, when negative). */
export function dayStart(t: number, n = 0) {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
}
export const isoDay = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const parseDay = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1).getTime();
};
/** What the Custom dates start on: the last two weeks. */
export const lastTwoWeeks = (now: number) => ({ from: isoDay(dayStart(now, -13)), to: isoDay(now) });

export function rangeOf(r: Range, custom: { from: string; to: string }, now: number) {
  if (r === "today") return { from: dayStart(now), to: now };
  if (r === "7d") return { from: dayStart(now, -6), to: now };
  if (r === "30d") return { from: dayStart(now, -29), to: now };
  if (r === "month") {
    const d = new Date(now);
    return { from: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), to: now };
  }
  const from = parseDay(custom.from);
  const to = dayStart(parseDay(custom.to), 1); // the end day is included
  return { from, to: Math.max(from + 1, to) };
}
