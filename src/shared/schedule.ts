// Pure schedule maths shared by the engine and the pipeline inspector. No Node imports: the
// renderer's tsconfig includes this file.

export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const;

/** The parts of a schedule trigger that decide its times. */
export interface SlotSchedule {
  at: string[];
  days: string[];
  monthDays?: (number | "last")[];
  months?: string[];
}

/** How many months the walk covers, counting the current one: 28 years (the weekday calendar repeats) plus one. */
export const MAX_MONTH_WALK = 337;

/** Counts the months a walk visited (for tests). */
export interface WalkCounter {
  n: number;
}

function parseAt(at: string[]): [number, number][] {
  const out: [number, number][] = [];
  for (const a of at) {
    const [h, m] = a.split(":").map(Number);
    if (h === undefined || m === undefined || !Number.isFinite(h) || !Number.isFinite(m)) continue;
    out.push([h, m]);
  }
  return out;
}

/** The days of month (y, m0) that pass the `days` and `monthDays` filters, ascending, no duplicates. */
function candidateDays(t: SlotSchedule, y: number, m0: number): number[] {
  const last = new Date(y, m0 + 1, 0).getDate();
  const md = t.monthDays ?? [];
  let days: number[];
  if (md.length) {
    const set = new Set<number>();
    for (const d of md) {
      if (d === "last") set.add(last);
      else if (d >= 1 && d <= last) set.add(d);
    }
    days = [...set].sort((a, b) => a - b);
  } else {
    days = Array.from({ length: last }, (_, i) => i + 1);
  }
  if (t.days.length) days = days.filter((d) => t.days.includes(WEEKDAYS[new Date(y, m0, d).getDay()]!));
  return days;
}

function monthOk(t: SlotSchedule, m0: number) {
  return !t.months?.length || t.months.includes(MONTHS[m0]!);
}

/** The latest scheduled moment at or before `now`, for a schedule with `at` times. */
export function lastSlot(t: SlotSchedule, now: number, counter?: WalkCounter): number | null {
  const times = parseAt(t.at);
  if (!times.length) return null;
  const base = new Date(now);
  for (let i = 0; i < MAX_MONTH_WALK; i++) {
    const first = new Date(base.getFullYear(), base.getMonth() - i, 1);
    const y = first.getFullYear();
    const m0 = first.getMonth();
    if (counter) counter.n++;
    if (!monthOk(t, m0)) continue;
    const days = candidateDays(t, y, m0);
    let best: number | null = null;
    for (const d of days) {
      for (const [h, m] of times) {
        const ms = new Date(y, m0, d, h, m).getTime();
        if (ms <= now && (best === null || ms > best)) best = ms;
      }
    }
    if (best !== null) return best;
  }
  return null;
}

/** The earliest scheduled moment after `now`, for a schedule with `at` times. */
export function nextSlot(t: SlotSchedule, now: number, counter?: WalkCounter): number | null {
  const times = parseAt(t.at);
  if (!times.length) return null;
  const base = new Date(now);
  for (let i = 0; i < MAX_MONTH_WALK; i++) {
    const first = new Date(base.getFullYear(), base.getMonth() + i, 1);
    const y = first.getFullYear();
    const m0 = first.getMonth();
    if (counter) counter.n++;
    if (!monthOk(t, m0)) continue;
    const days = candidateDays(t, y, m0);
    let best: number | null = null;
    for (const d of days) {
      for (const [h, m] of times) {
        const ms = new Date(y, m0, d, h, m).getTime();
        if (ms > now && (best === null || ms < best)) best = ms;
      }
    }
    if (best !== null) return best;
  }
  return null;
}

// --- intervals ---

export type IntervalUnit = "seconds" | "minutes" | "hours" | "days" | "weeks";

export const UNIT_SECONDS: Record<IntervalUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
  days: 86400,
  weeks: 604800,
};

/** A seconds value as a number and the largest unit that divides it evenly. */
export function splitInterval(sec: number): { n: number; unit: IntervalUnit } {
  if (Number.isInteger(sec) && sec > 0) {
    for (const unit of ["weeks", "days", "hours", "minutes"] as const) {
      if (sec % UNIT_SECONDS[unit] === 0) return { n: sec / UNIT_SECONDS[unit], unit };
    }
  }
  return { n: sec, unit: "seconds" };
}

/** A number and unit as seconds; null for an empty, zero, negative or invalid number. */
export function joinInterval(n: number | string | null | undefined, unit: IntervalUnit): number | null {
  if (n === null || n === undefined || n === "") return null;
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return null;
  const sec = Math.round(v * UNIT_SECONDS[unit]);
  return sec > 0 ? sec : null;
}

/** Raise `sec` to `min` when it is lower. */
export function clampInterval(sec: number, min: number): number {
  return sec < min ? min : sec;
}

/** "5 minutes", "1 hour", "2 days", "1 week", "90 seconds". */
export function fmtInterval(sec: number): string {
  const { n, unit } = splitInterval(sec);
  return `${n} ${n === 1 ? unit.slice(0, -1) : unit}`;
}
