# Design for #315

## Pipelines and Home rows

A row whose pipeline has an update gets a badge after its name, next to **Not reviewed** when that
badge shows too:

```
Folder summarizer   [Update available]   ○ Stopped   …
```

- Badge: **Update available**, in the `badge info` style (not `warn`). Its title (tooltip) is "A
  newer version of the sample Folder summarizer is available (version 1 → 2). Open the pipeline to
  review it.", or for a legacy pipeline "A newer version of the sample Folder summarizer is
  available. Open the pipeline to add it."
- Clicking the row opens the canvas, as today. The badge is not a separate button.
- `data-testid="update-available"`.

## Canvas notice

The notice sits under the top bar, above the canvas, in the same place and style as the existing
setup notices.

**With an origin (`upgrade: true`):**

```
ⓘ A newer version of the sample Folder summarizer is available (version 1 → 2).
  [Review upgrade…]  [New from latest…]  [Upgrade the whole set…]  [Dismiss]
```

- **Upgrade the whole set…** shows only when the set rule applies (see spec). It reads **Upgrade
  the whole set (3)…**, with the number of pipelines.

**Legacy pipeline (no origin, sample version 2 or more):**

```
ⓘ This pipeline looks like it was made from the sample SDLC 2 Spec and plan before Night Shift kept
  track of sample versions, so it can't be upgraded in place. The sample has changed since.
  [New from latest…]  [Dismiss]
```

States:

- **Unsaved changes:** every button is disabled, with the title "Save or discard your changes first".
- **Busy** (a command is running): the buttons are disabled.
- **Dismissed:** the notice goes. The toast says "Hidden until a newer version of the sample comes
  out."
- **No update:** no notice.
- `data-testid`: `sample-update`, `review-upgrade`, `new-from-latest`, `upgrade-set`,
  `dismiss-update`.

## Upgrade dialog

It opens from **Review upgrade…** or **Upgrade the whole set…**. The dialog calls
`pipeline.upgrade` with `dryRun` and shows a loading state ("Working out the changes…") while it
does.

```
Upgrade Folder summarizer to version 2 of its sample                       [Cancel]

⚠ You've changed this pipeline since it was made from the sample. Upgrading replaces your changes
  with the sample's. They stay in Versions…, where you can restore them. To keep both, use
  New from latest instead.

It keeps its name, project and connections, and it keeps running if it is running (items already in
it finish on the version they started with). Afterwards it is marked Not reviewed.

Questions                                   (only when some need an answer)
  Label that starts it   [            ]   This question is new in this version.
  GitHub connection      [ ▾ choose   ]   There is no such connection.

New connections                             (only when some are made)
  • Folder to summarize (summaries-folder-2)

Changes
┌──────────────────────────────────────────────────────────────┐
│   steps:                                                     │
│ -   - id: summarize                                          │
│ +   - id: summarize                                          │
│ …   (lineDiff of the YAML, before → after, vs-diff styling)  │
└──────────────────────────────────────────────────────────────┘

Problems after the upgrade                  (only when there are some)
  error: …   warning: …

                     [New from latest instead]   [Upgrade]
```

- **Set:** there is one tab per pipeline, named after the pipeline, each holding its own warning,
  questions, changes and problems. A dot on a tab marks one that needs answers. The main button is
  **Upgrade all (N)**. With members that can't be upgraded, a line above the tabs reads "Can't be
  upgraded in place: SDLC 1 Intent (made before sample versions were tracked)."
- The warning shows only when `edited` is true.
- **No changes in the diff** (only the version moved, e.g. a question was added): the Changes box
  reads "The pipeline itself doesn't change."
- **Upgrade** is disabled while a question is unanswered or wrong. Changing an answer reruns the
  dry run.
- **Upgrade** with errors in the result is allowed. The button's title says "It will be saved with
  these problems; a running pipeline is stopped."
- After the upgrade, the dialog closes and the canvas reloads. The toast says "Upgraded to version 2
  of the sample. It's marked Not reviewed; Versions… can roll it back." (For a set: "Upgraded 3
  pipelines …".) If the pipeline was stopped because of errors, the toast adds "It has problems to
  fix, so it was stopped."
- **New from latest instead** closes the dialog and starts New from latest.
- `data-testid`: `upgrade-dialog`, `upgrade-diff`, `upgrade-apply`, `upgrade-edited`.

## New from latest

- This opens **New pipeline** on the sample's setup page (as from **Start from a sample**), with
  the answers prefilled from the old pipeline and its project chosen. The header line reads "New
  from latest: version 2 of Folder summarizer, beside Folder summarizer."
- The rest of the flow is unchanged: **Create pipeline**, and the result lists what was made.
- **Follow-up:** if the old pipeline is running, the result screen adds "Folder summarizer is still
  running." and a **Stop Folder summarizer** button (`data-testid="stop-old"`). After it is pressed,
  the line reads "Folder summarizer is stopped." Nothing is deleted.

## Versions…

The **How** column gains **Upgraded** for builds made by Upgrade. The note column shows "Upgraded
from Folder summarizer version 1 to 2". **Restore** works as for any build.

## Sample page

New pipeline → Start from a sample, with a sample picked: the team line gains the version, e.g.
"Everyone · Version 2".

## Changes to docs/USER-GUIDE.md

- **Pipelines** chapter, after the **Not reviewed** paragraph: a new paragraph or subsection,
  **Sample updates**. It covers:
  - what is recorded (the sample, its version and the setup answers);
  - when **Update available** shows and where;
  - the canvas notice and its buttons;
  - the upgrade dialog: what Upgrade keeps (name, project, running state, connections) and what it
    replaces (everything else, including the user's edits);
  - that it marks the pipeline Not reviewed and adds an **Upgraded** build that **Versions…** →
    **Restore** rolls back;
  - New from latest, and stopping the old pipeline;
  - Upgrade the whole set for the SDLC set;
  - Dismiss;
  - pipelines made before this feature (only New from latest);
  - that copies, exports and imports keep the link;
  - that exports include the setup answers, except local folder and checkout paths, which are
    asked again after an import;
  - that a file exported with the link needs this version of Night Shift or newer to import.
- **Versions** section: add **Upgraded** to the list of things that save a build, and note that
  restoring a build from before an upgrade brings the update notice back.
- **Copying** paragraph (around "The copy arrives Stopped, marked **Not reviewed**"): add that the
  copy keeps the link to its sample.
- **Configuring pipelines in depth**, the pipeline fields: describe `origin` as set by Night Shift
  (not something to write by hand), and say that a save keeps it.
- **`ns` commands** list: `ns pipeline upgrade`, `ns pipeline dismiss-update`, and
  `ns example add … --from`.
- `docs/QUICKSTART.md` is unchanged. The Folder summarizer steps it walks through look the same,
  apart from "Version 1" on the sample page, and it doesn't quote that line.
- **Samples for authors**: point to `samples/README.md` for `sample.version`, if the guide covers
  writing samples. If it doesn't, nothing is added there.
