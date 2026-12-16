---
issue: 300
type: Feature
risk: medium
files_touched:
  - src/renderer/pages/pipeline/SampleChooser.tsx
  - src/renderer/pages/pipeline/preview.tsx
  - src/renderer/pages/pipeline/new-pipeline.css
  - src/renderer/pages/pipeline/boxes.ts
  - src/renderer/pages/pipeline/types.ts
  - src/renderer/pages/pipeline/Inspector.tsx
  - src/renderer/pages/pipeline/Setup.tsx
  - src/renderer/pages/Pipelines.tsx
  - src/renderer/pages/settings/wizard/Frame.tsx
  - src/renderer/pages/settings/wizard/wizard.css
  - src/renderer/pages/settings/SlackWizard.tsx
  - src/core/graph.ts
  - src/core/samples.ts
  - src/core/sample-requirements.ts
  - src/core/samples.generated.ts
  - src/shared/samples.ts
  - src/host/engine-commands.ts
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
  - samples/README.md
  - skills/night-shift-pipeline/reference/catalog.md
  - test/samples.test.ts
  - test/sample-requirements.test.ts
  - test/sample-page.test.ts
  - test/preview-pan.test.ts
  - test/box-tips.test.ts
  - test/trigger-description.test.ts
  - test/wizard-cancel.test.ts
  - test/setup-notice.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #300: Pipeline sample documentation changes

## Goal

On **New pipeline → Choose**, a sample's page shows what the pipeline does as a drawing that is
open straight away, can be dragged, and shows a detailed description when you hover over any
trigger or step. Below it, a **Requirements** section lists everything to gather before adding
the sample, each item with what it is for. Every wizard gets a labelled **Cancel** button in place
of the ✕. Every pipeline that is **Not reviewed** checks its code-host requirements each time its
canvas opens, so all of a cart's new pipelines show the setup notice, not only the first.

## Scope

1. **Sample page** (`SampleChooser.tsx`, `SamplePage`): remove the step pills (`.np-steps`, the
   `stepNames` helper, `SHOWN_STEPS`) and the **See it drawn** / **Hide the drawing** toggle.
   Under **What it does, step by step**, always render `<Preview>`, keyed by the sample's id so
   each sample opens shown and fitted. Rename **What setting it up asks** to **Requirements** and
   replace its body (see Behaviour).
2. **Preview** (`preview.tsx`, `new-pipeline.css`): a minimum readable scale, drag to pan, arrow
   keys to pan, and hover tooltips. This applies wherever `Preview` is used (the sample page, and
   beside Details/Review for Start empty, Copy and Import). A new optional `title` prop (default
   `"Preview"`; `null` drops the heading) lets the sample page leave out the redundant heading.
3. **Tooltips:**
   - `Trigger` gets an optional `description` (`src/core/graph.ts`, renderer `types.ts`), shown
     in **TriggerInspector** as **Description**.
   - `boxes.ts` gives every box a tooltip text: its own description, or one generated from its
     settings.
   - Every sample's triggers and steps get detailed descriptions.
4. **Requirements data:** a new pure `src/core/sample-requirements.ts` works out a sample's
   code-host needs (labels and issue types) with `requirementsOf`. `example.list` returns them as
   a new `SampleInfo.codeHost` field. Every label and issue type a sample uses is declared in its
   `requirements:` with a `description`.
5. **Cancel** (`Frame.tsx`, `SlackWizard.tsx`):
   - `WizardShell` loses the ✕ (`wizard-close`) and provides its `onClose` through a React
     context.
   - `WizardNav` renders a **Cancel** button when inside a shell.
   - A small exported `WizardCancel` component serves the Slack guide's hand-written
     `.wizard-nav` rows.
6. **Setup notice** (`Pipelines.tsx`, `Setup.tsx`): `Canvas` runs `checkNeeds()` once after the
   pipeline loads when `check || unreviewed`, using a pure `checkOnOpen` helper.
7. **Docs:** `docs/USER-GUIDE.md`, `docs/SPEC.md` (the `example.list` shape and trigger
   `description`), `samples/README.md` (descriptions and declared requirements are now expected),
   and `catalog.md` regenerated.

## Non-goals

- No AI auto-description for triggers. The after-save describer stays step-only.
- No live ✓/○ marks inside Requirements. The existing **Needs:** chips line keeps doing that.
- No change to Set up, Review, `example.add`, or what **Setup…** checks and creates.
- No custom tooltip component. Tooltips are the native `title`, as on the canvas today.
- No zoom (wheel or pinch) in Preview. **Expand** / **Shrink** stays the only size control.
- No change to `ProjectImport` (it lives in a `Modal`, which keeps its own close) or to Esc.
- The full pipeline canvas's panning is unchanged.

## Behaviour

### Sample page

- Order: title row with **Add to cart**, description, **Needs:** chips (unchanged),
  **What it does, step by step** with the drawing, then **Requirements**.
- The drawing is the sample's pipeline as in the file (placeholders such as `${repo}` as written),
  shown in **fit** view when the page opens. **Expand** / **Shrink** and **Hide** / **Show** stay.
  Picking another sample starts it fresh in fit view.

### Preview

- **Scale:**
  - **fit** view: `max(0.6, min(1, availableWidth / drawingWidth))`.
  - **Expand** (wide) view: 1.
  - The visible box is `min(drawingHeight × scale, 520px)` tall and as wide as its column.
  - At 0.6 the labels are readable, so the `tiny` class and the note "Too small to read here…"
    go away.
- **Panning:** the drawing is pannable when it is wider or taller than the box at the current
  scale. Then:
  - The cursor is `grab` (`grabbing` while dragging) and a dim note under it reads
    **Drag the drawing to see the rest.**
  - A primary-button drag anywhere on the drawing, boxes included, moves it with the pointer
    (pointer capture, applied as a `translate` before the `scale`).
  - The offset is clamped by `clampPan`, so the drawing's edges never come inside the box's
    edges. It can't be dragged off into empty space.
  - With focus on the box (`tabIndex=0`, `aria-label="Pipeline drawing: drag or use the arrow
    keys to see the rest"`), the arrow keys move it 40 px.
  - The offset resets to 0,0 when the pipeline, the view or the box width changes.
- **Hover:** the inner canvas no longer has `pointer-events: none`, so each box's native `title`
  shows. The drag is handled on the box wrapper in the capture phase and stopped there, so
  `GraphCanvas` never selects, drags boxes, wires or pans. `onSelect` stays a no-op in `live`
  mode. A press without movement does nothing.
- Pure helpers exported from `preview.tsx` for tests:
  - `previewScale(view, avail, w)`;
  - `clampPan(offset, box, drawing)`, where box and drawing are `{w, h}` in screen pixels;
  - `pannable(box, drawing)`.

### Tooltips

- The `Trigger` schema gets `description: z.string().max(500).optional()` with the same
  `.describe()` text as steps. `graphOf` strips it from triggers, as it does for steps, so adding
  or editing one doesn't change the graph, versions or pinned runs. Renderer `Trigger` gets
  `description?: string`.
- **TriggerInspector** gets a **Description** field (textarea, max 500,
  `data-testid="trigger-description"`) with the help text "Shown when you hover over the trigger
  on the canvas."
- `boxes.ts`:
  - Trigger boxes get `description: t.description?.trim() || tipOf(t)`, and step boxes
    `s.description?.trim() || tipOf(s)`.
  - `tipOf` (exported) writes a plain sentence from settings:
    - connector trigger: "Watches `<connector>` for items matching: `<search>`." (or
      "Watches `<connector>` for new items." with no search), then
      "Checks every N minutes." from `intervalSec`;
    - schedule trigger: "Runs every N minutes" or "Runs at 08:00 on mon, tue", then
      ", calling `<tool>` on `<connector>`" when it has one;
    - step: the step kind's `help` text from `STEP_KINDS`, then the box's `sub` line in brackets.
  - `GraphCanvas` already puts `b.description` on `.gc-head`'s `title`, so it now shows for every
    box on the full canvas and in Preview. Sub-pipeline markers are unchanged.
- **Samples:**
  - Every trigger and step in `samples/*.yaml` has a `description` of at least 60 characters
    (at most 500), saying what it does, with what, and why it matters in the flow.
  - Descriptions use no `${…}` placeholders, because the drawing shows the file unfilled; write
    "the repo" and not `${repo}`.
  - Existing descriptions shorter than 60 characters ("Takes the lock off.") are rewritten
    ("Removes sdlc:running from the issue so the other SDLC pipelines can pick it up again.").

### Requirements

- **Data:** `sampleRequirements(sample)` in `src/core/sample-requirements.ts` returns
  `SampleCodeHostNeed[]`:

  ```ts
  /** src/shared/samples.ts */
  export interface SampleCodeHostNeed {
    kind: "label" | "issue-type";
    name: string;          // with text-input placeholders filled from their defaults
    connection: string;    // the label of the connection input it's on, e.g. "GitHub connection"
    description: string;   // what it's for: the declared requirement's description
    usedBy: string[];      // trigger and step names, without "Pipeline file"
    setting?: string;      // the text input it came from, e.g. "Label that starts it"
  }
  ```

  - It runs `requirementsOf` on the sample's pipeline.
  - Text inputs are filled with their `default`. Every other placeholder is kept, so a connector
    stays `${github}`.
  - The connector list is built from the sample's connection inputs: id `${<input id>}`, type
    `types[0]`, or `github` when `codeHost`. This stops a Slack connection counting as a code host.
  - A label whose raw name was a whole `${x}` for a text input gets `setting` set to that input's
    label.
  - Needs whose name still holds `{{…}}` (unresolved) are left out.
  - `description` comes from the declared requirement. Since every need must be declared, a
    missing one is a test failure; at runtime it falls back to `Used by <usedBy>`.
- `example.list` adds `codeHost: sampleRequirements(s)`, computed once at load. Its summary
  string names the field. `SampleInfo` gets `codeHost: SampleCodeHostNeed[]`.
- **Declared requirements:** every label and issue type a sample's searches, rules and steps use
  gets a `requirements:` entry with `connector`, `repo`, `label`/`issueType`, `color` (labels)
  and a `description` of at most 100 characters. That description is also the label's
  description when **Setup…** creates it. Mainly the SDLC set needs these: `stage:*`,
  `review:*`, `sdlc`, `sdlc:running`, `sdlc:needs-you` and `sdlc:reset`. Stuck PRs and the others
  need them too, if they use labels.
- **What the section shows** (labels exact; see design.md):
  - **Requirements** heading, then "Gather these before you add it."
  - **Connections:** each connection input, as "**{label}** ({type names}): {help}". Then
    **An AI provider**, when the pipeline has AI steps: "Its AI steps: {names}." with the step
    names from the drawable pipeline (build steps, and ai/decider decisions).
  - **Where it works:** each repo input as "**{label}**: {help} The connection's account needs
    {access words} on it.". The access words are read → "read access", branch → "to push
    branches", push → "to push", pr → "to push branches and open pull requests", merge → "to push,
    open and merge pull requests". Checkout, folder and channel inputs come as
    "**{label}**: {help}". A channel adds "Its bot must be a member of the channel.".
  - **Labels on the repo** (and **Issue types**, when there are any), one list per connection
    when a sample has more than one: "`name`: {description}". With `setting` it adds:
    "(the default; it's the **{setting}** setting)". Under the list: "**Setup…** on the
    pipeline's canvas checks these after it's made and can create the missing labels."
  - **Settings with a default:** each text input with a default, as "**{label}**: `{default}`.
    {help}". Then the existing line "Not asked: it starts as the sample has it; change it on the
    pipeline before you start it."
  - Optional inputs add " (optional)" after the label.
  - With no inputs, no AI steps and no code-host needs: "Nothing: it can be added as it is."
  - Sub-lists with nothing in them are left out.

### Cancel

- The `WizardShell` header keeps the breadcrumb, icon and title. The ✕ button is removed.
- `WizardShell` wraps its children in `WizardCancelContext.Provider value={onClose}`.
- `WizardNav` reads the context. When present, it renders `<button className="ghost"
  data-testid="wizard-cancel" title="Close without finishing. Anything already saved stays.">Cancel</button>`
  after **← Back** (or first when there's no Back), before the spacer.
- `WizardCancel` (exported) renders the same button from the context, or nothing outside a shell.
  SlackWizard puts it in each of its three `.wizard-nav` rows, in the same place.
- `ProjectImport` uses `WizardNav` inside a `Modal` with no shell, so it gets no Cancel.
- What Cancel does is exactly what the ✕ did: it calls the wizard's `onClose`.
  - New pipeline closes and makes nothing. Pipelines already made in a failed multi-create stay
    made.
  - The connector guides close, and a connection already saved stays (`onClose(saved ? id :
    undefined)`, as now).

### Setup notice

- `checkOnOpen({ check, unreviewed })` (exported from `Setup.tsx`) returns `!!check || !!unreviewed`.
- In `Canvas`, the mount-only effect is replaced with one that watches `saved.data`. The first
  time it is loaded in this mount and `checkOnOpen({ check, unreviewed: saved.data.unreviewed })`
  holds, it calls `checkNeeds()` once. A `useRef` flag stops it running again on later reloads of
  the same mount, such as after a save.
- `fresh`/`check` stay, so a just-imported file, which isn't marked Not reviewed, is still checked.
- The notice, its **Setup…** and **Dismiss** links, and the rule that it never blocks anything
  are unchanged. **Dismiss** hides it until the canvas is next opened. After **Mark reviewed**,
  later opens don't check (Start and closing Setup… still do).

## Edge cases

- **A sample whose drawing fits:** it isn't pannable, so there's no grab cursor and no note.
  Arrow keys do nothing.
- **A narrow window:** the scale stops at 0.6 and the drawing pans horizontally as well.
- **Hidden view:** no box, so nothing to pan. **Show** brings it back in fit view at 0,0.
- **A drag that starts on a box:** it pans, and never selects or moves the box.
- **A step with an empty description in a user pipeline:** the generated tooltip shows until AI
  fills the description in after the save, as now.
- **A label given by a text input** (Issue to PR's **Label that starts it**, default `ready`): it
  is listed as `ready` with the setting note. If the user changes it on the pipeline later,
  **Setup…** checks the new name.
- **A sample with a Slack and a GitHub connection:** only the GitHub labels are listed, under that
  connection.
- **Labels made from item fields** (`{{data.kind}}`): left out of Requirements. **Setup…** still
  shows them as can't-tell.
- **The SDLC group:** each SDLC sample lists its own labels. Many are shared, which is correct:
  each pipeline needs them.
- **Opening a Not reviewed pipeline with no code-host connection:** `pipeline.requirements`
  returns nothing missing, so there's no notice.
- **A host check that fails:** nothing shows, as now.
- **Opening many Not reviewed pipelines:** one `pipeline.requirements` call per open. It is the
  same check **Setup…** runs, and it isn't repeated within a mount.
- **Cancel mid-save** (busy): Cancel stays enabled, as the ✕ was. Closing while busy is today's
  behaviour.

## Tests that prove it

- `test/sample-requirements.test.ts`:
  - `sdlc-spec`: the needs include `stage:intent-ready`, `sdlc:running` and `review:design`, on
    "GitHub connection", each with a non-empty description and its `usedBy` step names.
  - `issue-to-pr`: `ready` with `setting: "Label that starts it"`.
  - `support-reply-drafts` (Slack): no needs.
  - **Every sample:** every need has a declared, non-fallback description of at most 100
    characters.
  - `example.list` output includes `codeHost`.
- `test/samples.test.ts` (extend): every trigger and step of every sample has a `description` of
  60–500 characters with no `${`.
- `test/trigger-description.test.ts`:
  - the `Trigger` schema accepts `description` and rejects one over 500 characters;
  - `graphOf` of two pipelines that differ only in a trigger's description is equal.
- `test/box-tips.test.ts`:
  - `boxes()` gives a trigger with a description that description;
  - a connector trigger without one gets "Watches … for items matching: …";
  - a schedule gets "Runs at 08:00 on mon";
  - a step without a description gets its kind's help.
- `test/preview-pan.test.ts`:
  - `previewScale`: fit never goes below 0.6 or above 1, and wide is 1;
  - `clampPan` keeps the offset within `[box − drawing, 0]` on both axes, and 0 when the drawing
    is smaller;
  - `pannable` is true only when the drawing overflows.
- `test/sample-page.test.ts`: `renderToStaticMarkup` of the exported `SamplePage` for `sdlc-spec`
  and `issue-to-pr`, with `chips=[]`:
  - it has `new-preview`, and no `np-step`, "See it drawn" or "What setting it up asks";
  - it has the **Requirements** heading, "Gather these before you add it.", **Connections**,
    **Where it works**, **Labels on the repo**, `stage:intent-ready` and **An AI provider**;
  - issue-to-pr shows `ready` with "Label that starts it".
- `test/wizard-cancel.test.ts`:
  - `WizardShell` containing a `WizardNav` renders `wizard-cancel` with the text "Cancel", and no
    `wizard-close` or "✕";
  - `WizardNav` alone renders no Cancel;
  - `WizardCancel` alone renders nothing.
- `test/setup-notice.test.ts`: `checkOnOpen` is true for `{check: true}` and for
  `{unreviewed: true}`, and false for neither.
- `test/user-guide.test.ts` and `test/doc-links.test.ts` pass with the guide changes. The
  catalog freshness test passes after `npm run skill:catalog`.
- `npm run typecheck` and `npm test` pass.

## Risks

- **Schema change:** adding `description` to `Trigger` (a `.strict()` object) touches import,
  export, versions and the catalog. If `graphOf` doesn't strip it, editing a description would
  make a new version and change pinned runs. The trigger-description test guards this.
- **Pointer handling in Preview:** enabling pointer events on an embedded `GraphCanvas` could let
  clicks select or drag boxes. The capture-phase handler that stops propagation is what prevents
  this. Check by hand that a drag on a box pans and a click does nothing.
- **Sample YAML volume:** rewriting about 150 descriptions and adding declared requirements to 13
  files is the bulk of the diff. A declared label's `description` and `color` become what
  **Setup…** creates on GitHub, so keep them accurate and at most 100 characters.
  `samples.generated.ts` must be regenerated (`npm run samples`). The e2e sample test
  (`test/e2e-samples.test.ts`) must still pass.
- **Notice frequency:** Not reviewed pipelines now check on every open. This is one host call per
  open, never blocking, and failures are silent.
- **Every wizard changes:** the connector guides and the Slack guide get Cancel too, which the
  issue asked about only in general. That was the chosen default.
