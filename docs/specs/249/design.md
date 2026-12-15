# Design for #249: kind icons on canvas boxes

**Owner: please pick Option A or Option B in a review or comment on this pull request.** Please
also answer the open questions in `intent.md` if the working assumptions there are wrong. Nothing
is built until you choose.

The drawings are to scale in characters, not pixels. A box is 200px wide; its header is 30px (a
title line and a sub line); each output row is 20px; there is 6px below the last row. `●` is an
output's dot on the right edge. Glyphs come from the Add panel: Decide ◆, AI Work ✦, Action ➤,
Monitor ◷, Ask me ?, Join ⋈, Wait ◔, Trigger ↯.

## Today (no icon)

```
┌──────────────────────────────┐
│ Post the summary             │
│ Action · github/comment      │
├──────────────────────────────┤
│                        items ●
└──────────────────────────────┘
```

## Option A: small icon in the head, upper right

The icon is 13px, level with the title, 8px in from the right edge. The title ends in "…" before
it.

**One-output Action**
```
┌──────────────────────────────┐
│ Post the summary           ➤ │
│ Action · github/comment      │
├──────────────────────────────┤
│                        items ●
└──────────────────────────────┘
```

**Decide with several outputs, long title**
```
┌──────────────────────────────┐
│ Is this a bug report or a… ◆ │
│ Decide · AI                  │
├──────────────────────────────┤
│                          bug ●
│                      feature ●
│                     question ●
│                        error ●
└──────────────────────────────┘
```

**Trigger (dashed border)**, countdown above as today
```
  next check 4:05
┌ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─┐
  New issues                 ↯
│ Trigger · github             │
├ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─┤
                         items ●
└ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─┘
```

**Turned off (with the OFF tag)**: the whole box is dimmed and blurred as today, icon included
```
┌──────────────────────────────┐
│ Wait a day  OFF            ◔ │
│ Wait                         │
├──────────────────────────────┤
│                        items ●
└──────────────────────────────┘
```

**Selected:** accent border as today, and the icon turns accent colour.

## Option B: larger icon in the body, on the left

The icon is 18px in a 20px square, 10px from the left edge, level with the first output row. Port
labels end in "…" before it. No box grows: a one-output body is 26px, and the icon fits.

**One-output Action**
```
┌──────────────────────────────┐
│ Post the summary             │
│ Action · github/comment      │
├──────────────────────────────┤
│ ➤                      items ●
└──────────────────────────────┘
```

**Decide with several outputs**: the icon is on the first row only
```
┌──────────────────────────────┐
│ Is this a bug report or a f… │
│ Decide · AI                  │
├──────────────────────────────┤
│ ◆                        bug ●
│                      feature ●
│                     question ●
│                        error ●
└──────────────────────────────┘
```

**Long port label**: the label is cut short before the icon
```
├──────────────────────────────┤
│ ◷   changes_requested_by_re… ●
│                       merged ●
```

**Trigger**
```
  next check 4:05
┌ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─┐
  New issues
│ Trigger · github             │
├ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─┤
  ↯                      items ●
└ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─┘
```

**Turned off / selected:** as in Option A.

## Comparing them

| | Option A (head) | Option B (body) |
|---|---|---|
| Size | 13px, title-sized | 18px, more visible |
| Costs | about 2 characters of title | 36px of port label width |
| Busy boxes (many outputs) | no change to rows | icon on the first row; long labels cut shorter |
| Box size | unchanged | unchanged |

## States the build must check (both options)

- Edit and Live modes.
- One-output and multi-output boxes, and a box showing the built-in error and needs-you rows.
- Trigger (connection and schedule) with its countdown above.
- Turned off, with the OFF tag; turned off and selected.
- Selected, flagged (red border), and busy (Live glow), with live pills above.
- Long title and long port label.
- Dragging the box by its icon, and clicking the icon to select the box.

## Labels

- The icon's tooltip: the kind's Add-panel label: **Decide**, **AI Work**, **Action**, **Monitor**,
  **Ask me**, **Join**, **Wait**. On triggers it is **Trigger** or **Schedule**, the first word of
  the sub line.
- No other labels change.

## What changes in docs/USER-GUIDE.md

In "The canvas", after "Each trigger and step is a box; each output is a dot on its box; …", add
one sentence for the option that was chosen:

- **A:** "Each box shows its kind's symbol at the top right of its header, the same as in the
  **Add** panel (◆ Decide, ✦ AI Work, ➤ Action, ◷ Monitor, ? Ask me, ⋈ Join, ◔ Wait, ↯ Trigger);
  hover it for the kind's name."
- **B:** "Each box shows its kind's symbol on the left of its body, the same as in the **Add** panel
  (◆ Decide, ✦ AI Work, ➤ Action, ◷ Monitor, ? Ask me, ⋈ Join, ◔ Wait, ↯ Trigger); hover it for the
  kind's name."
