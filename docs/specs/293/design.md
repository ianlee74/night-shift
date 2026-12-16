# Design for #293: Stop and pause all

## Where

Pipelines page, the list card. Today:

```
┌ Pipelines ──────────────────────────────────────── [New pipeline] ┐
│ Pipeline        Last hour  In flight  Needs you  Today  …          │
│ ● Triage …                                     [Stop] [Pause]      │
```

After:

```
┌ Pipelines ──────────────────────────────────────── [New pipeline] ┐
│                               [Pause all listed] [Stop all listed] │
│ Pipeline        Last hour  In flight  Needs you  Today  …          │
│ ● Triage …                                     [Stop] [Pause]      │
```

The bar is a row of its own, right-aligned under the card header so it lines up with the rows'
Stop/Pause column. Both buttons are plain (not primary); **New pipeline** stays the one primary
button. Home (Overview) is unchanged: no bar.

## States

| State | Pause all listed | Stop all listed |
| --- | --- | --- |
| Some listed pipelines running, not paused | enabled | enabled |
| All running ones already paused | disabled | enabled |
| All listed pipelines stopped | disabled | disabled |
| Only focus-held (`ns run --only`) running ones | disabled | enabled |
| A Start/Stop/Pause (row or bulk) in progress | disabled | disabled |
| No pipelines in view ("No pipelines yet. Make one.") | bar hidden | bar hidden |

Tooltips (N is the count that would change; `1 pipeline` for one):

- **Pause all listed**, enabled: "Pause the N running pipelines listed: they take in nothing new;
  items already in them run through to the end. Unlike Pause all at the top, this sets each
  pipeline's own pause."
- **Pause all listed**, disabled: "Nothing listed to pause: only running pipelines that aren't
  paused can be paused."
- **Stop all listed**, enabled: "Stop the N running pipelines listed: nothing new comes in, and their
  items wait where they are."
- **Stop all listed**, disabled: "Nothing listed to stop: every pipeline listed is already stopped."

## Stop all listed confirmation

A system confirm dialog:

> Stop N pipelines? Nothing new comes in, and their items wait where they are until you start them
> again.

**OK** stops them; **Cancel** does nothing.

## After a press

The buttons and the row buttons disable while the calls run; then the rows reload and show the new
dots (amber for paused, red for stopped) and the row buttons read **Resume** / **Start**. If some
calls failed, a red error under the bar reads, e.g.,
"Couldn't stop 1 of 4: Release notes: Unknown pipeline". The rest stay changed.

## docs/USER-GUIDE.md

- **## Pipelines**: after the first paragraph, add:

  > **Pause all listed** and **Stop all listed**, above the list, pause or stop every pipeline the
  > list shows: with one project chosen in the side menu, only that project's pipelines; with all
  > projects shown, all of them. **Pause all listed** pauses each running pipeline that isn't paused
  > yet, as its row's **Pause** does (stopped ones are skipped). **Stop all listed** asks first, then
  > stops each running pipeline, as its row's **Stop** does. A button is greyed out when nothing listed
  > would change. There is no Start all or Resume all: use each row's **Start** or **Resume**. Home
  > doesn't have these buttons.

- **How work runs**, the **Pause all** bullet: add "It differs from **Pause all listed** on the
  Pipelines page, which pauses each listed pipeline on its own (like pressing each row's **Pause**);
  the header's **Pause all** leaves the pipelines' own pauses alone, and its Resume doesn't lift them."
