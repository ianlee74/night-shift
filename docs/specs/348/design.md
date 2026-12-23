# Design for #348

## The title bar

```
[logo] Night Shift        (AI paused · resumes in 0:42:10)  (Update Now)  [bug] [Assistant]  [–] [□] [✕]
```

The two notices show only when they apply. The bug and Assistant buttons are always there, side by
side, whichever page is open.

### The button

| | |
| --- | --- |
| Label for screen readers | Report a bug or request a feature |
| Tooltip | Report a bug or request a feature |
| Icon | A bug seen from above: rounded body with a line down the middle, head, two feelers, three legs on each side. Outline only, 16 px, same line weight as the other icons. |
| Size and colours | The same as the Assistant button |

### States

| State | Look |
| --- | --- |
| Normal | Dim outline |
| Hover | Brighter outline on a raised background |
| Keyboard focus | The app's usual focus ring |
| Assistant open, or a report in progress | No change. It starts a report; it isn't a switch, so it is never filled in. |

It is never disabled. With no AI provider, the Assistant explains what to do.

## After a click

Nothing in the Assistant looks new. The panel shows a new conversation with `/report` in it, then
either:

- the existing reporting card ("Say what went wrong, or what you'd like"), with the
  **Reporting an issue to ianlee74/night-shift** line and **Stop reporting** under the header; or
- the existing no-provider message.

If **History** was showing, it closes.

## Changes in docs/USER-GUIDE.md

1. **The window**: in the list of buttons on the right, between **Update Now** and
   **Show the Assistant**, add the **Report a bug or request a feature** button (a bug icon), which
   starts an issue report in the Assistant. Link to
   [Reporting a problem or asking for a feature](../../USER-GUIDE.md#reporting-a-problem-or-asking-for-a-feature).
2. **The window**, on updates: "**Update Now** appears in the title bar before the Assistant button"
   becomes "before the **Report a bug or request a feature** button".
3. **Reporting a problem or asking for a feature**:
   - Start with the button: click the bug icon in the title bar (**Report a bug or request a
     feature**), or type `/report`, optionally followed by a first description.
   - Say that the button opens the Assistant in a new conversation (or the open one if nothing has
     been typed in it), that the earlier conversation stays in **History**, and that nothing is
     posted until **File issue**.
   - Say that clicking it again during a report starts another one.
   - In the paragraph on "Something went wrong on this page.", say to use the button or `/report`.

The existing text on screenshots, full screen and needing an AI provider stays true.
