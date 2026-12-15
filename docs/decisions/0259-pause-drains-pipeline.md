# 0259: Pause drains a pipeline (#259)

**What was built.** A pipeline's own **Pause** now drains it: its triggers aren't checked and nothing new is taken in, but every item already in it runs through to the end. In `src/core/engine.ts`, `dispatch()` uses a new `stepHold(p)` (`all` > `project` > `focus`) instead of `onHold`; intake still uses `holdOf`/`onHold` (`all` > `project` > `pipeline` > `focus`). A shared `holdMessage` refuses `checkNow`, `runAgain` and `cancel(id, { again: true })` while held (`pipeline.check-now` wraps it in `bad()`). `pollConnector` takes nothing (cursor kept) from a check that was under way when Pause was pressed, unless the connector is one-pass; `fireSchedule` makes no items if held after its read. The Work page's "Held: the pipeline … is paused" box is gone. A new `drain.ts` (`drainLabel`, `drainTitle`) shows **Finishing N**, **N waiting on you** or **Empty** next to **Resume** on Home rows and the Live canvas. Tooltips, the **Pause <pipeline> only** menu title, Assistant `/pause` and `/start`, the `pipeline.pause` summary, CLI help, USER-GUIDE, SPEC and PIPELINE-GRAPHS were reworded.

**Decisions taken** (the owner hasn't answered the intent's open questions; these are the spec's assumptions):
- Only a pipeline's own Pause drains. Pause all and a project's pause still hold every step: they are the kill switch for AI spend. A pipeline outside an `ns run --only` focus stays fully held.
- `stepHold` is its own predicate, not `holdOf(p) !== "pipeline"`, so a pipeline both paused and outside the focus is held by the focus rather than draining.
- Start now and test items run in a paused pipeline (they are already in flight, and test items let a new version be tried while old work drains); test items still stop before every action.
- Run again and Cancel and run again make a new real item, so they count as intake and are refused; the cancel is refused before anything is cancelled.
- A check racing the pause leaves its items at the source via the existing "left" path, so Resume finds them again; one-pass connectors still take theirs, since they won't redeliver.
- The drain note counts `running` and `needs_you` only; items stopped before a step count under Finishing rather than adding a paused-branch count to `runs.overview`.

**Alternatives turned down:**
- Making Pause all and project pauses drain too: would remove the one-click way to stop all spend (left as a possible follow-up menu item).
- Keeping Pause as "hold everything": that is what **Stop** already does, and the owner wanted a way to empty a pipeline before replacing it.
- Blocking test items while paused: would stop the new version being tried during the drain.

**Notes:** the Pause all / project-pause test asserts `b` is never sent and items stay `running` instead of checking `stepRuns`. The Inspector no longer uses `pausedPipelines` (prop type kept). Typecheck and `npm test` passed (1311 passed, 6 skipped); the plan's manual `npm run dev` check was not done.
