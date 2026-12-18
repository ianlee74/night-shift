# Intent for #305: AI Trigger

This is the intent comment on the issue, with its open questions settled. Nobody had answered them
when this spec was written, so each one is settled below with a stated default. The owner can
change any of them by reviewing the spec PR.

## Summary

Add a new trigger type, an **AI trigger**, that runs on a schedule and uses AI to make the data
that starts the pipeline. Other triggers watch something outside (a connection, a folder, a
search). This one makes its own input from a prompt.

## Type and rationale

Feature. Nothing is broken. It adds a new trigger kind next to `connector` and `schedule`.

## Problem or goal

Today a trigger either watches a connection (`kind: connector`) or fires on a timer
(`kind: schedule`). When a schedule fires, it either makes one empty item titled by `title`, or
calls one fixed **read tool** and makes an item per result row (`fireSchedule`,
`src/core/engine.ts:2561`). Neither can make new content: ideas, topics, test cases, prompts and so
on, written by AI.

The workaround is a schedule with no tool, followed by an AI step. But then the item starts
empty, and one firing can never become several items. The goal is a trigger that runs an AI prompt
on a schedule and turns the answer into one or more work items that start the pipeline.

## Affected areas

- `src/core/graph.ts`: the `Trigger` schema (the `kind` enum and new fields).
- `src/core/engine.ts`: `pollDue`, `startCheck`, `heldByLimit`, a new `fireAi`, and Run again.
- `src/core/validate.ts` and `src/core/requirements.ts`: the checks for each trigger kind.
- In `src/renderer/pages/pipeline/`: `Inspector.tsx`, `boxes.ts`, `types.ts`, `diagram-model.ts`
  and `fields.ts`.
- What the designer and the Assistant know: `src/skills/catalog.ts`,
  `skills/night-shift-pipeline/reference/catalog.md` and `src/host/designer.ts`.
- Docs: `docs/USER-GUIDE.md`, `docs/SPEC.md` and `docs/PIPELINE-GRAPHS.md`.

## Acceptance

- A pipeline can have a trigger of kind **AI on a schedule** (`kind: ai`). It is set up in the
  Inspector with the same schedule options as **On a schedule**, a prompt, the fields each item
  gets, how many items at most each time, and a model.
- When it fires, AI runs and its answer becomes zero or more items. Each item's title, body and
  declared fields are filled from the answer.
- Keys and repeat/cooldown stop the same generated item from being made twice, as with schedules.
- It respects pause and stop, **Most items at once**, AI usage limits and budgets, and its cost is
  recorded against the pipeline.
- Validation, the Assistant/designer catalog and the user guide cover the new kind, and the guide
  test passes.

## Open questions, settled

1. **New kind or an option on `schedule`?** A new kind, `kind: ai`, labelled **AI on a schedule**.
   The issue asks for "a trigger type". The new kind reuses the schedule fields (`everySec`, `at`,
   `days` and whatever #306 adds), plus `key`, `title`, `save`, `repeat` and `writes`, and shares
   the schedule timing code.
2. **One item per firing, or a list?** A list. The AI answers with structured output
   `{ items: [...] }`. Each row has a `title`, an optional `body` and the trigger's declared
   `writes` fields. Each row becomes one item, up to **Most items each time** (`perRun`,
   default 5, at most 50).
3. **Connection read tools or the web?** Prompt only, in this version. Read grants for AI today run
   as an agent tied to a work item, its step run and its workspace folder (`answer_` → `aiRun`), and
   a trigger has none of those. To look things up, wire the trigger into an AI Work or Decide step
   with **Can read** grants. Read grants on the trigger are a possible follow-up.
4. **How are duplicates found?** In two ways:
   - **Key** (`key`), a template over each answer row such as `{{title}}`, works exactly as it does
     for schedules: one open item per key, then cooldown or Ask me.
   - The prompt is also given the titles of up to 30 items this trigger made in the last 30 days,
     with a request not to make the same thing again unless the prompt asks for it.
5. **Wait for #306 (Trigger frequency)?** Build on it. #306 (draft PR #307) changes the schedule
   fields and the schedule part of the Inspector. The AI kind uses whatever schedule timing and
   Inspector block that lands, with no timing rules of its own. Build this after #307 merges, or
   rebase onto it.
6. **Which provider, model and budget?** Its own **Model** setting (`model`; left out or `auto`
   lets the app choose), routed like an AI Work text step, using the **build** job's chain. Cost is
   recorded against the pipeline (and so its project), with the trigger's id as the worker and no
   work item. App, project, pipeline and provider budgets and usage limits all apply. A blocked
   provider postpones the firing; it doesn't fail it.
