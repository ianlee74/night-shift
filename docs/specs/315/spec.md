---
issue: 315
type: Feature
risk: medium
files_touched:
  - samples/ask-the-bot.yaml
  - samples/folder-organizer.yaml
  - samples/folder-summarizer.yaml
  - samples/issue-to-pr.yaml
  - samples/request-routing.yaml
  - samples/sdlc-build.yaml
  - samples/sdlc-intent.yaml
  - samples/sdlc-mergeable.yaml
  - samples/sdlc-reset.yaml
  - samples/sdlc-spec.yaml
  - samples/stuck-prs.yaml
  - samples/support-reply-drafts.yaml
  - samples/weekly-digest.yaml
  - samples/versions.json
  - samples/README.md
  - scripts/samples.ts
  - src/core/samples.generated.ts
  - src/core/samples.ts
  - src/core/sample-versions.ts
  - src/shared/samples.ts
  - src/core/graph.ts
  - src/core/runs.ts
  - src/core/backup.ts
  - src/core/project-export.ts
  - src/host/engine-commands.ts
  - src/cli/index.ts
  - src/renderer/pages/pipeline/types.ts
  - src/renderer/pages/pipeline/Versions.tsx
  - src/renderer/pages/pipeline/UpgradeDialog.tsx
  - src/renderer/pages/pipeline/sample-update.ts
  - src/renderer/pages/pipeline/SampleChooser.tsx
  - src/renderer/pages/pipeline/SampleSetup.tsx
  - src/renderer/pages/pipeline/NewPipeline.tsx
  - src/renderer/pages/pipeline/pipeline.css
  - src/renderer/pages/Pipelines.tsx
  - src/renderer/pages/home/PipelineRows.tsx
  - skills/night-shift-pipeline/reference/catalog.md
  - docs/USER-GUIDE.md
  - docs/SPEC.md
  - test/sample-versions.test.ts
  - test/sample-origin.test.ts
  - test/sample-upgrade.test.ts
  - test/sample-update-notice.test.ts
  - test/samples.test.ts
---

# Spec for #315: Sample pipeline version tracking

The open questions were not answered. This spec uses the defaults set out in `intent.md`, which the
owner still has to confirm.

## Goal

A pipeline added from a sample remembers which sample it came from, that sample's version, and the
answers given in setup. When a newer version of the sample ships with the app, the user sees
**Update available** and can do one of these:

- review the changes and **Upgrade** in place (it can be rolled back, and the pipeline goes back to
  Not reviewed);
- add the new version as a separate pipeline with **New from latest**, then stop the old one;
- **Dismiss** the notice until a newer version appears.

## Scope

- A required `sample.version` (an integer, 1 or higher) in every sample, and a committed record
  `samples/versions.json` that catches content changes made without raising the version.
- A new optional `origin` field on `PipelineConfig`, owned by the host. It is set by `example.add`
  and replaced by Upgrade. Copies, exports, imports and version history keep it.
- The update status is worked out in the host and returned in `pipeline.list`, then shown in
  Pipelines, Home and the canvas.
- New commands: `pipeline.upgrade` (with `dryRun` for the preview) and `pipeline.dismiss-update`.
  `example.add` gains `from`, which prefills answers from an existing pipeline.
- New `ns` commands: `ns pipeline upgrade`, `ns pipeline dismiss-update`, and
  `ns example add … --from`.
- The upgrade dialog with its diff, the canvas notice, the row badge, and the Stop-the-old-one
  follow-up after **New from latest**.
- Docs: `docs/USER-GUIDE.md`, `samples/README.md`, `docs/SPEC.md`, and the regenerated skill
  catalog.

## Non-goals

- No three-way merge of the user's edits with the sample's changes.
- Upgrade doesn't change connections. That covers the sample's own connections (the folder
  samples) and the user's. Their settings stay as they are, and Upgrade only rewires the pipeline to
  them.
- Upgrade doesn't change the project's boundary. Problems it would cause are listed in the preview
  and the check, as for any save.
- No aliases for samples that are renamed or removed: such a pipeline simply shows no notice.
- No archiving or deleting as "retire". Retiring only stops the pipeline.
- No update notices for pipelines that were imported from files or designed by hand. Only pipelines
  with an `origin`, or (for New from latest only) ones `sampleOf()` recognizes, get a notice.
- The website's sample pages are unchanged, apart from what they already read from the files.

## Behaviour

### Sample versions

- `sample.version` is required. `parseSample` fails with `samples/<id>.yaml: sample.version must be
  a whole number, 1 or more` when it is missing or wrong. `Sample` and `SampleInfo` gain
  `version: number`. When this ships, every sample starts at `version: 1`.
- The **content hash** of a sample is sha256, shortened to 16 hex digits, of stable JSON built from
  the parsed file:
  - the pipeline as `graphOf` sees it (triggers, steps and lines without positions or
    descriptions, and retries), plus `maxItems`, `requirements` and `subpipelines`;
  - `connectors`;
  - `sample.inputs`.

  These are the parts that decide what runs and what setup asks. The `sample:` block's `title`,
  `summary`, `description`, `team`, `order`, `advanced` and `group` are left out. So are the
  pipeline's `name` and `description`, step and trigger descriptions, box positions, YAML comments
  and formatting. Cosmetic edits therefore don't count as new versions. An author who wants such an
  edit to reach users raises the version anyway.
- `samples/versions.json` maps each sample id to `{ "version": n, "hash": "…" }`. It lives in a new
  pure module, `src/core/sample-versions.ts` (`sampleHash`, `checkVersions(record, samples)`), which
  returns the new record and a list of problems:
  - the hash differs and the version is the same → `samples/<id>.yaml changed: raise
    sample.version (it is n)`;
  - the version is lower than recorded → `samples/<id>.yaml: sample.version went down from n to m`;
  - the version is higher → the record is updated to the new version and hash;
  - a new sample → it is recorded;
  - a removed sample → its entry is dropped.
- `npm run samples` runs the check. On a problem it prints the problem and exits 1 without writing.
  Otherwise it writes both `samples.generated.ts` and `versions.json`. `npm run samples -- --check`
  (as now) also fails when `versions.json` is out of date.
- The website (`scripts/site/samples.ts`) reads `SAMPLES`, so the new field reaches it without
  changes. It isn't shown there.

### The origin field

```ts
origin: z.object({
  sample: z.string().min(1),          // the sample's id
  version: z.number().int().min(1),   // its version when added or last upgraded
  answers: z.record(z.string(), z.string()).default({}),  // setup answers, trimmed; empty ones left out
  connectors: z.record(z.string(), z.string()).optional(), // sample's own connection id → the id made here
}).strict().optional()
```

Its description is: "The sample it was added from, the sample's version then, and the answers
given in setup. Set by Night Shift: Pipelines shows Update available when a newer version ships."

- **`example.add`** sets `origin` with the sample's id, its current version, the trimmed non-empty
  answers, and (when the sample has its own connections) the map from `fillSample`'s ids to the ids
  it chose.
- **Saving keeps it.** In `putPipeline`, `origin` follows the same rule as `unreviewed`: a save of
  an existing pipeline keeps the stored `origin` and ignores the one given, so a canvas save can't
  drop or change it. A new pipeline saved with `pipeline.put` takes the `origin` it is given.
- **Restore brings back the restored version's origin.** A stored version holds the whole config,
  `origin` included (`contentHash` covers every field except `running`). `pipeline.restore` saves
  the restored build's `origin`, so rolling back an Upgrade also brings back the old version number,
  and the notice comes back.
- **Copies** (`pipeline.copy` spreads the source config) and **pipeline export and import**
  (`exportDoc` writes the config as it is, and `importDoc` validates it as it is) keep `origin`
  unchanged.
- **Project export and import** should keep it too: `rewriteImport` (`src/core/project-export.ts`)
  clones the file's pipelines, and `project.import` validates each one. The builder must confirm
  that `rewriteImport` keeps unknown pipeline fields, and the test covers it.
- A project import can rename pipeline ids and remap connections (`--use`), but it doesn't rewrite
  the answers. Stale answers are dealt with when they are used (see below).
- The renderer's `Pipeline` type gains an optional `origin` so the canvas can show which sample it
  is. Saves ignore it anyway.

### Update status

A pure function, `updateFor(p, samples, dismissed)` in `src/core/samples.ts`, gives either `null` or:

```ts
{ sample: string; title: string; from: number | null; to: number; upgrade: boolean; group?: string }
```

- **With an origin:** if a bundled sample has the id `origin.sample` and its version is higher than
  `origin.version`, the result is `{ from: origin.version, to: sample.version, upgrade: true }`.
  Otherwise it is `null`. That covers the same version, a lower bundled version (an older app), and
  a sample that has been removed.
- **Without an origin (made before this feature, or by hand):** if `sampleOf(p)` finds a sample
  whose version is 2 or higher, the result is `{ from: null, to, upgrade: false }`. Otherwise it is
  `null`. Version 1 means the sample hasn't changed since tracking began, so there's nothing to say.
- **Dismissed:** `null` when `dismissed[p.id] >= to`.
- `pipeline.list` rows gain `update` (left out when `null`). This feeds the Pipelines and Home rows.
  `dismissed` is the setting `samples.dismissedUpdates` (`{ [pipelineId]: version }`).
- The canvas doesn't read `pipeline.list`. It reads `pipeline.show`, `pipeline.live` and
  `pipeline.docs`. A new read command, `pipeline.update-status {id}`, returns the pipeline's
  `update`, or `null`, plus `setIds`: the ids of the other pipelines in its project that have an
  `update` with the same `group` and `upgrade: true`. The canvas loads it with
  `useCall(…, ["config.changed"])` and reloads it after Dismiss and Upgrade.
- `docsFor` and `pipeline.docs` use the sample named in `origin` when it exists, and fall back to
  `sampleOf()` otherwise.

### Dismiss

`pipeline.dismiss-update {id}` stores the bundled version for the pipeline in
`samples.dismissedUpdates`. It returns `{ id, dismissed: version }`, or an error "There's no
update to dismiss." when `updateFor` (before dismissal) is `null`. It writes only the setting, so it
makes no build. Deleting a pipeline leaves a harmless stale entry. A copy has a new id, so it gets
the notice again.

### Upgrade

`pipeline.upgrade {ids: string[], answers?: {[pipelineId]: {[input]: string}}, dryRun?: boolean}`
takes one id, or several for a set.

For each pipeline:

1. It must have an `origin` and an update with `upgrade: true`. Otherwise the command fails: "<name>
   was made before Night Shift kept track of sample versions, so it can't be upgraded in place: use
   New from latest." or "<name> is already on the latest version of its sample."
2. **Answers:** start from `origin.answers` and overlay `answers[pipelineId]`. Then validate them as
   `example.add` does. Use the same checks, moved into a shared helper so both commands use one
   implementation: shape, connection exists and has the right type, folder exists, checkout is a git
   work tree. Questions the new version added without a default, and stored answers that are no
   longer valid (a connection renamed by an import, a path that has gone), come back as
   `answerErrors` along with the question (`inputs`). With any `answerErrors`, nothing is saved,
   even without `dryRun`.
3. **Fill:** `fillSample` gains an option `keep: { pipelineId: string; connectors?: Record<string,
   string> }`. With it, the pipeline keeps its own id. Each of the sample's own connections takes its
   id from `origin.connectors` when that connection still exists. If it doesn't, the free-id rule
   applies and the connection is listed as new. References are rewritten as today.
4. **Merge:** the upgraded config is the new filled pipeline, plus the current pipeline's `id`,
   `name`, `project` and `running`. Everything else comes from the new sample: description,
   triggers, steps, edges, sub-pipelines, retries, `maxItems`, requirements and box positions. It
   also gets `unreviewed: true` and `origin: { sample, version: new, answers: the merged answers,
   connectors }`.
5. **Edited:** this flag tells whether the user changed the pipeline since it was last made from
   the sample. Find the newest stored build with source `import` or `upgrade` whose `origin.version`
   equals the current `origin.version`. `edited` is `true` when `graphOf` of that build differs from
   `graphOf` of the current pipeline, or when no such build exists (copies, imported files).
   Positions and descriptions don't count, as `graphOf` already ignores them.
6. **Dry run** returns, per pipeline, `{ id, name, sample, title, from, to, edited, before (current
   YAML), after (upgraded YAML), answerErrors, inputs, problems (e.check of the upgraded config),
   newConnectors }` and saves nothing.
7. **Apply:** all pipelines in one synchronous `s.tx`, all or none. `putPipeline` is async, opens
   its own transaction and resets the gateway itself, so it can't run inside one transaction for a
   whole set. Split it instead: a synchronous core, `savePipelineSync(v, { source, note, origin,
   unreviewed })`, does the validation, `putConfig` and `saveVersion`. `putPipeline` becomes that core
   plus the gateway reset. Inside the transaction, any new sample-own connections are added first,
   then each pipeline goes through the core with `unreviewed: true` and the new `origin`. The build's
   source is the new `VersionSource` `"upgrade"`, with the note `Upgraded from <title> version n to
   m`. As with any save, a running pipeline with errors is stopped. After the commit, each pipeline
   is reset in the gateway (`await e.gateway.resetPipeline`), and its entry in
   `samples.dismissedUpdates` is removed. The command returns `{ pipelines: [{ id, version, label,
   problems, stopped }] }`.
8. Items already running keep the version they started with, as with restore.

**Versions…** labels the `upgrade` source **Upgraded** (`HOW` in `Versions.tsx`), and its note
shows. **Restore** on the build before it rolls the upgrade back.

### New from latest

- `example.add` gains `from?: string`, the id of an existing pipeline. Questions not answered in
  `answers` are prefilled from that pipeline's `origin.answers`, then validated as usual. Without an
  origin, `from` adds nothing. The new pipeline gets a free id (`sdlc-spec-2`), arrives stopped and
  Not reviewed, and gets its own `origin` with the latest version. The old pipeline is not touched.
- In the app, **New from latest…** opens New pipeline at that sample's setup page, with the
  answers prefilled and the old pipeline's project chosen. After **Create pipeline**, if the old
  pipeline is running, the result says "<old name> is still running." with a **Stop <old name>**
  button (`pipeline.stop`). Nothing is ever deleted.

### Grouped samples

- In the canvas notice, **Upgrade the whole set…** appears when the pipeline's `update.group` is
  set and at least one other pipeline in the same project has an `update` with the same `group` and
  `upgrade: true`.
- It opens the upgrade dialog for all of them (`pipeline.upgrade` with their ids), one tab per
  pipeline. **Upgrade all** applies them together.
- Members without an origin (legacy ones) are left out of the set and named in the dialog: "Can't be
  upgraded in place: <names>."

### Where it shows

The details are in design.md.

- **Pipelines** and **Home** rows: an **Update available** badge for every row with `update`.
- **Canvas:** a notice under the top bar, with **Review upgrade…** (or, when `upgrade` is false,
  only **New from latest…**), **New from latest…**, **Upgrade the whole set…** (when it applies)
  and **Dismiss**. These are disabled while there are unsaved changes.
- **Sample page** (New pipeline → Start from a sample): "Version n" beside the team line.
- **`ns pipeline list`** text output (if it shows flags) and **`ns example list`** show the version
  and update.

### `ns` commands

- `ns pipeline upgrade <id>… [--set name=value]… [--dry-run]`. `--set` applies to every id given.
  `--dry-run` prints, per pipeline, the version change, an "edited since" warning, the unified diff
  (from `lineDiff`), any questions it needs and the problems.
- `ns pipeline dismiss-update <id>`.
- `ns example add <id> --project <p> [--from <pipeline>] [--set …] [--dry-run]`.

## Edge cases

- **Sample removed or renamed in a later release:** `updateFor` gives `null`. The origin is kept,
  and `docsFor` falls back to `sampleOf()`.
- **Bundled version lower than the origin's (older app):** no notice.
- **Upgrade of a pipeline at the latest version:** an error, and nothing is saved.
- **Upgrade with unsaved changes on the canvas:** the buttons are disabled with the title "Save or
  discard your changes first".
- **Upgrade of a running pipeline:** it keeps running unless the result has errors. Not reviewed is
  only a reminder, as today. The dialog says "It keeps running; items already in it finish on the
  version they started with."
- **A stored answer names a connection that's gone, or a folder that's gone:** that question shows
  in the dialog with the error, and the Upgrade button stays disabled until it is answered.
- **The new version removed a question:** its stored answer is dropped from the new origin.
- **The sample's own connection was deleted:** a new one is made with a free id and listed as new in
  the preview.
- **Copy in another project:** its answers may name the other project's repo. They are validated on
  use, and the steps' repos come from the fill, so the preview shows the change. The check reports
  any repo outside the boundary.
- **Pipeline renamed by the user:** Upgrade keeps the user's name.
- **Restore after Upgrade:** the old `origin` comes back, so the notice shows again unless that
  version is dismissed.
- **Restore of a build from before this feature (no origin):** the pipeline loses its origin and is
  treated as legacy. This is acceptable, and the guide mentions it.
- **Dismissed, then the sample goes up again:** the notice reappears, because `to` is now higher
  than the dismissed version.
- **Import of a file whose origin names a sample this app doesn't have:** it imports fine, with no
  notice.
- **Export privacy:** answers can hold the local checkout path and folder path. Today these live in
  the project's workspace and in the folder connector's config, not in the pipeline. With this
  feature, a pipeline export, a project export and the repo backup (`src/core/backup.ts` writes
  pipeline exports into a git repo) will also carry them. So `exportDoc` and the project export drop
  the answers to `checkout` and `folder` inputs from `origin.answers`. After an import, those
  questions are asked again on Upgrade and New from latest. Connection ids, repo names and text
  answers are kept. No secret is ever an answer.
- **Older Night Shift builds:** `PipelineConfig` is `.strict()`, so an older app rejects a
  pipeline file or project file that has `origin` ("unrecognized key"). The guide says that files
  exported from this version need this version or newer to import. A builder may choose to drop
  `origin` when exporting, but that loses the link, so this spec keeps it.

## Tests that prove it

- `test/sample-versions.test.ts` (pure, `src/core/sample-versions.ts`):
  - Every bundled sample has a version.
  - `versions.json` matches `checkVersions(record, SAMPLES)` with no problems.
  - Changing a step's prompt without raising the version gives the "raise sample.version" problem.
  - Changing only `sample.description`, the pipeline's `description`, a step's `description`, a
    box position or a comment gives none.
  - Raising the version updates the record.
  - A version that goes down is a problem.
  - A new sample is added to the record and a removed one is dropped.
- `test/samples.test.ts`: `parseSample` rejects a missing or non-integer `sample.version`, and the
  generated-module check covers `versions.json`.
- `test/sample-update-notice.test.ts` (pure, `updateFor`):
  - origin at the bundled version → `null`;
  - lower origin version → `upgrade: true` with `from` and `to`;
  - removed sample → `null`;
  - no origin, recognized sample at version 1 → `null`;
  - no origin, at version 2 → `upgrade: false`;
  - dismissed at `to` → `null`;
  - dismissed below `to` → shown;
  - `group` is set for SDLC members.
- `test/sample-origin.test.ts` (host commands against a temp store, as in `pipeline-copy.test.ts`):
  - `example.add` records `{sample, version, answers}`, plus `connectors` for Folder summarizer;
  - `pipeline.put` of the canvas config without `origin` keeps it;
  - `pipeline.copy` keeps it;
  - `pipeline.export` followed by `pipeline.import` keeps it, without the `checkout` and `folder`
    answers;
  - `project.export` followed by `project.import` keeps it;
  - `pipeline.docs` uses the origin's sample;
  - `pipeline.dismiss-update` makes no build and hides `update` in `pipeline.list`.
- `test/sample-upgrade.test.ts` (host). The host reads samples through a getter that tests can
  replace (`setSamplesForTest(list)` in `src/core/samples.ts`, which defaults to `SAMPLES`). The test
  adds Folder summarizer and two SDLC samples from a version-1 list. That makes real `import`
  builds, with origin version 1. Then it swaps in a version-2 list where one step's prompt has
  changed, and checks:
  - the dry run returns before and after, `edited: false` for an untouched pipeline, and saves
    nothing;
  - `edited: true` after a step change;
  - the apply keeps id, name, project and running, sets `unreviewed`, raises `origin.version`, and
    makes a build with source `upgrade` and its note;
  - `pipeline.restore` of the earlier build brings back the old origin, and `update` shows again;
  - a new required input without an answer gives `answerErrors` and saves nothing;
  - a stored connection answer that no longer exists gives an `answerErrors` entry for it;
  - Folder summarizer reuses its own connection (no `-2` connection is made);
  - two SDLC pipelines are upgraded together, and when one has an answer error, neither is saved;
  - a legacy pipeline (no origin) is refused with the New from latest message;
  - `example.add` with `from` prefills the answers and leaves the old pipeline unchanged.
- `test/user-guide.test.ts` and `test/doc-links.test.ts` pass with the guide's new section.
- The skill catalog freshness test passes after `npm run skill:catalog`.
- `npm run typecheck` and `npm test` pass.

## Risks

- **Origin ownership in `putPipeline`:** if a path forgets the keep-the-stored-origin rule, a canvas
  save could drop the origin, or a restore could fail to put it back. The tests cover save, restore,
  copy and import.
- **Content hash now includes `origin`:** the first save after `example.add` doesn't change it.
  Dismissals live in settings, so they make no build. But the Upgrade build and the restore build
  both carry it, which is intended.
- **Upgrade overwrites edits:** the edited warning, the full diff, Not reviewed and Versions… restore
  are the safeguards. With no three-way merge, users with heavy edits will prefer New from latest,
  and the dialog suggests it when `edited` is true.
- **Stale answers after import or copy** can give wrong repos or connections. Re-validation and the
  diff make this visible, and nothing is saved while any answer is wrong.
- **Author discipline:** a sample edit without a version raise fails `npm run samples` and the test,
  so it can't ship silently. Over-raising the version only costs users a notice.
- **Legacy pipelines** get only New from latest, based on a `sampleOf()` guess that could be wrong.
  The notice names the sample it thinks it is, and it can be dismissed.
- **Scope:** this touches the schema, the host, the CLI and the UI. Ship it as one change, so the
  docs and tests stay in step.
