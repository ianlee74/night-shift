# Design for #306: Trigger frequency

Both changes are in the trigger inspector (the right-hand panel when a trigger is selected on a
pipeline's canvas, in Edit).

## The interval picker

One control, used in two places. A number box followed by a unit select:

```
Check every   [  2 ] [ days    ▾ ]
```

- Units: **minutes**, **hours**, **days**, **weeks**. **seconds** appears only when the saved value is
  under a minute or isn't a whole number of minutes (set in the pipeline file).
- It opens on the largest unit that divides the saved value evenly (7200 s shows as 2 hours).
- The unit's text follows the number: **minute**, **hour**, **day**, **week** when it is 1, the
  plural otherwise.
- An empty box or 0 gets a red outline and isn't saved (the stored value stays). A value under the
  minimum (1 minute) is raised to it when the box loses focus. A value under a minute that came from
  the file is shown as it is until the user edits it.

## Watch a connection

Unchanged except **Check every**: the dropdown (1 minute … 1 hour) becomes the picker. It is still
hidden while the connection hears about new work live (Slack Live updates, a watched folder).

## On a schedule

```
Repeat                       ( Every… ▾ )      ← choices: Every… / At set times

[Every…]
Every                        [ 1 ] [ weeks ▾ ]

[At set times]
At times (HH:MM)             09:00  [+]
On days (none: every day)    ☐ mon ☐ tue ☐ wed ☐ thu ☐ fri ☐ sat ☐ sun
On days of the month         [1][2][3][4][5][6][7]
(none: any day)              [8] … [28]
                             [29][30][31][Last]
In months                    ☐ jan ☐ feb ☐ mar ☐ apr ☐ may ☐ jun
(none: every month)          ☐ jul ☐ aug ☐ sep ☐ oct ☐ nov ☐ dec
Next run                     Mon 1 Feb 2027, 09:00
```

- **Repeat** is shown, not stored: **Every…** when `everySec` is set, otherwise **At set times**.
  Switching to **Every…** sets `everySec` to 1 day (86400) and clears `at`, `days`, `monthDays`,
  `months`; switching to **At set times** clears `everySec` and adds `09:00` if `at` is empty.
- **On days of the month** is a grid of toggle buttons, seven to a row, with **Last** after 31.
  Help text (the field's `?`): "A day a month doesn't have is skipped that month. Use Last for the
  end of every month."
- **Next run** is read-only text, worked out from the fields as they are now (saved or not) in the
  machine's local time. When nothing can ever match it reads **Never: no month in it has those
  days** in the warning colour. When there are no times it reads **Add a time**.
- New triggers are still made as **Watch a connection** with 5 minutes (`Pipelines.tsx` is
  unchanged). A trigger switched to **On a schedule** with nothing set shows **At set times** with
  no times, and **Next run** reads **Add a time**.

## States

| State | What shows |
| --- | --- |
| Legacy file value `everySec: 90` | **Every** `90` **seconds** |
| Legacy file value `intervalSec: 30` | **Check every** `30` **seconds** |
| `everySec` and `at` both in the file | **Repeat** shows **Every…**; the validation warning in the problems list says the times are ignored |
| Impossible month/day mix | **Next run**: **Never: no month in it has those days**; the pipeline shows the validation error |

## Canvas tooltip

- Connection trigger: "Watches github for new items. Checks every 1 day."
- Schedule: "Runs every 2 weeks." / "Runs at 09:00 on day 1, 15." /
  "Runs at 06:00 on day 1 in jan." / "Runs at 09:00 on mon, fri."

## Changes to docs/USER-GUIDE.md

- **Watching a connection**: **Check every** is "a number and a unit (minutes, hours, days or
  weeks); default 5 minutes; a file can set any number of seconds, at least 5". Drop "1, 2, 5, 10,
  15 or 30 minutes or an hour".
- **On a schedule**: rewrite the first paragraph around **Repeat**: **Every…** (`everySec`, a number
  and a unit, at least 1 minute) or **At set times** (`at`, **At times (HH:MM)**) narrowed by **On
  days** (`days`), **On days of the month** (`monthDays`: 1–31 or `last`) and **In months**
  (`months`), all combined (a day must pass each one that is set). **In months** without a day of
  the month runs every day of those months; for once a year, pick a day too. Add the examples table from the
  spec, and say: times are the machine's local time; a day a month doesn't have is skipped; **Next
  run** shows the next time; if Night Shift was closed when one or more runs fell due, the trigger
  runs once when it starts again, not once per missed run.
- **Countdown paragraph** (~line 744): "A connection trigger and a schedule set to **Every…** count
  down a full interval from their last check; a schedule set to **At set times** counts down to its
  next time."
- The Monitor step's **Check every (seconds)** text is unchanged.
