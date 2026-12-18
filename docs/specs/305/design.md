# Design for #305: AI Trigger

Only the trigger Inspector, the canvas box and the guide change. There are no new pages.

## Trigger Inspector

### Header

`{name or id}`, then a dim tag:

- **Trigger** for `connector`;
- **Schedule** for `schedule`;
- **AI trigger** for `ai`.

### Buttons row

- **Check now**: unchanged, except for its tooltip on an AI trigger, which reads "Run it now: asks
  AI once (a paid call); the countdown starts again from now".
- **Run a test item…**: unchanged. It makes the item you type and calls no AI.

### Fields, in order, for `kind: ai`

1. **Name**, **Description** and **Id**: unchanged.
2. **Kind**: a select with **Watch a connection**, **On a schedule** and **AI on a schedule**.
3. **The schedule timing fields**: the same component as **On a schedule** (`ScheduleWhen`). Today
   that is **Every (seconds)**, **At times (HH:MM)** and **On days (none: every day)**. After #306
   it is its **Repeat** picker, interval picker, **On days of the month**, **In months** and
   **Next run** line, with the labels #306 sets.
4. **Prompt**: a textarea, 6 rows, max 40,000 characters, `data-testid="ai-trigger-prompt"`.
   - Help: "What to make each time it runs, e.g. Three blog post ideas about our product. {{date}},
     {{day}} and {{time}} fill in when it runs."
   - When empty: a red outline, and the canvas's problems list shows the validation error.
5. **Fields each item gets**: the existing `Writes` editor (the name and type rows used by
   **Fields it writes** on AI steps).
   - Help: "The AI fills these in for each item; later steps use them as {{field}}. Every item
     also gets a title and a body."
6. **Most items each time**: a number input, min 1, max 50, placeholder `5`.
   - Help: "The most items one run makes. Fewer when the pipeline is near its Most items at once."
7. **Model**: the existing `ModelSelect` with the language models list (`use="ask"`), value
   `model ?? "auto"`. Picking **Auto** clears the field.
   - Help: "Auto lets the app choose, from the AI Work (build) job's chain in Settings → AI."
8. **Key**: a monospace input.
   - Help: "Names one item from each answer, e.g. {{title}} or {{slug}}. One open item per key, so
     the same thing isn't made twice."
9. **Item title**: an input.
   - Help: "{{field}} reads the answer row. Left empty: the title the AI gave."
10. **When a key comes up again after its item ended**: the same select as schedules (**Make a
    new item after a cooldown** / **Ask me**).
11. **Cooldown (minutes)**: as for schedules, shown with cooldown.

**Connection to read**, **Read tool**, **Input**, **List in the result**, **Only results where**
and **Save from each result** are not shown for an AI trigger.

### States

- **Waiting on a provider:** the trigger's attention line (red small text under the header)
  reads "Waiting: {provider} hit its usage limit; waiting until {time}." or "Waiting: {budget} is
  used up; …".
- **Error** (a bad answer, a network failure): the attention line shows "{pipeline}: {trigger}:
  {error}", as for other triggers.
- **Check now results:** "Took in N new items." / "Nothing new." / "It was already checking.", as
  now. Refused with no space: the existing "… is working on its Most items at once (N) …" message.

## Canvas box

- **Sub line:** `AI trigger · auto`, or `AI trigger · {model}` when one is set.
- **Hover** (with no description): for example, "Runs every 1 hour, asking AI for up to 5 items:
  "Three blog post ideas about our product…"".
- **The overview diagram** (`diagram-model.ts`): the trigger's sub reads **AI trigger**.
- **The glyph** is the same as other triggers'.

## docs/USER-GUIDE.md

- Under **Triggers**, after "On a schedule", add a new `#### AI on a schedule` section. It says:
  - `kind: ai` (**AI on a schedule**) runs on the same schedule options as **On a schedule**
    (named, with a link to that section).
  - When it fires, it asks AI the **Prompt** (`prompt`). `{{date}}`, `{{day}}` and `{{time}}` fill
    in, and it also gives the AI the titles of up to 30 items it made in the last 30 days, asking
    it not to repeat them.
  - The AI answers with a list. Each row becomes one item: its title, its body and the **Fields
    each item gets** (`writes`) under their names. The row itself is the item's `data`.
  - **Most items each time** (`perRun`, default 5, at most 50) caps one run, and so does the
    space left under **Most items at once**. When the pipeline is full, the trigger waits and runs
    once when there is space, without calling AI.
  - **Key**, **Item title** and repeat/cooldown work as for schedules, reading the answer row. A
    key on a field you ask for (e.g. add a `slug` field and use `{{slug}}`) catches repeats better
    than the title.
  - **Model** (`model`): **Auto** uses the AI Work (build) job's chain. Its cost is recorded
    against the pipeline, and pipeline, project, provider and app budgets apply.
  - While a provider is paused at its usage limit, or a budget is used up, the run waits and
    happens once when it lifts. The Inspector shows "Waiting: …". Any other failure shows on the
    trigger, and it tries again at its next time.
  - When paused or stopped while the AI is answering, it makes nothing, but the call is already
    paid for.
  - It answers from the prompt alone, with no connections or web. To look things up, wire it into
    an AI Work or Decide step with **Can read**.
  - Its items can't be replied or reacted to (there is no source).
  - **Check now** makes a real AI call.
  - A short worked example in YAML: weekdays at 08:00, prompt "Three short blog post ideas about
    {{day}}'s release notes", `writes: { topic: text, slug: text }`, `key: "{{slug}}"`, and a
    cooldown of 30 days, wired into an AI Work step.
- In **On a schedule**, add one line: "To have AI make the items, use **AI on a schedule**
  (below)."
- Where the guide lists trigger kinds (the Triggers intro, and any pipeline-file reference table),
  add `ai`.
- Under the reply-to-source and react-to-source functions, say they don't work after an AI
  trigger, as after a schedule.
