# Plan for #306

Build these steps in order. Run `npm run typecheck` and `npm test` before each commit.

1. **Pure slot math and interval helpers.**
   - Files: `src/shared/schedule.ts` (new), `tsconfig.web.json` (add it to `include`).
   - Move `nextAt`, `lastSlot`, `nextSlot` out of `src/core/engine.ts` into the new module,
     rewritten as a month-by-month walk that also honours `monthDays` (1–31, `last`) and `months`,
     bounded at 337 months inclusive, built with `new Date(y, m, d, h, min)`. Declare its own
     structural trigger type (`{ at: string[]; days: string[]; monthDays?: …; months?: … }`): it
     can't import `core/graph.ts` under `tsconfig.web.json`.
   - Add `splitInterval`, `joinInterval`, `clampInterval`, `fmtInterval`. No Node imports.
   - Add `test/schedule-slots.test.ts`: the equivalence test against copies of the old functions,
     the monthly, yearly, leap-day, 336-month, `last`, `months`-only, impossible-schedule and helper
     cases from the spec.
   - Check: the new test passes; `npm run typecheck` passes for both configs.

2. **Schema fields.**
   - Files: `src/core/graph.ts`, `src/renderer/pages/pipeline/types.ts`.
   - Add `monthDays` and `months` as `.optional()` with **no default** (so parsed triggers and
     `graphHash` don't change), with `.describe()`; describe `everySec`, `at`, `days` and
     `intervalSec` too (the catalog shows "(no description)" for `everySec` today).
   - Before changing anything, record each sample's `graphHash` for the pinned-hash test.
   - Check: every sample in `samples/` loads with no `monthDays`/`months` key and the same
     `graphHash` (the case lives in `test/schedule-validate.test.ts`, written in step 4).

3. **Engine uses the shared math.**
   - Files: `src/core/engine.ts`.
   - Import `lastSlot`/`nextSlot` from `../shared/schedule.js` and re-export them, so existing
     imports keep working. `nextCheck`, `isDue`, `isDueSoon` keep their bodies.
   - `recheckBlocked` is not changed.
   - Add cases to `test/graph-engine.test.ts`: a weekly connection trigger is due after a week and
     not before; a monthly schedule whose last check was two months ago fires once, then waits.
   - Check: `test/graph-engine.test.ts` and `test/trigger-sharing.test.ts` pass unchanged plus the
     new cases.

4. **Validation.**
   - Files: `src/core/validate.ts`, `test/schedule-validate.test.ts` (new).
   - New error text for a schedule with no interval or times; the never-runs error; warnings for
     interval plus times, month fields without `at`, and days 29–31 without `last`.
   - Check: the new tests pass; every sample in `samples/` validates with no new errors.

5. **Interval picker and schedule inspector.**
   - Files: `src/renderer/pages/pipeline/IntervalPicker.tsx` (new),
     `src/renderer/pages/pipeline/Inspector.tsx`. (No component tests exist in the repo; the
     picker's logic is the pure helpers tested in step 1.)
   - Replace the connection trigger's **Check every** select with the picker (keep the label and
     the `!live` condition).
   - In the schedule branch: add **Repeat** (**Every…** / **At set times**); **Every** uses the
     picker; **At set times** shows **At times (HH:MM)**, **On days (none: every day)**, **On days
     of the month (none: any day)**, **In months (none: every month)** and the **Next run** line
     (from `nextSlot`). Switching **Repeat** clears the other mode's fields. Layout and labels as in
     `design.md`.
   - Check: in `npm run dev`, a new connection trigger can be set to 2 days
     and the YAML shows `intervalSec: 172800`; a schedule set to the 1st of each month at 08:00 shows
     the right **Next run** and, once saved and started, the right countdown.

6. **Canvas tooltip.**
   - Files: `src/renderer/pages/pipeline/boxes.ts`, `test/box-tips.test.ts`.
   - Use `fmtInterval`; add the month-day and month parts for `at` schedules.
   - Check: the new box-tip cases pass.

7. **Docs and skill catalog.**
   - Files: `docs/USER-GUIDE.md`, `docs/SPEC.md`, `src/skills/catalog.ts`,
     `skills/night-shift-pipeline/reference/catalog.md`.
   - Guide: rewrite **Check every** in "Watching a connection", the "On a schedule" section (with
     the table of examples, local time, the skipped-day rule, `months` alone meaning every day of
     those months, and the run-once-after-missed rule), a line that a long **Check every** also
     slows noticing an unblocked item, and
     the countdown paragraph (labels **Every** and **At set times** instead of **Every (seconds)** /
     **At times**). See `design.md`.
   - SPEC.md: the schedule-trigger bullet and the `nextCheck` bullet; mention
     `src/shared/schedule.ts`.
   - catalog.ts: the trigger text mentions `monthDays` and `months`. Run `npm run skill:catalog`.
   - Check: `test/user-guide.test.ts`, `test/doc-links.test.ts`, `test/forms.test.ts` pass;
     `npm run typecheck` and `npm test` pass.
