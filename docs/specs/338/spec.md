---
issue: 338
type: Feature
risk: medium
files_touched:
  - src/core/pipeline-diff.ts
  - src/host/engine-commands.ts
  - src/host/assistant.ts
  - src/renderer/assistant/context.ts
  - src/renderer/assistant/Assistant.tsx
  - test/pipeline-diff.test.ts
  - test/versions.test.ts
  - test/assistant.test.ts
  - test/assistant-context.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #338: Assistant should be able to analyze unsaved changes

## Goal

Ask the Assistant "review my changes" with a pipeline open, and it reports what the unsaved draft
adds, removes and changes against the saved version. Ask it to compare 1.2.3 with 1.2.7, and it
reports what changed between those two saved versions.

Night Shift works out the differences in code and attaches them to the question. The AI explains
them; it doesn't have to find them by reading two whole pipelines.

## Scope

1. **A settings diff** (new `src/core/pipeline-diff.ts`): pure, with old and new values, a size
   limit and secrets removed.
2. **A read command, `pipeline.diff`** (`engine-commands.ts`): the settings diff between two saved
   versions of a pipeline.
3. **The draft's diff** (`assistant.ts`): a plain question sent with an editor always carries
   `editor.changes`, and `editor.changes-since` when it names an older version.
4. **Finding the versions a question names** (`context.ts`, `Assistant.tsx`).
5. **Rules for the AI** on reporting comparisons (`assistant.ts`).
6. **Docs:** `docs/USER-GUIDE.md` and `docs/SPEC.md`.

## Non-goals

- No slash command, skill, button or `ns` subcommand. `pipeline.diff` can be run with `/run`, like any
  other command.
- No cost or time in these comparisons.
- No change to the **Versions…** dialog, the upgrade dialog or `upgrade-diff.ts`. That module makes
  marks for drawings from the renderer's own types. The new one needs values, limits and the core
  schema, so it is separate and the upgrade dialog's behaviour can't change by accident.
- Relative wording for saved versions ("the last two versions", "last week's") isn't worked out. The
  AI asks for the version numbers.
- A comparison of saved versions isn't sent again with a follow-up that names no version. The AI
  still has its earlier answer, as for any conversation.
- Comparing two different pipelines.
- No change to `/ai-analysis`, `/research` or the owner's own skills.

## Behaviour

### The settings diff

`diffSettings(before: unknown, after: unknown, maxChars = MAX_DIFF_CHARS): SettingsDiff`

```ts
export const MAX_DIFF_CHARS = 36_000; // under the Assistant's 40,000 per attachment

export interface SettingsDiff {
  /** same: nothing differs. ignored-only: only what `ignored` lists differs. */
  status: "same" | "ignored-only" | "changed";
  /** How many of each, over all changes, even when some are left out below. */
  counts: { added: number; removed: number; changed: number };
  changes: SettingsChange[];
  /** What differs but isn't reported, in words: "positions", "descriptions", … */
  ignored: string[];
  /** Set when values were shortened or changes left out; says which, in one sentence. */
  incomplete?: string;
}

export interface SettingsChange {
  change: "added" | "removed" | "changed";
  what: "trigger" | "step" | "sub-pipeline" | "line" | "pipeline";
  id?: string;                 // a line has from, output and to instead
  name?: string;
  from?: string; output?: string; to?: string;
  /** added and removed boxes: their settings. */
  settings?: unknown;
  /** changed: one entry per field. */
  fields?: { field: string; before?: unknown; after?: unknown; diff?: string; secret?: true }[];
}
```

- **Preparing both sides.** An old version may lack defaults that later schemas added, which would
  look like changes. So:
  - Each trigger, step and sub-pipeline is parsed with its core schema to fill in defaults, box by
    box. If either side of a box fails to parse (a blank name in the draft, say), both sides of
    that box are compared as they are.
  - Missing lists count as empty, and pipeline-level defaults are filled in.
  - Nothing here throws on an invalid draft. `outputsOf` is called only on a copy whose `rules` and
    `outputs` are arrays.
- **Matching:**
  - Triggers, steps and sub-pipelines match by id. A box whose id changed is one removed and one
    added.
  - Lines match by from, output and to, with a left-out output standing for the step's only own
    output (as `normalize` fills it in). `{from, to}` and `{from, output: "done", to}` are equal.
  - Values are compared with `stableJson`, so key order doesn't matter.
- **Fields.** Plain objects are followed into, giving dotted names (`input.text`,
  `query.search`). Arrays are compared and shown whole. A side that lacks the field leaves out
  `before` or `after`.
- **Pipeline settings** come as one change with `what: "pipeline"`: name, project, maxItems, retries,
  requirements and any field added to the schema later.
- **Not reported, but listed in `ignored`:** box positions ("positions"); trigger, step and pipeline
  descriptions ("descriptions"); the order of boxes and lines ("order"); `origin` ("sample record")
  and `unreviewed` ("review mark"). `running` and `id` are left out altogether, as `contentHash`
  leaves out Running.
- **Secrets.** Every string, names and keys included, goes through `scrub` before anything is
  shortened, so a cut can't leave part of a key that no longer matches. A field that differs only
  within a removed secret is still reported, with `secret: true` and both sides as `[secret]`.
- **Size.** The result's JSON never exceeds `maxChars`, so the host never cuts it mid-JSON. The
  first of these that fits is used:
  1. Everything whole.
  2. Changed strings that are over 2,000 characters and have several lines become `diff`: a line
     diff (`lineDiff` from `src/shared/diff.ts`) with two unchanged lines around each change. This is
     complete, so `incomplete` isn't set. It is skipped when lines-before × lines-after is over
     4,000,000.
  3. Long values cut to 2,000, then 500, then 150 characters. A changed value is cut to a window
     starting shortly before the first difference, so both sides show it; the cut is marked `…`.
  4. Field names only, without values.
  5. As many changes as fit.

  From 3 on, `incomplete` says what was shortened or how many changes were left out. `counts` are
  always of everything.

### `pipeline.diff`

- `{id, from, to?}`, access `read`. `from` and `to` take a label (`1.2.17`) or a build number, read
  by the existing `versionArg`. Without `to`, it compares with the pipeline as saved now.
- Returns `{pipeline: {id, name}, from, to, ...SettingsDiff}`, where `from` and `to` are
  `{version, label, at, source, note, current}`. The note is scrubbed.
- It compares in the order given: `before` is `from`.
- An unknown version is `versionArg`'s error, unchanged: "inbox has no version 1.2.99."
- It writes nothing.

### The draft's changes

For a question with `editor` and no skill, the host adds these to the data itself. Like
`connector.list` today, they don't count towards `MAX_ATTACH`.

- **`editor.changes`**, always, even when nothing changed:

  ```ts
  {
    comparedWith: { label: string | null },  // the saved version
    draftAttached: boolean,
    withheld?: string,                       // why editor.pipeline isn't attached
    problems: { level, message, at? }[],     // the pipeline checker on the draft
    problemsLeftOut?: number,
    ...SettingsDiff                          // before: saved, after: the draft
  }
  ```

  - The saved side is `e.store.getConfig("pipeline", id)` at the time of the question: what **Save**
    would replace. `label` is the newest build's when its `contentHash` equals the saved
    pipeline's, else null.
  - `problems` comes from dispatching `pipeline.check` with the draft: scrubbed, at most 20, with
    `problemsLeftOut` for the rest. If the draft isn't valid enough to check, the check's error
    is the one problem.
- **`editor.changes-since`** (args `{version}`), when the ask has `editor.since`, a version string:
  the same diff with that version (read through `pipeline.version`) as `before`. A version that
  can't be read gives `{unavailable: message}`; the ask goes on.
- **A draft that can't be sent whole** (over `MAX_EDITOR_CHARS`, or holding a secret-shaped value)
  still gets both diffs, because they are limited in size and scrubbed. `draftAttached` is false and
  `withheld` gives the same reason text as `changesOff`. The saved pipeline goes as `pipeline.show`,
  and no change buttons are offered, as today.
- That fallback `pipeline.show` no longer counts towards `MAX_ATTACH`, so it can't make a question
  with eight attachments fail.
- An entry with `incomplete` is marked `truncated`, both in the prompt and in `attached`. **Sent
  with** then shows "(cut short)" with no change to the panel. The same goes for `pipeline.diff`.

The host works this out from the configs, not from the editor's `dirty()`. That flag is true for a
layout-only move, and the diff's `status` tells the two apart.

### Which versions a question names

Two pure functions in `context.ts`:

- `versionTokens(text): string[]` returns versions as typed, in order, each once, without the `v`:
  - labels of three numbers, with or without `v` (`1.2.17`, `v1.2.17`), not part of a longer
    number, word or model id (`1.2.17.4`, `claude-1.2.3`, `1.2.3-beta`);
  - build numbers only after `version`, `versions`, `build`, `builds` or joined to `v`, including
    lists: "versions 12 and 15", "builds 12, 15", "version 12 to 15", "v12 vs v15";
  - never: `#12`, amounts (`$1.20`), two-part numbers ("version 1.2" isn't build 1), or a number
    straight after "Night Shift", "Night Shift version" or "Night Shift v".
- `pickVersions(tokens, versions)` sorts them against a pipeline's `pipeline.versions` rows into
  `{known: {version, label}[], unknown: string[]}`. A label must match exactly. `known` is oldest
  first, each once.

`question()` in `Assistant.tsx` then does this, only when there are tokens:

1. **Which pipeline:** the candidates are the pipelines named in the question, then the one on
   screen, then those discussed earlier. It reads `pipeline.versions` for at most four and takes the
   one with the most known tokens, the earlier candidate on a tie. A failed read skips that
   candidate. With no candidate, nothing is attached.
2. **What to attach:**

   | Known | Unknown | Attached |
   | --- | --- | --- |
   | 2 or more | any | `pipeline.diff` from the oldest to the next, and on to the third; at most two |
   | 1 | none | `pipeline.diff` from it to the saved pipeline (no `to`) and, when it's the pipeline in the editor and `dirty()`, `editor.since` |
   | 1 or 0 | 1 or more | nothing |

3. **What it says:** the context line names the pipeline and the versions compared. It also gives:
   - unknown versions: `"Inbox" (id inbox) has no version 1.2.99; its versions run from 1.0.1 to
     1.2.17.`;
   - versions beyond the third: that they weren't compared.

`pipeline.diff` goes in as `optional`, first in the list so it isn't squeezed by `MAX_DATA_CHARS`,
and before pipelines discussed earlier are given room. Comparisons are kept to the places left of
`MAX_ATTACH`: at least one always fits (three from the canvas, two engine, two work items make
seven). If only one of two fits, the context line says the other wasn't compared.

`pipeline.diff` joins `BY_ID`, so a follow-up from another page still knows the pipeline.

The editor's context line changes to: "It is open in the editor. What its unsaved changes are, if
any, is attached as editor.changes; its config there is attached as editor.pipeline unless
editor.changes says it was withheld."

### What the AI is told

New rules in `SYSTEM`, sent with every question:

- `pipeline.diff`, `editor.changes` and `editor.changes-since` are differences worked out by Night
  Shift: `before` is the older side. Report changes only from them, and say which versions they
  compare. Don't work out differences by comparing other attachments.
- Report what was added, removed and changed, with old and new values (quote short ones, summarize
  long prompts and say what the change does), then likely problems.
- `same`: say there are no differences. `ignored-only`: say that only what `ignored` lists
  changed.
- `incomplete` or truncated: say the comparison is incomplete and what is missing.
- When asked to compare versions and no comparison is attached, say why if the question's note does
  (an unknown version), otherwise ask for the pipeline and the version numbers. Never guess.

New rules sent whenever the ask has an editor and no skill, including when the draft was withheld:

- "My changes", "unsaved changes" and "the previous version" mean `editor.changes`: the draft against
  the saved version. With `same`, say there are no unsaved changes.
- When `withheld` is set, say that the draft couldn't be sent whole and why, and that the review
  is based on the listed changes only. `pipeline.show` is then the saved pipeline, not the draft.
- Use `problems` as well as your own reading when asked to review.

`EDIT_RULES` gains: a review or comparison isn't a request for a change, so leave `changes` empty
unless the owner also asks for a fix.

## Edge cases

- **Layout-only draft:** `ignored-only` with "positions". The answer says only the layout changed.
- **Live mode, nothing edited:** `same`.
- **Saved elsewhere while editing** (the CLI, say): the comparison is with what is saved now, so it
  shows what **Save** would undo.
- **A draft with a blank name or other invalid setting:** the diff still works, and the problem shows
  in `problems`.
- **Undoing an edit by hand:** the diff is `same`, even if the key order differs.
- **The same version twice, or one named version that is current:** one known version, compared with
  the saved pipeline; `same`.
- **Two versions that differ only by a raise:** `same`, since a raise keeps the settings.
- **A version from before a schema change:** defaults are filled in, so they aren't reported.
- **A label with the wrong major or minor** (1.3.17 when build 17 is 1.2.17): unknown.
- **A build and its label** ("version 17 and 1.2.17"): one version.
- **A pipeline name that is a common word** ("Review" in "review 1.0.2 and 1.0.5"): it may be picked
  over the one on screen only if it knows as many of the versions. The answer names the pipeline.
- **Deleted pipeline:** not in the list, so it can't be compared.
- **A 40,000-character prompt rewritten:** shortened to excerpts, and said to be incomplete.
- **A question that names a version by the way:** a small extra attachment. The AI answers the
  question asked.

## Tests that prove it

- `test/pipeline-diff.test.ts` (new):
  - added, removed and changed triggers, steps, sub-pipelines, lines and pipeline settings, with
    old and new values, and a dotted name for a nested field;
  - `same` for equal configs, for a different key order, for a line that only names its output, and
    for an old config that lacks defaults;
  - `ignored-only` for a move, a description and a changed order, each named in `ignored`;
  - an invalid box doesn't throw or make other boxes look changed;
  - a secret in a prompt never appears, not even part of it when shortened, and a changed secret is
    reported;
  - a long multi-line prompt gives a complete `diff`; larger ones set `incomplete`; the result is
    valid JSON within the limit at every stage; both excerpts show the first difference;
  - `counts` are right when changes are left out.
- `test/versions.test.ts`:
  - `pipeline.diff` between two versions that aren't current, by label and by build number;
  - without `to`, against the saved pipeline;
  - an unknown version and a wrong minor give the clear errors;
  - it adds no build and leaves the saved pipeline as it was; its access is `read`.
- `test/assistant.test.ts` (checks the prompt the fake provider receives):
  - unsaved changes: `editor.changes` holds the old and new prompt text, and the checker's problems;
  - no unsaved changes: `same`; a moved box: `ignored-only`;
  - `editor.since`: `editor.changes-since` with that version's values; an unknown one gives
    `unavailable` and the ask still succeeds;
  - an oversized draft, and one holding a secret-shaped value: `draftAttached: false`, the reason, the
    changes, no secret in the prompt, and no `changes` offered;
  - an oversized draft with eight attachments still goes;
  - an incomplete comparison is marked truncated in `attached`;
  - a skill with an editor gets no `editor.changes`;
  - the saved pipeline and its versions are the same after each ask.
- `test/assistant-context.test.ts`:
  - `versionTokens` for every form listed above, and for each number that must not count;
  - `pickVersions` for labels, builds, unknown ones, a wrong minor, duplicates and the order;
  - `discussedPipelines` finds a pipeline from `pipeline.diff`.

  To test the choice of pipeline and the table above without rendering the panel, `question()` gets
  them from a third pure function here, `planComparison(input)`. It returns the attachments,
  `since` and the context sentence. Tests cover each row, three and four versions, no room, and
  the choice between a named pipeline and the one on screen.
- `test/user-guide.test.ts`, `test/doc-links.test.ts`, `npm run typecheck` and `npm test` pass.
- By hand, with a provider set up: the questions in design.md get the answers described there.

## Risks

- **The AI's wording can't be tested.** Tests prove what it is given and told. Doing the comparison in
  code limits what it can get wrong. Check the main questions by hand.
- **Larger prompts.** Every question from the canvas carries `editor.changes`. It is a few hundred
  characters with no edits and at most about 36,000 for each comparison, so big edits cost more per
  question.
- **Secrets.** A withheld draft now contributes its changes. Scrubbing covers the same shapes
  `SECRET_VALUE` does and no others, which is the protection a normal draft has today. It must run
  before shortening; a test covers this.
- **Numbers mistaken for versions.** The rules are deliberately narrow, a token must exist on the
  pipeline to be compared, and a wrong guess only adds an attachment or a sentence.
- **False differences from old versions.** Filling in defaults covers added fields. A setting that was
  renamed without its versions being migrated would show as removed and added.
- **Assumed answers.** The open questions weren't answered (see intent.md). A button or cost figures
  could be added later on the same command.
