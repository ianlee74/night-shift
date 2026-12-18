---
issue: 306
type: Feature
risk: medium
files_touched:
  - src/shared/schedule.ts
  - tsconfig.web.json
  - src/core/graph.ts
  - src/core/engine.ts
  - src/core/validate.ts
  - src/renderer/pages/pipeline/types.ts
  - src/renderer/pages/pipeline/Inspector.tsx
  - src/renderer/pages/pipeline/IntervalPicker.tsx
  - src/renderer/pages/pipeline/boxes.ts
  - src/skills/catalog.ts
  - skills/night-shift-pipeline/reference/catalog.md
  - docs/USER-GUIDE.md
  - docs/SPEC.md
  - test/schedule-slots.test.ts
  - test/schedule-validate.test.ts
  - test/interval-picker.test.ts
  - test/box-tips.test.ts
---

# Spec for #306: Trigger frequency

## Goal

Let a user set a trigger to run once a day, once a week, on chosen weekdays, monthly on chosen days
of the month, or yearly in chosen months, picking intervals as a number and a unit instead of raw
seconds. Let connection triggers be checked less often than once an hour. Existing pipelines keep
loading and behaving exactly as before.

## Scope

- **One interval picker** (a number and a unit: seconds only for an existing value under a minute,
  then minutes, hours, days, weeks). It replaces the **Check every** dropdown on connection
  triggers and the **Every (seconds)** box on schedule triggers. It still stores seconds in
  `intervalSec` / `everySec`.
- **Two new optional schedule fields**, both used only with `at` times:
  - `monthDays`: days of the month, each a whole number 1–31 or the word `last` (the month's last
    day). Empty (the default): any day.
  - `months`: `jan`–`dec`. Empty (the default): every month.
- **Slot math moved to a pure shared module** (`src/shared/schedule.ts`) so the engine and the
  inspector compute the same next time. `engine.ts` keeps exporting `lastSlot`, `nextSlot`,
  `nextCheck`, `isDue` and `isDueSoon` (re-exported or thin wrappers) so existing imports and tests
  still work.
- **The schedule inspector** gets a **Repeat** choice (**Every…** / **At set times**), the new
  **On days of the month** and **In months** fields, and a **Next run** line.
- **Validation** of the new fields, and of schedules that can never fire.
- **Canvas tooltip text** (`tipOf` in `boxes.ts`) in friendly units and with the new fields.
- **Blocked recheck** no longer skips every other poll on long intervals (see Behaviour).
- Docs: `docs/USER-GUIDE.md`, `docs/SPEC.md`, `src/skills/catalog.ts` and the regenerated
  `skills/night-shift-pipeline/reference/catalog.md`.

## Non-goals

- Cron expressions.
- Times of day or weekday limits on connection triggers (only longer intervals).
- "The first Monday of the month" style rules (nth weekday).
- Time zones other than the machine's local time.
- The Monitor step's **Check every (seconds)** box stays as it is.
- No migration: no field is renamed, removed or rewritten on save.

## Behaviour

### Schema (`src/core/graph.ts`)

- `intervalSec` (connection triggers): unchanged, whole number, at least 5, default 300. No upper
  limit (as now).
- `everySec` (schedules): unchanged, whole number, at least 60, optional.
- `at`, `days`: unchanged.
- New `monthDays: z.array(z.union([z.number().int().min(1).max(31), z.literal("last")])).default([])`.
- New `months: z.array(z.enum(["jan", …, "dec"])).default([])`.
- Both get a `.describe()` so the skill catalog lists them.
- The renderer's `types.ts` gets `monthDays?: (number | "last")[]` and `months?: string[]`.

### When a schedule with `at` times fires

A day matches when it passes every filter that is set (they are combined with AND):

- `days`: its weekday is in the list;
- `monthDays`: its day of the month is in the list, or it is the month's last day and `last` is in
  the list. A number the month doesn't have (31 in April, 29–31 in February outside leap years) is
  simply skipped that month: it does not move to another day. Use `last` for "the end of every
  month";
- `months`: its month is in the list.

On a matching day it fires at each of the `at` times, in the machine's local time, as now. So:

| Wanted | Fields |
| --- | --- |
| Every day at 9:00 | `at: ["09:00"]` |
| Weekdays at 9:00 | `at: ["09:00"]`, `days: [mon, tue, wed, thu, fri]` |
| Every month on the 1st and 15th at 8:00 | `at: ["08:00"]`, `monthDays: [1, 15]` |
| The last day of every month at 17:00 | `at: ["17:00"]`, `monthDays: [last]` |
| Every year on 1 January at 6:00 | `at: ["06:00"]`, `monthDays: [1]`, `months: [jan]` |
| Every quarter's first day | `at: ["09:00"]`, `monthDays: [1]`, `months: [jan, apr, jul, oct]` |
| Friday the 13th | `at: ["12:00"]`, `days: [fri]`, `monthDays: [13]` |

### Slot math (`src/shared/schedule.ts`)

- `nextSlot(t, now)`: the earliest matching moment after `now`; `lastSlot(t, now)`: the latest at or
  before `now`. Both take `Pick<Trigger, "at" | "days" | "monthDays" | "months">` with the two new
  fields optional (treated as empty when missing), so existing callers keep compiling.
- They walk month by month (not day by day) from `now`, skip months not in `months`, list the
  candidate days of each month (from `monthDays`, or all its days), drop those whose weekday isn't
  in `days`, then try the `at` times. The walk stops after **28 years** (336 months; the weekday
  calendar repeats every 28 years, so 29 February on a given weekday is always found) and returns
  `null` if nothing matched.
- Dates are built with the local `Date` constructor (`new Date(y, m, d, h, min)`), never by adding
  24 hours, so daylight-saving changes behave as they do today.
- With only `at` and `days` set, the results are exactly what today's functions return (a test
  compares them over a range of moments).

### Due, next check and missed runs (`src/core/engine.ts`)

- `nextCheck`, `isDue`, `isDueSoon` keep their rules:
  - connection trigger: due a full `intervalSec` after its last check;
  - schedule with `everySec`: due a full `everySec` after its last check (and at once when it has
    never run);
  - schedule with `at`: due when `lastSlot(now)` is later than its last check; the next check is
    `nextSlot(now)`.
- `everySec` still wins over `at`: a schedule with both runs on the interval (as now). Validation
  now warns about it.
- A schedule with `at` times that has never run still starts counting from when it was first seen
  (the poll loop sets its last check to now without firing), as now.
- **Missed runs:** when Night Shift starts (or the pipeline is resumed) and one or more slots passed
  since the last check, the trigger fires **once**, then waits for its next slot. This was already
  the rule for `at` schedules; the longer walk makes it hold for monthly and yearly slots too (today
  `lastSlot` looks back only 8 days). An interval trigger whose interval passed fires once too, as
  now.
- **Check now** is unchanged: it runs the trigger now; a connection trigger and an interval
  schedule count their next interval from now; an `at` schedule still fires at its next slot.
- **Blocked recheck:** `recheckBlocked` currently rereads blockers at most every
  `max(intervalSec, 5 minutes)`. Since a recheck only happens during a poll, and the blocker is
  read a few seconds after the poll's start, the next poll one interval later finds it a few
  seconds too young and skips it, so with a weekly interval blockers would be read every two weeks.
  Change the limit to `BLOCKED_RECHECK_MS` (5 minutes) alone: polls already space it out, and Check
  now or a shared early check can't reread more often than every 5 minutes.

### Validation (`src/core/validate.ts`)

- Error (as now) when a schedule has neither `everySec` nor `at`. The message changes to:
  `Schedule "<id>" needs an interval ("everySec") or times ("at").`
- Warning when a schedule has `everySec` and also `at`, `days`, `monthDays` or `months`:
  `Schedule "<id>" runs every <interval>; its times and days are ignored.`
- Warning when `monthDays` or `months` is set without `at`: they do nothing.
- Error when a schedule with `at` times can never fire (`nextSlot` returns `null` from now), e.g.
  `monthDays: [30, 31]` with `months: [feb]`:
  `Schedule "<id>" never runs: no month in it has those days.`
- Warning when `monthDays` holds 29, 30 or 31 without `last`: `Schedule "<id>" skips months that
  have no day <n>; add "last" for the end of the month.` (once, naming the smallest such day).
- Duplicate entries in `monthDays`, `months` or `days` are harmless and not flagged.

### Interval picker (`IntervalPicker.tsx`, used in `Inspector.tsx`)

- A number box and a unit select: **minutes**, **hours**, **days**, **weeks**. **seconds** is
  offered only while the saved value is under 60 seconds or isn't a whole number of minutes (a
  value set in the file), so the value shows as it is and isn't silently changed.
- Shown with the largest unit that divides the saved value evenly: 300 → 5 minutes, 7200 → 2 hours,
  86400 → 1 day, 1209600 → 2 weeks, 90 → 90 seconds.
- Changing the number or unit stores `number × unit seconds`. Values under the trigger's minimum
  (connection: 1 minute in the UI, the file still allows 5 seconds; schedule: 1 minute) are raised to
  the minimum. Empty or 0 is not saved; the box shows a red outline until it holds a number.
- Pure helpers `splitInterval(sec)` → `{ n, unit }` and `joinInterval(n, unit)` → seconds live in
  `src/shared/schedule.ts` with a friendly formatter `fmtInterval(sec)` ("5 minutes", "1 hour",
  "2 days", "1 week", "90 seconds").

### Canvas tooltip (`boxes.ts` `tipOf`)

- Connection trigger: `Checks every <fmtInterval(intervalSec)>.` (today it shows minutes only, e.g.
  "1440 minutes").
- Interval schedule: `Runs every <fmtInterval(everySec)>`.
- `at` schedule: `Runs at 09:00` + ` on mon, fri` (days) + ` on day 1, 15, last` (monthDays) +
  ` in jan, jul` (months).

### Countdown

No code change: `countdown.ts` already shows `2d 3h` beyond a day (`300d 4h` for a slot 300 days
away). It reads `next` from `nextCheck`, which now handles the new fields.

## Edge cases

- Existing YAML without `monthDays` / `months`: defaults to `[]`; behaviour identical. Saved files
  don't gain the empty fields (the graph writer already leaves out defaults; check it does for the
  new arrays).
- `monthDays: [31]`: fires in the seven 31-day months only. `[29]` in February: only in leap years.
- `monthDays: [last]` in February: the 28th, or the 29th in a leap year.
- `monthDays: [28, last]` in a 28-day February: one firing per `at` time, not two (days are deduped
  before times are tried).
- `months: [feb]`, `monthDays: [29]`: fires every four years; validation accepts it (`nextSlot`
  finds it within 28 years).
- `at` time in the spring-forward gap (e.g. 02:30 on the change night): JavaScript moves it to
  03:30 that day; it fires once. In the autumn repeated hour it fires once, at the first one. Same as
  today.
- A clock change of the machine (manual or travel): the next tick recomputes from `now`; at most one
  catch-up firing.
- App closed for months with a monthly schedule: one firing at start, not one per missed month.
- A connection trigger with a weekly interval and Live updates: the inspector still hides **Check
  every** while live; the quiet catch-up check runs at the weekly interval.
- Very long intervals (e.g. 52 weeks = 31,449,600 s) fit a JS number and SQLite integer easily; no
  timer is set for them (the tick compares times).
- `isDueSoon`'s early check stays capped at 2 minutes, so a weekly trigger is never pulled forward
  by more than that.

## Tests that prove it

- `test/schedule-slots.test.ts` (new), with `TZ` fixed in the test (or dates built in local time):
  - with only `at` and `days`, new `nextSlot`/`lastSlot` equal the old ones (copied into the test)
    for every hour across two weeks, including a DST change;
  - monthly: `monthDays: [1, 15]` from 2027-01-20 → 2027-02-01 09:00; `lastSlot` from 2027-01-20 →
    2027-01-15 09:00;
  - `[31]` from 2027-04-01 → 2027-05-31; `[last]` from 2027-02-10 → 2027-02-28, from 2028-02-10 →
    2028-02-29; `[28, last]` in Feb 2027 gives one slot;
  - yearly: `monthDays: [1], months: [jan]` from 2027-03-01 → 2028-01-01; `lastSlot` → 2027-01-01;
  - leap day: `[29]`, `[feb]` from 2027-03-01 → 2028-02-29; with `days: [tue]` it finds the next
    Tuesday 29 February (2028-02-29 is a Tuesday);
  - impossible (`[30]`, `[feb]`) → `null` for both;
  - `isDue` with `last` two months ago and a monthly schedule → true once; after `last = now` →
    false until the next slot;
  - `splitInterval` / `joinInterval` / `fmtInterval` round-trip 60, 90, 300, 3600, 86400, 604800,
    1209600.
- `test/schedule-validate.test.ts` (new): each new error and warning above, and that every sample
  in `samples/` still validates with no new error.
- `test/graph-engine.test.ts` and `test/trigger-sharing.test.ts` (existing): pass unchanged; add a
  case that a connection trigger with `intervalSec: 604800` is due a week after its last check and
  not before, and that `recheckBlocked` rereads a blocked item on each weekly poll.
- `test/interval-picker.test.ts` (new): the picker shows 7200 as 2 hours, offers seconds for 90,
  stores 3 days as 259200, raises 0 minutes to the minimum.
- `test/box-tips.test.ts` (existing): add cases for `Checks every 1 day.` and a monthly `at`
  schedule's text.
- `test/user-guide.test.ts`, `test/doc-links.test.ts` and the catalog freshness test (in `test/forms.test.ts`) pass.
- `npm run typecheck` and `npm test` pass.

## Risks

- **Slot math regressions** for existing `at`/`days` schedules (the most used kind, e.g. the
  `stuck-prs` and `weekly-digest` samples). Mitigated by the equivalence test against the old
  functions.
- **Performance:** `isDue` runs every tick for each schedule. The month-by-month walk is at most 336
  months, and in practice stops in the first one or two; a quick bench in the test keeps one call
  under 1 ms for the leap-day-on-a-Tuesday case.
- **Catch-up surprise:** with the longer look-back, a user who stopped the app for weeks gets one
  run at start for a monthly schedule, where today it would have been missed. This is the agreed
  rule and the guide says so.
- **Moving the slot math** into `src/shared/` means adding it to `tsconfig.web.json`; it must stay
  free of Node imports.
- **Blocked recheck change** makes rechecks follow polls one-to-one for intervals over 5 minutes;
  the 5-minute floor still bounds GitHub/Azure calls.
