import { describe, expect, it } from "vitest";
import { clampInterval, fmtInterval, joinInterval, lastSlot, MAX_MONTH_WALK, nextSlot, splitInterval, type SlotSchedule, type WalkCounter } from "../src/shared/schedule.js";

const D = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const sch = (o: Partial<SlotSchedule>): SlotSchedule => ({ at: ["09:00"], days: [], ...o });

// The functions as they were before the slot maths moved, for the equivalence check.
const OLD_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
function oldLast(t: { at: string[]; days: string[] }, now: number): number | null {
  let best: number | null = null;
  for (let back = 0; back < 8; back++) {
    const day = new Date(now);
    day.setDate(day.getDate() - back);
    if (t.days.length && !t.days.includes(OLD_DAYS[day.getDay()]!)) continue;
    for (const at of t.at) {
      const [h, m] = at.split(":").map(Number);
      const d = new Date(day);
      d.setHours(h!, m!, 0, 0);
      const ms = d.getTime();
      if (ms <= now && (best === null || ms > best)) best = ms;
    }
    if (best !== null) return best;
  }
  return best;
}
function oldNext(t: { at: string[]; days: string[] }, now: number): number | null {
  for (let ahead = 0; ahead < 8; ahead++) {
    const day = new Date(now);
    day.setDate(day.getDate() + ahead);
    if (t.days.length && !t.days.includes(OLD_DAYS[day.getDay()]!)) continue;
    let best: number | null = null;
    for (const at of t.at) {
      const [h, m] = at.split(":").map(Number);
      const d = new Date(day);
      d.setHours(h!, m!, 0, 0);
      const ms = d.getTime();
      if (ms > now && (best === null || ms < best)) best = ms;
    }
    if (best !== null) return best;
  }
  return null;
}

describe("slot maths", () => {
  it("with only at and days, matches the old functions hour by hour", () => {
    const shapes = [
      { at: ["09:00"], days: [] },
      { at: ["08:00", "17:30"], days: [] },
      { at: ["02:30"], days: ["sun"] },
      { at: ["08:00", "23:45"], days: ["mon", "fri"] },
    ];
    // Two weeks around the spring clock change (and the autumn one in the other hemisphere).
    for (const start of [D(2026, 3, 1), D(2026, 10, 25), D(2026, 12, 28)]) {
      for (let h = 0; h < 14 * 24; h++) {
        const now = start + h * 3_600_000;
        for (const t of shapes) {
          expect(nextSlot(t, now)).toBe(oldNext(t, now));
          expect(lastSlot(t, now)).toBe(oldLast(t, now));
        }
      }
    }
  });

  it("monthly: the 1st and 15th", () => {
    const t = sch({ monthDays: [1, 15] });
    expect(nextSlot(t, D(2027, 1, 20, 12))).toBe(D(2027, 2, 1, 9));
    expect(lastSlot(t, D(2027, 1, 20, 12))).toBe(D(2027, 1, 15, 9));
  });

  it("skips a day the month doesn't have", () => {
    expect(nextSlot(sch({ monthDays: [31] }), D(2027, 4, 1))).toBe(D(2027, 5, 31, 9));
  });

  it("last is the month's last day", () => {
    const t = sch({ monthDays: ["last"] });
    expect(nextSlot(t, D(2027, 2, 10))).toBe(D(2027, 2, 28, 9));
    expect(nextSlot(t, D(2028, 2, 10))).toBe(D(2028, 2, 29, 9));
  });

  it("28 and last in a 28-day February is one slot", () => {
    const t = sch({ monthDays: [28, "last"] });
    const first = nextSlot(t, D(2027, 2, 1));
    expect(first).toBe(D(2027, 2, 28, 9));
    expect(nextSlot(t, first!)).toBe(D(2027, 3, 28, 9));
  });

  it("yearly: 1 January", () => {
    const t = sch({ monthDays: [1], months: ["jan"] });
    expect(nextSlot(t, D(2027, 3, 1))).toBe(D(2028, 1, 1, 9));
    expect(lastSlot(t, D(2027, 3, 1))).toBe(D(2027, 1, 1, 9));
  });

  it("leap day", () => {
    expect(nextSlot(sch({ monthDays: [29], months: ["feb"] }), D(2027, 3, 1))).toBe(D(2028, 2, 29, 9));
    expect(nextSlot(sch({ monthDays: [29], months: ["feb"], days: ["tue"] }), D(2027, 3, 1))).toBe(D(2028, 2, 29, 9));
  });

  it("the walk is inclusive: 336 months on is found", () => {
    const t = sch({ monthDays: [29], months: ["feb"], days: ["tue"] });
    expect(nextSlot(t, D(2028, 2, 29, 10))).toBe(D(2056, 2, 29, 9));
  });

  it("an impossible schedule gives null within 337 months", () => {
    const t = sch({ monthDays: [30], months: ["feb"] });
    const n: WalkCounter = { n: 0 };
    expect(nextSlot(t, D(2027, 1, 1), n)).toBeNull();
    expect(n.n).toBeLessThanOrEqual(MAX_MONTH_WALK);
    const b: WalkCounter = { n: 0 };
    expect(lastSlot(t, D(2027, 1, 1), b)).toBeNull();
    expect(b.n).toBeLessThanOrEqual(MAX_MONTH_WALK);
  });

  it("months alone means every day of those months", () => {
    expect(nextSlot(sch({ months: ["dec"] }), D(2027, 12, 5, 10))).toBe(D(2027, 12, 6, 9));
  });

  it("a schedule with no times has no slots", () => {
    expect(nextSlot(sch({ at: [] }), D(2027, 1, 1))).toBeNull();
    expect(lastSlot(sch({ at: [] }), D(2027, 1, 1))).toBeNull();
  });
});

describe("interval helpers", () => {
  it("splits into the largest even unit", () => {
    expect(splitInterval(60)).toEqual({ n: 1, unit: "minutes" });
    expect(splitInterval(90)).toEqual({ n: 90, unit: "seconds" });
    expect(splitInterval(300)).toEqual({ n: 5, unit: "minutes" });
    expect(splitInterval(3600)).toEqual({ n: 1, unit: "hours" });
    expect(splitInterval(7200)).toEqual({ n: 2, unit: "hours" });
    expect(splitInterval(86400)).toEqual({ n: 1, unit: "days" });
    expect(splitInterval(259200)).toEqual({ n: 3, unit: "days" });
    expect(splitInterval(604800)).toEqual({ n: 1, unit: "weeks" });
    expect(splitInterval(1209600)).toEqual({ n: 2, unit: "weeks" });
  });

  it("round-trips through join", () => {
    for (const sec of [60, 90, 300, 3600, 7200, 86400, 259200, 604800, 1209600]) {
      const { n, unit } = splitInterval(sec);
      expect(joinInterval(n, unit)).toBe(sec);
    }
  });

  it("an empty or zero number is null", () => {
    expect(joinInterval(0, "minutes")).toBeNull();
    expect(joinInterval("", "days")).toBeNull();
    expect(joinInterval(null, "days")).toBeNull();
  });

  it("clamps to a minimum", () => {
    expect(clampInterval(30, 60)).toBe(60);
    expect(clampInterval(90, 60)).toBe(90);
  });

  it("formats friendly text", () => {
    expect(fmtInterval(300)).toBe("5 minutes");
    expect(fmtInterval(3600)).toBe("1 hour");
    expect(fmtInterval(172800)).toBe("2 days");
    expect(fmtInterval(604800)).toBe("1 week");
    expect(fmtInterval(90)).toBe("90 seconds");
    expect(fmtInterval(7200)).toBe("2 hours");
  });
});
