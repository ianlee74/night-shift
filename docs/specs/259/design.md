# Design for #259: Pause drains a pipeline

There are no new screens. The changes are a draining note next to **Resume**, new tooltips, the
Work page's held box, Assistant and CLI text, and the user guide.

## Draining note

`drainLabel(inFlight, needsYou)` in `src/renderer/pages/pipeline/drain.ts`:

| State | Text | `empty` |
|---|---|---|
| `inFlight === 0` | **Empty** | true |
| `needsYou === inFlight` (> 0) | **N waiting on you** | false |
| otherwise | **Finishing N** (N = `inFlight`) | false |

The singular and plural forms are the same ("Finishing 1", "1 waiting on you").

The note's title (tooltip) for each case:

- **Empty**: "Paused and empty: no items are in flight. Change the pipeline now if you want, then
  Resume to take in new work."
- **Waiting on you**: "Paused: nothing new comes in. The items left are in Needs you, so it won't
  empty until you answer them."
- **Finishing**: "Paused: nothing new comes in. The N items already in it run through to the end.
  An item stopped before a step (Pause before, or a test item before an action) counts here until
  you let it go on: Live shows where they are."

Where it shows:

- **Home and Pipelines rows** (`PipelineRows.tsx`), in the actions cell after **Resume**, only
  when `r.heldBy === "pipeline"` and `r.running`:
  - `<span className="small dim">`, or `small ok-text` when it is empty;
  - `data-testid="ov-drain-<id>"`.
- **Canvas, Live mode** (`Pipelines.tsx`), after the **Resume** button, only when
  `live.data?.pausedBy === "pipeline"`:
  - the same span;
  - `data-testid="pipeline-drain"`;
  - built from `summary.active` and `summary.needsYou`.
- It does not show for a pipeline held by Pause all, a project's pause or a focus.
- It does not show for a pipeline paused while stopped. Its items are held by Stop, so it isn't
  draining.

The row's state dot is unchanged. It stays amber and reads "Paused".

## Tooltips

| Where | Now | New |
|---|---|---|
| Row and canvas **Pause** | "Pause: nothing new starts in this pipeline, not even Start now. Running steps finish." | "Pause: take in nothing new. Items already in it run through to the end. To hold them too, use Stop." |
| Row and canvas **Resume** | "Resume: lift the pause so its triggers and steps run again." | "Resume: check its triggers and take in new work again." |
| `App.tsx` **Pause <pipeline> only** menu item | (no title) | the new Pause text above |
| `App.tsx` **Pause all** | "Pause: no new work starts. Running turns finish." | unchanged |

## Work page held box

"Held: the pipeline <name> is paused." is removed. An item in a paused pipeline shows the same box
it would show in a pipeline that isn't paused. That is usually none, or "Held: the pipeline <name>
is stopped." These are unchanged:

- "Held: everything is paused (Pause all is on)."
- "Held: the project <name> is paused."
- "Held: not in this `ns run --only`. Lift it with Run all."

## Errors

Run again, **Cancel and run again**, `ns pipeline check-now` and `/check` on a paused pipeline
show:

- **This pipeline is paused. Resume it first.**
- Under Pause all: **Night Shift is paused. Resume it first.**
- Under a project's pause: **This pipeline's project is paused. Resume it first.**
- Outside a focus: the focus message.

## Assistant and CLI text

- `/pause <pipeline>` reply: "Paused <name>: it takes in nothing new; items already in it run
  through to the end. /resume <name> lifts it. To hold its items too, /stop <name>."
- `/start` on a paused pipeline: "It's paused, though: it takes nothing in until you /resume
  <name>."
- `src/cli/index.ts` help: `pipeline pause|resume <id>          Pauses one pipeline's intake (items already in it finish) / lifts it`
- `pipeline.pause` summary (`engine-commands.ts`): "Pauses one pipeline's intake: its triggers
  aren't checked and nothing new is taken in, while items already in it run through to the end
  (Start now and test items run too). Not saved in the pipeline."

## docs/USER-GUIDE.md changes

- **~79–94 (Pause all / Pause):**
  - Pause all: "Pause all … stops new steps everywhere; steps already running finish. It (and a
    project's pause) is the way to stop all AI work at once." It is otherwise unchanged.
  - Rewrite the pipeline **Pause** bullet:
    - its triggers aren't checked and Check now is refused;
    - items already in it **run through to the end** (Pause before, Ask me, Needs you and Most
      items at once still apply);
    - Start now and test items run;
    - Run again is refused;
    - next to Resume it shows **Finishing N**, **N waiting on you** or **Empty**;
    - when it shows Empty you can change the pipeline and Resume.

    Rewrite the Pause vs Stop comparison: Stop holds the items at their next step (except Start now
    and test items), and Pause lets them finish. Keep the rest: the dot colours, Stop lifting the
    pause, paused while stopped, copies and deletes.
- **~95 (Held (focus)):** "as Pause does" becomes "as Pause all does: triggers aren't checked and no
  new steps start".
- **~3030 (`--only`):** the same rewording.
- **~61 (stage table, `running`):** "held (a stopped pipeline, a paused pipeline, …)" drops "a
  paused pipeline".
- **~291:** the held box list drops "the pipeline paused".
- **~314–317 (Start now):** "The global pause, a paused project, a focus and the machine's limit
  still hold it. In a paused pipeline the item runs anyway, since a paused pipeline lets its items
  finish." Remove the "Held: the pipeline <name> is paused" sentence.
- **Run again** (Work page actions): add "Refused while the pipeline (or Night Shift or its
  project) is paused."
- **~577 / ~757 (trigger paused and Check now):** unchanged in meaning. Check that the wording still
  reads "nothing new is taken in".
- **~1967–1974 (When a pipeline doesn't do what you expect):**
  - "Items sit at a step" drops "paused … pipeline" from its hold list.
  - Add: "**A paused pipeline doesn't empty:** an item is waiting on you (Needs you, Ask me), or
    is stopped before a step (Pause before, a test item before an action). Answer it, or select the
    step in Live and let it go on. The note next to Resume says how many are left."
- **~2962 (`ns pipeline pause`):** the comment becomes "takes in nothing new; items already in it
  finish".
- **~2872 (`/pause`):** "Pauses everything, or one pipeline's intake / lifts the pause".
