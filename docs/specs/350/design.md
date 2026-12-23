# Design for #350: Work item research

## Where it shows

In the Assistant's conversation, between the typed `/research 915` line and the AI's answer. It
appears just above the "Asking the AI about /research…" line and stays when the answer replaces that
line.

## The card

```
┌──────────────────────────────────────────────┐
│ #915 Work item research                      │
│ Source    ianlee74/night-shift#350           │
│ Pipeline  SDLC spec                          │
│ Stage     Failed (on Dec 23, 04:38 PM)       │
└──────────────────────────────────────────────┘
```

- **First line:** `#915` is a link button with the tooltip "Open this item in Work" (the same as in the
  `/work` list), followed by the title in bold.
- **Source:** the source's full ref as a link, with the tooltip "Open in your browser". Plain text
  when there is no web address.
- **Pipeline:** its name, plain text.
- **Stage:** the app's stage label (Running, Needs you, Done, Failed, Cancelled), then in dim text when
  the research was run, using the `when` format the rest of the panel uses.

Row labels are dim. The card uses the existing `.as-card` style, has no icon and no "no AI" line, and
has `data-testid="assistant-research"`. Long titles and refs wrap (`overflow-wrap: anywhere`).

Both links are reachable with Tab. The conversation is already a live region, so screen readers
announce the card when it is added.

## States

| State | What shows |
|---|---|
| Waiting for the AI | Card, then "Asking the AI about /research…" |
| Answered | Card, then the answer and any fix buttons |
| AI call failed | Card, then the error with **Open AI calls** |
| Source with no web address | **Source** as plain text |
| Source with an address but only a made-up ref (a scheduled or test item) | **Source** with the link "Open the source" |
| No source | No **Source** row |
| Reopened from **History** | The same card, with the stage and time from when it was run |
| Unknown item, no item given, or no AI provider | No card; today's message |

## Changes to docs/USER-GUIDE.md

1. **Actions → Research** (the Work panel): after "says what to do", add that the conversation starts
   with a summary of the item that links to it and to its source.
2. **Skills → `/research [work id]`**: add, before "The answer says where the item is and why":

   > The conversation first shows a summary of the item: its number and title, its **Source** (the
   > issue, pull request or ticket it came from, when it has one), its **Pipeline** and its **Stage** at
   > that moment. The number opens the item in Work, and the source opens in your browser. The summary
   > comes from Night Shift, not the AI, so it shows even if the AI call fails, and it is still there
   > when you reopen the conversation from **History**.

No other page or label changes.
