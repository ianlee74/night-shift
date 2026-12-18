# Intent for #306: Trigger frequency

This is the intent comment on the issue, with its open questions settled. Nobody had answered them
when this spec was written, so each one is settled with the default given in the assessment notes.
The owner can change any of them by reviewing the spec PR.

## Summary

Make trigger frequency much more flexible. Today the longest gap you can pick is 1 hour. A user
should be able to say "once a day", "once a week", "on certain days of the week" and even "once a
month" or "once a year".

## Type and rationale

Feature. It adds new ways to schedule. What exists today works as designed, but the choice is too
narrow.

## Problem or goal

There are two kinds of trigger, and each is limited in its own way:

- **Watch a connection** (`kind: connector`): the **Check every** dropdown offers only 1, 2, 5, 10,
  15 or 30 minutes, or 1 hour (`src/renderer/pages/pipeline/Inspector.tsx` ~970). The schema
  (`intervalSec`, at least 5) has no upper limit, so the limit comes from the UI.
- **On a schedule** (`kind: schedule`): already has `everySec` (raw seconds, at least 60), **At
  times (HH:MM)** and **On days** (mon–sun). That covers daily and weekday runs. There is no monthly,
  yearly or day-of-month choice, and the interval box asks for raw seconds.

Goal: one clear way to set frequency, with friendly units (minutes, hours, days, weeks), times of
day, days of the week, and longer periods such as monthly or yearly.

## Affected areas

- `src/core/graph.ts`: the trigger schema (`intervalSec`, `everySec`, `at`, `days`).
- `src/core/engine.ts`: `nextCheck`, `isDue`, `isDueSoon`, `nextSlot`/`lastSlot`, the poll loop and
  the blocked recheck.
- `src/core/validate.ts`: the schedule rules.
- `src/renderer/pages/pipeline/Inspector.tsx` (`TriggerInspector`), `types.ts`, `boxes.ts`,
  `countdown.ts`.
- `src/skills/catalog.ts`, `skills/night-shift-pipeline/reference/catalog.md`.
- `docs/USER-GUIDE.md`, `docs/SPEC.md`.

## Acceptance

- A user can set a trigger to run daily, weekly, on chosen weekdays at a chosen time, monthly on
  chosen days of the month, or yearly in chosen months, without typing seconds.
- Connector triggers can be checked less often than hourly (up to weeks).
- Existing pipelines (`intervalSec`, `everySec`, `at`, `days`) load and behave exactly as before.
- The countdown and **Check now** still show the right next time.
- The user guide and the skill catalog describe the new options. Typecheck and tests pass.

## Open questions, settled

1. **Extend or replace the fields?** Extend. Existing YAML stays valid. Intervals are still stored
   as seconds in `intervalSec` / `everySec`, but the UI picks them as a number and a unit
   (minutes, hours, days, weeks). Schedules get two new optional fields: `monthDays` (days of the
   month, 1–31 or `last`) and `months` (`jan`–`dec`). One shared interval picker is used by both
   kinds of trigger.
2. **Cron expressions?** No. Not in this change.
3. **Time-of-day and weekday limits on connector triggers?** No. Connector triggers only get longer
   intervals. A user who needs set times reads the connection from a schedule trigger with a read
   tool, as today.
4. **Time zone?** The machine's local time, as now. The guide says so.
5. **Missed runs while the app was closed?** It runs once at the next start if a slot was missed
   since its last check, and never more than once however many slots were missed. This is what
   `at` schedules already do; it now also holds for monthly and yearly slots.
