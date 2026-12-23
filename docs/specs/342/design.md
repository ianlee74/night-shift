# Design for #342

There are no new screens, buttons or settings. The wording of three dialogs, one question and the
item's history changes, and the dialogs open again when steps are running.

`{step}` is the step's name.

## Dialogs

All three keep their titles, buttons and defaults. The list of running steps shows each item's title
with the step's name in brackets, at most six, then "…and N more".

| Dialog | Text above the list |
| --- | --- |
| **Quit Night Shift?** | Closing Night Shift stops all work. Running steps pick up again the next time it starts. An action that may have changed something asks you first. |
| **Update Night Shift?** (from **Update Now**) | Updating restarts Night Shift and stops all work. Running steps pick up again after the restart. An action that may have changed something asks you first. |
| **Update Night Shift?** (at startup, when steps are running) | Running steps stop now and pick up again after the restart. An action that may have changed something asks you first. |

With no step running, closing doesn't ask, and the startup prompt leaves this text out, as today.

## Needs you

Both questions keep the "A step failed" heading and the choices **Retry** and **Stop branch**.

| When | Question |
| --- | --- |
| An action that may have written something | {step} was running when Night Shift stopped, so it may or may not have happened. Check, then Retry to run it again or Stop branch. (unchanged) |
| The third crash in a row during the step | Night Shift stopped unexpectedly 3 times in a row while {step} was running, so it wasn't started again. Retry to run it again or Stop branch. |

If both apply, show the first: checking whether the action happened matters more.

## Item history

| When | Line |
| --- | --- |
| An AI Work step with a saved session | Night Shift restarted while {step} was running; it resumes its session. |
| Every other step that carries on | Night Shift restarted while {step} was running; it runs again. |

The existing "{step} resumed an AI run (session …)" line follows when the run starts. A step that
asks gets the question as its history line, as today.

## Changes in docs/USER-GUIDE.md

- **Errors, questions and restarts → Restarts.** Rewrite the bullet to say:
  - Steps that were running carry on by themselves, whether you quit, updated or it crashed.
  - An AI Work step resumes its session, with any feedback or note it was being sent. If the
    session can't be found, it starts again with its own prompt.
  - A Decide step, a monitor and an action that only reads run again. So do Open pull requests,
    Mark blocked, React to source, Write to the project log and Cancel other items for this
    reference.
  - Any other action asks **Retry** or **Stop branch**, because it may already have happened. This
    includes Reply to source, pushing a branch, closing pull requests and module functions.
  - After three crashes in a row during the same step, it asks instead. Quitting and updating don't
    count.
  - Steps that were waiting or paused, and questions in Needs you, stay as they were.
- **The paragraph on Update Now** (about line 183): after "Running steps pick up again after the
  restart", add that an action that may have changed something asks first, with a link to the
  section above.
- **Close quits Night Shift, and asks first when steps are running** (about line 154): no change.
  Fixing the running list makes it true.

Use the exact names the step picker shows for the built-in functions when writing the guide.
