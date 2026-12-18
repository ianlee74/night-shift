---
issue: 305
type: Feature
risk: medium
files_touched:
  - src/core/graph.ts
  - src/core/engine.ts
  - src/core/store.ts
  - src/core/validate.ts
  - src/renderer/pages/pipeline/types.ts
  - src/renderer/pages/pipeline/Inspector.tsx
  - src/renderer/pages/pipeline/boxes.ts
  - src/renderer/pages/pipeline/diagram-model.ts
  - src/renderer/pages/pipeline/fields.ts
  - src/skills/catalog.ts
  - skills/night-shift-pipeline/reference/catalog.md
  - src/host/designer.ts
  - test/graph-engine.test.ts
  - test/ai-trigger-validate.test.ts
  - test/box-tips.test.ts
  - test/trigger-description.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
  - docs/PIPELINE-GRAPHS.md
---

# Spec for #305: AI Trigger

## Goal

A new trigger kind, **AI on a schedule** (`kind: ai`). On the same schedule options as
**On a schedule**, it asks AI a prompt the user wrote, and turns the answer into zero or more work
items. Each item gets a title, a body and the fields the trigger declares, and starts the pipeline
like any other item. Keys, repeat/cooldown, **Most items at once**, pause and stop, usage limits
and budgets all work as they do for schedules and AI steps, and the cost is recorded against the
pipeline.

## Scope

1. **Schema** (`graph.ts`, renderer `types.ts`):
   - `Trigger.kind` becomes `z.enum(["connector", "schedule", "ai"])`.
   - Three new **optional** trigger fields with no defaults: `prompt`, `model` and `perRun`.
   - An exported helper, `scheduled(t)`, that is true for `schedule` and `ai`.
2. **Engine** (`engine.ts`, plus a small `store.ts` query):
   - a new `fireAi`;
   - dispatch to it from `startCheck`;
   - the Most items at once hold;
   - postponing a firing while a provider or budget is blocked;
   - Run again;
   - every `kind === "schedule"` check that is about timing changes to `scheduled(t)`.
3. **Validation** (`validate.ts`): checks for the new kind, and AI-trigger items can't be replied
   or reacted to. `requirements.ts` needs no change; a test proves it.
4. **Inspector and canvas** (`Inspector.tsx`, `boxes.ts`, `diagram-model.ts`, `fields.ts`): the
   kind option, the AI fields, the box label and tooltip, and the field offers.
5. **What the designer knows** (`src/skills/catalog.ts`, the regenerated `catalog.md`,
   `designer.ts`).
6. **Docs:** `docs/USER-GUIDE.md` (a new "AI on a schedule" section under Triggers), `docs/SPEC.md`
   and `docs/PIPELINE-GRAPHS.md`.

## Non-goals

- **No read grants, web or tools for the trigger's AI.** It answers from the prompt alone. A
  grant-based AI call today needs a work item, a step run and a workspace folder (`answer_` →
  `aiRun`). To look things up, wire the trigger into an AI step that has **Can read** grants.
- **No new AI job (task kind).** It uses the existing **build** job's chain. Adding a `TASK_KINDS`
  entry would mean failover settings, Settings → AI and guide changes.
- **No new timing rules.** The AI kind uses the schedule timing exactly as it stands when it is
  built, including what #306 adds (`monthDays`, `months`, the interval picker).
- **No samples.** A sample pipeline can follow later; the guide gives a worked example instead.
- **No change** to connector or schedule triggers' behaviour, or to **Run a test item…**, which
  still makes the item you type without calling AI.

## Behaviour

### Schema (`src/core/graph.ts`)

- `kind: z.enum(["connector", "schedule", "ai"])`.
- New fields. Each is optional with no `.default()`, so parsing an existing pipeline gives no new
  keys and its `graphHash` stays the same. Each has a `.describe()` for the catalog:
  - `prompt: z.string().max(40_000).optional()`, described as "AI triggers: what to make each time.
    {{date}}, {{day}} and {{time}} fill in when it runs."
  - `model: z.string().min(1).optional()`, described as "AI triggers: auto (left out) lets the app
    choose; otherwise provider or provider/model."
  - `perRun: z.number().int().min(1).max(50).optional()`, described as "AI triggers: the most
    items one firing makes. Left out: 5."
- Reused as they are: `everySec`, `at`, `days` (and #306's `monthDays`/`months`), `key`, `title`,
  `save`, `repeat` and `writes`. For an AI trigger, `writes` declares the fields each answer row
  carries, and each becomes an item field of that name and type.
- Ignored for `ai`: `connector`, `tool`, `input`, `items`, `filter`, `query`, `intervalSec`,
  `changedItems`, `whenBack`, `hidePrevious` and `untrusted`. Validation warns when `connector`,
  `tool`, `items` or `filter` is set on one (see Validation).
- `export const scheduled = (t: Pick<Trigger, "kind">) => t.kind === "schedule" || t.kind === "ai";`
- `graphOf` is unchanged: `prompt`, `model` and `perRun` change what runs, so they stay in the
  graph, and editing them makes a new version, as with a step's prompt.
- Renderer `types.ts`: `kind: "connector" | "schedule" | "ai"`, plus `prompt?: string`,
  `model?: string` and `perRun?: number`.

### Timing (`engine.ts`)

`isDue`, `nextCheck` and `isDueSoon` (engine.ts ~3534–3557) test only `kind === "connector"`, and
treat everything else as a schedule. `triggerTimes` (~2121) uses `nextCheck`, and its `live` flag
needs `connector`. So `ai` gets schedule timing with no change there (#306 keeps these rules).
These places switch to `scheduled(t)`:

- `pollDue`'s baseline for `at` schedules that have never run (line ~2029): an AI trigger with
  `at` times also starts counting from when it is first seen, and doesn't fire at once.
- `startCheck` (line ~2051): `t.kind === "ai" ? this.fireAi(p, t, now) : t.kind === "schedule" ?
  this.fireSchedule(…) : this.pollConnector(…)`.

### Firing: `fireAi(p, t, now)`

1. **Hold checks, before any spend.** Budgets and held providers are refused inside `askFull`,
   before any call (see Blocked provider). Here:
   - space: `room = p.maxItems ? p.maxItems − itemsInProgress − itemsWaiting : Infinity`. The
     trigger is already held by `heldByLimit` when `room ≤ 0` (see Most items at once), so here
     `room ≥ 1`, except with **Check now**'s force, where `room ≤ 0` makes nothing and says why;
   - `cap = min(t.perRun ?? 5, room)`.
2. **Mark the firing:** `setTriggerState(p.id, t.id, st.cursor, now)`, as `fireSchedule` does.
3. **Prompt:**
   - `fillTemplate(t.prompt, …)` with `date` (local `YYYY-MM-DD`), `day` (`mon`…`sun`) and `time`
     (local `HH:MM`). Any other `{{…}}` fills in empty, as in a schedule's title.
   - Then, when this trigger has made items in the last 30 days, append: "Made by this trigger
     recently (avoid making the same thing again unless the prompt asks for it):" and up to 30 of
     their titles, newest first. These come from a new `store.recentTitles(pipeline, trigger,
     sinceMs, limit)`: titles of `work` rows with that pipeline and trigger, test items left out.
   - Then: "Make at most {cap} items. Make none if there is nothing worth making."
4. **System:** "You make work items for a Night Shift pipeline from the owner's prompt. Each item
   you return starts the pipeline once."
5. **Schema:**

   ```ts
   z.object({
     items: z.array(z.object({
       title: z.string().min(1).max(200).describe("The item's title."),
       body: z.string().optional().describe("The item's text, if it needs more than the title."),
       ...writeShape(t.writes),
     })).max(cap),
   })
   ```

   A field in `writes` named `title` or `body` would clash with these, so validation rejects it.
6. **Call:**

   ```ts
   this.ai.askFull(routeOfModel(t.model, "build"), { prompt, schema, system },
     { pipeline: p.id, worker: t.id, stage: "trigger", task: "build" })
   ```

   - `routeOf(step, task)` is refactored to `routeOfModel(model, task)`, which takes the model
     string; `routeOf` calls it.
   - There is no `workId` or `stepRun`. The call is recorded like any AI call, against the
     pipeline (and so its project), with worker = the trigger id and stage `trigger`, so it shows
     in usage and counts toward every budget that covers the pipeline.
7. **After the answer:**
   - If the pipeline is now paused or on hold (`onHold`), or no longer running, make nothing and
     log "AI trigger {id}: made nothing; the pipeline was paused while AI was answering." The call
     is already paid for.
   - Rows beyond `cap` (if the model ignores the limit) are dropped.
8. **Each row `r` at index `i`, in order:**
   - `key = t.key ? fillTemplate(t.key, walk(r)) : null`, where `walk` reads the row by path, as in
     `fireSchedule`. An empty filled key counts as no key.
   - With a key, the same checks as `fireSchedule`:
     - an open item with that key → skip the row;
     - `repeat.mode === "cooldown"` and the last firing for the key is within `cooldownMin` → skip;
     - `needs-you` → make the item held, with the same "came up again" Needs you question
       (**Run** / **Skip**).
   - The `leftBehind` / `since` logic is **not** used: AI rows can't be read again later.
   - Before making each item (held ones excepted), check `hasSpace`. When it's gone, the rest of
     the rows are dropped and the log says how many.
   - Make the item with `newItem`:
     - `title`: `t.title ? fillTemplate(t.title, walk(r)) : r.title`. If that is empty,
       `${t.name ?? t.id} ${i + 1}`.
     - `body`: `r.body`.
     - `url`: none. `connector`: `""`. `data`: the row `r`.
     - `ref`: `key ?? \`${t.id}@${now}#${i}\``.
     - `fields`: each `writes` key present in `r`, then `save` (path → field, read from `r`).
   - With a key, `setTriggerKey(p.id, t.id, key, id)`.
   - `trust` is not passed, as for a no-tool schedule's items (`fireSchedule` passes none), so
     they get `createItem`'s default. The text comes from the owner's own prompt.
9. **Result:** a firing that makes nothing is not an error. The canvas's **Check now** message
   reports "Nothing new." or "Took in N new items.", as now.

### Blocked provider or budget: postpone, don't fail

- **Where a block comes from:**
  - `AiGateway.route` (ai.ts ~741) throws before any provider is called, so nothing is spent:
    - `scopeBlocked(pipeline, project)` (an app, project or pipeline budget);
    - a `ProviderBlocked` when every candidate is held (usage limit, lost sign-in, provider
      budget).
  - A provider can also fail mid-call with `code` `usage_limit` or `signed_out`.
- **Classification is shared with steps.** The test at engine.ts ~1857–1862 (`instanceof
  ProviderBlocked`, else a `usage_limit`/`signed_out` code turned into a `ProviderBlocked` until
  `min(now + 60 s, ai.blocked(provider).until)`) moves into a private helper,
  `heldBy(e): ProviderBlocked | null`. The step failure path and `fireAi` both use it.
- **`fireAi`** wraps the `askFull` call. On an error where `heldBy(e)` is a block:
  - it restores the trigger's previous `last_poll` (`setTriggerState(p.id, t.id, st.cursor,
    st.last_poll)`), so the trigger stays due;
  - it records `aiHeldUntil[key] = block.until` in an in-memory map on the engine;
  - it rethrows the `ProviderBlocked`.
- **`startCheck`'s catch** (engine.ts ~2053) checks `e instanceof ProviderBlocked` first:
  - it sets the attention text to `${p.name}: ${t.name ?? t.id}: Waiting: ${e.message}`;
  - it logs the message, and does **not** call `setTriggerState(…, cursor, now)`.

  Any other error keeps today's handling. Because the block is thrown, not returned, the `.then`
  that clears attention never runs. So the Inspector shows "Waiting: …", and `checkTrigger`
  (Check now) returns that text as its `error`.
- **`pollDue`** skips an AI trigger while `now < aiHeldUntil[key]`, unless `force` (Check now and
  `checkNow`) is set. A forced check goes through: `route` refuses again with no spend, and the
  user sees the waiting text. Once the time passes, the trigger is due (its last check is still
  the old one) and fires **once**, even if several slots passed.
- **`triggerTimes`** reports `next: aiHeldUntil[key]` for a held AI trigger, so the countdown shows
  when it will try again.
- **Clearing:** on a firing that isn't blocked, the map entry is deleted, and the `.then` clears
  the attention text.
- **After an app restart** the map is empty. The trigger tries on the next tick, `route` refuses
  without spending, and the map is filled again: one refused try per restart.
- **Any other error** (a bad answer, a network failure) goes through `startCheck`'s existing catch:
  the attention text shows the error, `last_poll` becomes now, and the trigger waits for its next
  slot. A failing AI trigger therefore doesn't call again every tick.

### Most items at once

- `heldByLimit` (line ~2095) holds an AI trigger like a schedule with a tool. The condition becomes
  `t.kind === "ai" ? false : t.kind === "schedule" ? !t.tool : …`, where `false` means it is never
  exempt. So when the pipeline has no space, an AI trigger isn't fired, nothing is spent, and its
  last check stays as it was, so it fires once space frees up.
- `checkTrigger` (Check now) already refuses with the "is working on its Most items at once"
  message in that case.

### Run again (line ~2950)

- `src` = the saved row (`data`) for `scheduled(t)`, so `save` is read from the row again, and the
  key is re-bound for `scheduled(t)`.
- The `writes` fields come back from the saved row too: for an AI trigger, `fields` also takes
  each `writes` key from `data`.
- Run again never calls AI.

### Validation (`src/core/validate.ts`)

- The schedule block (line ~206) runs for `scheduled(t)`. Its messages say "Schedule" for
  `schedule` and "AI trigger" for `ai`:
  - error when it has no interval and no times (#306's wording);
  - #306's other schedule checks apply too.
- New, for `kind: ai`:
  - error `AI trigger "<id>" needs a prompt.` when `prompt` is empty or only spaces;
  - error `AI trigger "<id>" writes "title" (or "body"), which every item already has; rename
    the field.`;
  - warning `AI trigger "<id>" has no key, so it may make the same thing again. A key such as
    {{title}} stops that.`;
  - warning `AI trigger "<id>" ignores its connection, read tool, list path and filter; they are
    for schedules.`, when any of `connector`, `tool`, `items` or `filter` is set;
  - warning `AI trigger "<id>" runs every <n>; each run is a paid AI call.`, when `everySec` is
    under 900 (15 minutes).
- The connection checks at line ~203 (`!t.connector && (t.kind === "connector" || t.tool)`) and
  ~204 skip `ai`.
- Reply to source (~375) and react to source (~393): `scheduled(t)` replaces `t.kind ===
  "schedule"`, so a pipeline fed by an AI trigger that replies or reacts gets the existing "can't
  be replied to" / "can't take an emoji reaction" error.
- Untrusted text (~402) and repos (~405): `ai` gives `false` and `[]` (no outside text, no repo).
- `requirements.ts` (~115) only acts for `schedule` with `list_issues`, and is unchanged; a test
  shows an AI trigger adds no requirement.
- Templates: `validate.ts` doesn't check the templates in a trigger's `key` or `title` today, and
  doesn't check its `prompt` either. So `{{date}}`, `{{day}}`, `{{time}}` and row fields are never
  flagged.
- `engine.ts:385` (project repo checks for schedule tools) stays `t.kind !== "schedule"` →
  continue, which already skips `ai`.

### Inspector (`Inspector.tsx`)

See design.md for the labels and layout.

- **Kind** gets a third option, **AI on a schedule** (`ai`). Adding a trigger is unchanged: the
  Add panel's single **Trigger** entry (`addTrigger` in `Pipelines.tsx`) still makes a `connector`
  trigger, and the user picks the kind. `glyphOf(kind, trigger)` gives every trigger the same
  icon.
- The header tag: `Trigger`, `Schedule` or `AI trigger`.
- The schedule timing fields (today **Every (seconds)**, **At times (HH:MM)** and **On days**;
  after #306, its **Repeat** picker and the rest) are moved into a `ScheduleWhen` component in the
  same file, and shown for both kinds.
- For `ai`, below them: **Prompt**, **Fields each item gets** (the existing `Writes` editor),
  **Most items each time**, **Model** (the existing `ModelSelect`, with use `"ask"`), **Key**,
  **Item title**, **When a key comes up again after its item ended** and **Cooldown (minutes)**.
- The connector-only branch (`t.kind === "connector" ? … : …` at ~951) becomes a three-way choice,
  so `ai` never shows **Connection to read**.
- Switching the kind to `ai` clears `connector`, `tool`, `input`, `items` and `filter`, and sets
  `prompt: ""`. Switching away from `ai` clears `prompt`, `model` and `perRun`.

### Canvas (`boxes.ts`, `diagram-model.ts`, `fields.ts`)

- `boxes.ts` `tsub`: `AI trigger · {model or "auto"}`.
- `tipOf` gets an explicit `ai` branch. Today `ai` would fall through to the step branch.
  - The timing words are the same as a schedule's (#306's `fmtInterval`, days and months).
  - Then `, asking AI for up to {perRun ?? 5} items: "{first 80 characters of the prompt}…"`.
- `diagram-model.ts` `subOf`: a trigger of kind `ai` is `"AI trigger"`, before the
  connector/schedule test.
- `fields.ts`: an AI trigger offers `data` ("the AI's answer row it was made from"), plus its
  `writes` and `save` fields, which it already offers.

### Designer and catalog

- `src/skills/catalog.ts` documents the third kind and its fields.
- `skills/night-shift-pipeline/reference/catalog.md` is regenerated with `npm run skill:catalog`.
- `src/host/designer.ts`: one sentence where it explains triggers: "`kind: ai` runs a prompt on a
  schedule and makes one item per answer row; use it when the pipeline should start from content
  AI makes, not from something outside."

## Edge cases

- **The AI returns `{ items: [] }`:** nothing is made. That isn't an error, and the firing counts,
  so the trigger waits for its next slot.
- **More rows than `cap`:** the extra rows are dropped. The schema's `.max(cap)` usually stops them
  before that.
- **Two rows with the same key in one answer:** the first makes an item. The second finds the
  first's open item and is skipped.
- **A row whose key template fills to empty** (e.g. `{{slug}}` and the row has no `slug`): it is
  treated as unkeyed, so it is always made.
- **A `writes` field the AI left out:** the item doesn't get that field. Later rules see it as
  missing, as with an AI step's answer.
- **Pause during the AI call:** nothing is made and the cost is spent (logged). On Resume, an
  interval trigger is due at its next interval; an `at` trigger waits for its next slot.
- **Pipeline stopped during the call:** the same as pause.
- **Check now:**
  - it makes a real, paid AI call; the button tooltip says so for AI triggers (design.md);
  - while the provider is blocked, it returns the "Waiting: …" text as its error;
  - with no space, it refuses with the existing message.
- **`maxItems: 1` with one item running:** `heldByLimit` holds the trigger. It fires once the item
  ends, then waits for its next slot.
- **A provider override in `model`** (e.g. `anthropic/claude-sonnet-5-5`) that is held: the build
  job's failover applies only as `routeOf` already allows for steps. Otherwise the firing is
  postponed.
- **Switching a trigger with items from `schedule` to `ai`:** old items keep their trigger id. The
  recent-titles list includes them, which is harmless.
- **Importing a file with `kind: ai` into an older Night Shift:** schema validation fails with
  "invalid enum value", as for any unknown kind.
- **`days`/`at` with `everySec` also set:** the schedule rules apply (`everySec` wins; #306 warns).

## Tests that prove it

- `test/graph-engine.test.ts`: a new `describe("AI triggers")` block, using its fake `st.ai` and
  clock. Pipelines use `{ id: "idea", kind: "ai", everySec: 3600, prompt: "Ideas for {{day}}",
  writes: { topic: "text" }, … }`:
  - **makes items:** `st.ai` returns three rows. Three items are made, with the titles, bodies,
    `topic` field and `data` from the rows. The prompt the fake received has `{{day}}` filled in
    and "Make at most 5 items".
  - **perRun and space:** with `perRun: 2`, the schema's `items.max` is 2 and only two are made
    from a 3-row answer. With `maxItems: 3` and two items in progress, cap is 1.
  - **key and cooldown:** with `key: "{{title}}"`, a second firing that returns the same title
    while the first item is open makes nothing. After the item ends, within `cooldownMin` it makes
    nothing; after it, it makes a new item. With `repeat: needs-you`, the item waits in Needs you
    with **Run** / **Skip**.
  - **recent titles:** the second firing's prompt contains the first firing's titles.
  - **no space:** with `maxItems: 1` and an item running, ticking past the interval makes no AI
    call (the fake counts calls). When the item ends, the next tick fires once.
  - **blocked provider:** the fake provider reports a usage limit until T. Ticking before T makes
    no item, doesn't move `last_poll`, and shows "Waiting:" in the trigger's attention. After T, one
    firing happens.
  - **pipeline budget used up:** the same postponement, and no call to the fake provider.
  - **pause mid-call:** with `st.gate` holding the answer, pause the pipeline and release the gate.
    No items are made, and an AI call is recorded.
  - **cost:** the recorded AI call has `pipeline` set, `worker: "idea"`, `stage: "trigger"` and no
    `workId`.
  - **error:** the fake throws a plain error. The attention shows it, `last_poll` moves to now, and
    there is no second call before the next interval.
  - **Run again:** an ended AI-trigger item runs again with the same `topic` and makes no AI call.
  - **at times:** an `at: ["09:00"]` AI trigger doesn't fire when first seen, and fires once at the
    next 09:00.
- `test/ai-trigger-validate.test.ts` (new):
  - errors for no prompt, no interval/times, and a `writes` field named `title`;
  - warnings for no key, a set `tool`, and `everySec: 300`;
  - reply-to-source after an AI trigger is an error;
  - a valid AI trigger has no errors;
  - `requirementsOf` gives nothing for an AI trigger;
  - parsing every sample gives no `prompt`/`model`/`perRun` key, and the same `graphHash` as
    before.
- `test/box-tips.test.ts`: an AI trigger's tip starts with "Runs every 1 hour" (or #306's wording)
  and contains `asking AI for up to 5 items`. Its box `sub` is `AI trigger · auto`.
- `test/trigger-description.test.ts`: the `Trigger` schema accepts `kind: "ai"` with `prompt`,
  `model` and `perRun`, and rejects `perRun: 51`.
- `test/user-guide.test.ts`, `test/doc-links.test.ts` and the catalog freshness test pass.
- `npm run typecheck` and `npm test` pass.

## Risks

- **Two-way kind checks.** Much code reads `t.kind === "schedule" ? … : connector`, or the
  reverse, so a new kind silently lands in the wrong branch. The spec lists every one found
  (engine.ts ~2029, ~2051, ~2095, ~2950, ~2958; validate.ts ~203–216, ~375, ~393, ~402–405;
  boxes.ts 35 and 61; diagram-model.ts 44; fields.ts 77; Inspector.tsx 879 and 951). The builder
  must grep for `kind ===`, `kind !==` and `"schedule"` again after #306 lands.
- **Overlap with #306 (PR #307).** It changes the same schema block, `isDue`/`nextSlot`,
  `validate.ts`'s schedule checks, the Inspector's schedule fields and `tipOf`. Build after #307
  merges. If it hasn't merged, build on main and expect conflicts in those five places.
- **Spend.**
  - Each firing, and each **Check now**, is a paid AI call. A short interval gets a validation
    warning.
  - Postponement must never become a tight loop: the `aiHeldUntil` map and `askFull`'s
    no-cost refusal for held providers are what prevent that. The blocked-provider test checks
    there is one call per lift.
  - A real error moves `last_poll` forward, so it doesn't retry every tick.
- **Cost without a work item.** AI calls with no `workId` already exist (calls for a project, such
  as describing a step). Check by hand that usage pages and pipeline budgets show and count them.
- **Duplicate content.** The key and the recent-titles list reduce repeats but can't rule them
  out, since titles from AI vary in wording. The guide advises a key on a stable field the prompt
  asks for (e.g. a `slug` in `writes`).
- **A new `stage` value.** AI calls record `stage: "trigger"`, where steps record their step kind.
  Usage views that label stages may show it raw. Check the usage page and add a label ("Trigger")
  if it has a stage map.
- **Prompt injection** is low: the prompt is the owner's own text, and there is no outside input.
  Items it makes are trusted, so later agent steps run them without the untrusted-text gate.
