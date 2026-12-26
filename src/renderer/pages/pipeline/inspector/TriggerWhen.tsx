import { Field, FieldGroup } from "../../../components";
import { nextSlot } from "../../../../shared/schedule";
import { IntervalPicker } from "../IntervalPicker";
import type { Trigger } from "../types";
import { List } from "./editors";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const;

/** The next time a schedule with set times fires, worked out from its fields as they are now. */
function NextRun({ t }: { t: Trigger }) {
  if (!t.at?.length) return <span>Add a time</span>;
  const next = nextSlot({ at: t.at, days: t.days ?? [], monthDays: t.monthDays, months: t.months }, Date.now());
  if (next === null) return <span style={{ color: "var(--warn, #c80)" }}>Never: no month in it has those days</span>;
  return <span>{new Date(next).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</span>;
}

/** The timing fields a schedule and an AI trigger share. */
export function ScheduleWhen({ t, set }: { t: Trigger; set(patch: Partial<Trigger>): void }) {
  return (
    <>
      <Field label="Repeat">
        <select
          value={t.everySec ? "every" : "at"}
          data-testid="repeat"
          onChange={(e) =>
            e.target.value === "every"
              ? set({ everySec: 86400, at: [], days: [], monthDays: undefined, months: undefined })
              : set({ everySec: undefined, at: t.at?.length ? t.at : ["09:00"] })
          }
        >
          <option value="every">Every…</option>
          <option value="at">At set times</option>
        </select>
      </Field>
      {t.everySec ? (
        <Field label="Every">
          <IntervalPicker value={t.everySec} min={60} onChange={(everySec) => set({ everySec })} testid="every" />
        </Field>
      ) : (
        <>
          <FieldGroup label="At times (HH:MM)">
            <List value={t.at ?? []} onChange={(at) => set({ at })} placeholder="09:00" />
          </FieldGroup>
          <Field label="On days (none: every day)">
            <div>
              {DAYS.map((d) => (
                <label key={d} style={{ marginRight: 8 }}>
                  <input type="checkbox" checked={(t.days ?? []).includes(d)} onChange={(e) => set({ days: e.target.checked ? [...(t.days ?? []), d] : (t.days ?? []).filter((x) => x !== d) })} /> {d}
                </label>
              ))}
            </div>
          </Field>
          <Field label="On days of the month (none: any day)" help="A day a month doesn't have is skipped that month. Use Last for the end of every month.">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, auto)", gap: 4, justifyContent: "start" }}>
              {[...Array.from({ length: 31 }, (_, i) => i + 1), "last" as const].map((d) => {
                const on = (t.monthDays ?? []).includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    className={on ? "primary" : ""}
                    aria-pressed={on}
                    onClick={() => {
                      const next = on ? (t.monthDays ?? []).filter((x) => x !== d) : [...(t.monthDays ?? []), d];
                      set({ monthDays: next.length ? next : undefined });
                    }}
                  >
                    {d === "last" ? "Last" : d}
                  </button>
                );
              })}
            </div>
          </Field>
          <Field label="In months (none: every month)">
            <div>
              {MONTHS.map((m) => (
                <label key={m} style={{ marginRight: 8 }}>
                  <input
                    type="checkbox"
                    checked={(t.months ?? []).includes(m)}
                    onChange={(e) => {
                      const next = e.target.checked ? [...(t.months ?? []), m] : (t.months ?? []).filter((x) => x !== m);
                      set({ months: next.length ? next : undefined });
                    }}
                  />{" "}
                  {m}
                </label>
              ))}
            </div>
          </Field>
          <Field label="Next run">
            <NextRun t={t} />
          </Field>
        </>
      )}
    </>
  );
}
